"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview WebSocket client for real-time device updates
 *
 * Key implementation details:
 * 1. Use native WebSocket at wss://my.leviton.com/socket/websocket (NOT SockJS)
 * 2. Send the ENTIRE login response as token, not just the id
 * 3. Include Origin header for authentication
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LevitonWebSocket = exports.DEFAULT_WEBSOCKET_CONFIG = void 0;
exports.formatDuration = formatDuration;
exports.rawDataToText = rawDataToText;
exports.createWebSocket = createWebSocket;
const dns_1 = require("dns");
const ws_1 = __importDefault(require("ws"));
const sanitizers_1 = require("../utils/sanitizers");
const validators_1 = require("../utils/validators");
function resolveAllWithSystemDns(host, options) {
    return dns_1.promises.lookup(host, { ...options, all: true });
}
/** Formats a duration as "45s", "12m 5s" or "3h 12m". */
function formatDuration(ms) {
    const totalSec = Math.max(0, Math.round(ms / 1000));
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }
    if (minutes > 0) {
        return `${minutes}m ${seconds}s`;
    }
    return `${seconds}s`;
}
/**
 * Default WebSocket configuration
 * Note: Uses native WebSocket endpoint, NOT SockJS
 */
exports.DEFAULT_WEBSOCKET_CONFIG = {
    socketUrl: 'wss://my.leviton.com/socket/websocket',
    connectionTimeout: 10000,
    maxReconnectAttempts: 10,
    initialReconnectDelay: 1000,
    maxReconnectDelay: 60000,
    pingInterval: 30000, // Send ping every 30 seconds
};
/**
 * WebSocket message types
 */
var MessageType;
(function (MessageType) {
    MessageType["CHALLENGE"] = "challenge";
    MessageType["STATUS"] = "status";
    MessageType["NOTIFICATION"] = "notification";
})(MessageType || (MessageType = {}));
/**
 * WebSocket status values
 */
const STATUS_READY = 'ready';
/** Ping cycles with no inbound traffic before the socket is treated as dead. */
const MISSED_PINGS_BEFORE_DEAD = 2;
/**
 * WebSocket close code descriptions
 */
const CLOSE_CODES = {
    1000: 'normal closure',
    1001: 'server going away',
    1002: 'protocol error',
    1003: 'unsupported data',
    1006: 'connection dropped',
    1007: 'invalid data',
    1008: 'policy violation',
    1009: 'message too big',
    1010: 'extension required',
    1011: 'server error',
    1012: 'service restart',
    1013: 'try again later',
    1014: 'bad gateway',
};
function hasValue(value) {
    return value !== undefined && value !== null && value !== '';
}
/**
 * Who wrote a notification. Leviton's cloud writes commands with a client_id
 * (API clients only) and zeroed DST fields. The switch's own reports carry its
 * signal strength, a change reason, or the residence's DST dates. A switch in
 * a time zone without DST may also report zeroed DST fields, so a report from
 * it with neither rssi nor chgReason would read as the cloud's.
 */
function frameSender(data) {
    if (hasValue(data.client_id)) {
        return 'cloud';
    }
    if (hasValue(data.rssi) || typeof data.chgReason === 'number') {
        return 'switch';
    }
    if (typeof data.dstStart === 'number') {
        return data.dstStart === 0 ? 'cloud' : 'switch';
    }
    return undefined;
}
/**
 * The text of a WebSocket frame. `ws` hands over a Buffer by default, but an
 * ArrayBuffer or a list of fragments must not become "[object ArrayBuffer]".
 */
function rawDataToText(data) {
    if (Array.isArray(data)) {
        return Buffer.concat(data).toString('utf8');
    }
    if (Buffer.isBuffer(data)) {
        return data.toString('utf8');
    }
    return Buffer.from(data).toString('utf8');
}
/**
 * WebSocket connection for real-time updates
 *
 * Uses native WebSocket (not SockJS) and sends full login response for auth.
 */
class LevitonWebSocket {
    config;
    logger;
    ws = null;
    loginResponse;
    devices;
    callback;
    reconnectAttempt = 0;
    // Timestamp of the most recent inbound frame (any message or pong). Used as a
    // liveness signal for diagnostics; null until the first frame arrives.
    lastInboundAt = null;
    /** Timestamp of the last device notification (not ping/pong). Exposed via getStatus for diagnostics. */
    lastNotificationAt = null;
    timers = [];
    reconnectTimer = null;
    pingTimer = null;
    handshakeTimer = null;
    consecutiveAuthCloses = 0;
    /** Connections in a row that answered the challenge and never became ready. */
    consecutiveSilentHandshakes = 0;
    /** True once the current connection has answered the challenge. */
    challengeAnswered = false;
    /** Server address of the current connection, from the upgrade response. */
    remoteAddress = null;
    openedAt = null;
    /** Sorted addresses from the last successful lookup of the socket host. */
    knownAddresses = null;
    /** Increments for each new socket so a late lookup from an old one is ignored. */
    connectionGeneration = 0;
    isConnecting = false;
    isClosed = false;
    /** Paused by the owner (for example while sign-in is rejected); forceReconnect resumes. */
    isPaused = false;
    /**
     * Create a new WebSocket connection
     *
     * @param loginResponse - The FULL login response from the API (not just the token id!)
     * @param devices - Array of devices to subscribe to
     * @param callback - Callback for device updates
     * @param logger - Logger instance
     * @param config - Optional configuration overrides
     */
    constructor(loginResponse, devices, callback, logger, config = {}) {
        // Filter out undefined values to avoid overwriting defaults
        const filteredConfig = Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined));
        this.config = { ...exports.DEFAULT_WEBSOCKET_CONFIG, ...filteredConfig };
        this.logger = this.normalizeLogger(logger);
        this.loginResponse = loginResponse;
        this.devices = devices;
        this.callback = callback;
    }
    /**
     * Normalize logger to standard interface
     */
    normalizeLogger(logger) {
        if ('debug' in logger && 'info' in logger && 'warn' in logger && 'error' in logger) {
            return logger;
        }
        // Wrap basic logger. Use explicit presence checks rather than
        // `baseLogger.x?.(msg) ?? console.x(msg)`: a successful logging call returns
        // undefined, which would make the `??` fallback fire too and log twice.
        const baseLogger = logger;
        return {
            debug: (msg) => { baseLogger.info ? baseLogger.info(`[debug] ${msg}`) : console.log(msg); },
            info: (msg) => { baseLogger.info ? baseLogger.info(msg) : console.log(msg); },
            warn: (msg) => { baseLogger.warn ? baseLogger.warn(msg) : console.warn(msg); },
            error: (msg) => { baseLogger.error ? baseLogger.error(msg) : console.error(msg); },
        };
    }
    /**
     * Update login response (after token refresh)
     *
     * @param loginResponse - The new full login response
     */
    updateLoginResponse(loginResponse) {
        this.loginResponse = loginResponse;
    }
    /**
     * Close the live connection and reconnect with the current login response.
     * Used after token refresh so the socket does not keep stale credentials.
     */
    forceReconnect() {
        if (this.isClosed) {
            return;
        }
        this.isPaused = false;
        // Do NOT signal a disconnect here: this is a deliberate, immediate reconnect
        // (e.g. after a token refresh), not a real outage. Emitting onConnectionChange(false)
        // would make the connectivity sensor flap and log a spurious "connectivity lost"
        // on every token refresh. If the reconnect actually fails, the new socket's
        // close/error handler reports the disconnect through the normal path.
        if (this.ws) {
            try {
                this.ws.removeAllListeners();
                // Closing a socket that is still connecting emits 'error' on the next
                // tick, and an 'error' with no listener crashes the process.
                this.ws.on('error', () => { });
                this.ws.close();
            }
            catch {
                // Ignore close errors during forced reconnect
            }
            this.ws = null;
        }
        this.clearTimers();
        this.isConnecting = false;
        this.reconnectAttempt = 0;
        this.connect();
    }
    /**
     * Closes the connection and stops reconnecting until forceReconnect() runs.
     * Used while the owner has no token Leviton accepts.
     */
    pause() {
        if (this.isClosed || this.isPaused) {
            return;
        }
        this.isPaused = true;
        if (this.ws) {
            try {
                this.ws.removeAllListeners();
                this.ws.on('error', () => { });
                this.ws.close();
            }
            catch {
                // Ignore close errors while pausing
            }
            this.ws = null;
        }
        this.clearTimers();
        this.isConnecting = false;
        this.logger.info('WebSocket paused until sign-in works again');
        this.config.onConnectionChange?.(false);
    }
    /**
     * Connect to WebSocket
     */
    connect() {
        if (this.isConnecting || this.isClosed || this.isPaused || this.isConnected) {
            return;
        }
        this.isConnecting = true;
        this.logger.debug(`Connecting to WebSocket: ${this.config.socketUrl}`);
        try {
            // Native WebSocket with required headers
            this.ws = new ws_1.default(this.config.socketUrl, {
                headers: {
                    'Origin': 'https://my.leviton.com',
                    'Pragma': 'no-cache',
                    'Cache-Control': 'no-cache',
                },
                lookup: this.createLookup(++this.connectionGeneration),
            });
            this.setupEventHandlers();
        }
        catch (error) {
            this.isConnecting = false;
            this.logger.error(`Failed to create WebSocket: ${error.message}`);
            this.scheduleReconnect();
        }
    }
    /**
     * Setup WebSocket event handlers
     */
    setupEventHandlers() {
        if (!this.ws) {
            return;
        }
        let isOpen = false;
        // Set when the timeout closes this attempt; ws then reports that close as an error.
        let closedByTimeout = false;
        // Runs until the server says ready, not just until the socket opens: a
        // socket that opens but never authenticates would otherwise sit idle with
        // no ping and no reconnect.
        const connectionTimeout = setTimeout(() => {
            this.removeTimer(connectionTimeout);
            this.handshakeTimer = null;
            if (!this.ws) {
                return;
            }
            try {
                if (isOpen) {
                    if (this.challengeAnswered) {
                        this.consecutiveSilentHandshakes++;
                        // Ask at 2, 4, 8, 16... silent connections; the owner decides whether to act.
                        const count = this.consecutiveSilentHandshakes;
                        if (count >= 2 && (count & (count - 1)) === 0) {
                            this.config.onTokenRejected?.();
                        }
                    }
                    this.logger.error('WebSocket not ready in time: reconnecting');
                    // terminate() emits close 1006, which runs the normal reconnect path.
                    this.ws.terminate();
                }
                else {
                    this.logger.error('WebSocket connection timeout');
                    closedByTimeout = true;
                    this.ws.close();
                }
            }
            catch {
                // Ignore
            }
        }, this.config.connectionTimeout);
        this.timers.push(connectionTimeout);
        this.handshakeTimer = connectionTimeout;
        this.ws.on('upgrade', (response) => {
            this.remoteAddress = response.socket?.remoteAddress ?? null;
        });
        this.ws.on('open', () => {
            this.reconnectTimer = null;
            this.challengeAnswered = false;
            isOpen = true;
            this.isConnecting = false;
            this.openedAt = Date.now();
            if (this.remoteAddress) {
                const dns = this.knownAddresses ? ` (DNS: ${this.knownAddresses.join(', ')})` : '';
                this.logger.debug(`WebSocket server: ${this.remoteAddress}${dns}`);
            }
            this.logger.debug(`WebSocket connected (token: ${(0, sanitizers_1.maskToken)(this.loginResponse.id)})`);
        });
        this.ws.on('close', (code, reason) => {
            this.clearTimers();
            const wasOpen = isOpen;
            const after = isOpen && this.openedAt !== null ? ` after ${formatDuration(Date.now() - this.openedAt)}` : '';
            isOpen = false;
            this.isConnecting = false;
            this.remoteAddress = null;
            this.openedAt = null;
            const reasonStr = reason?.toString() || '';
            // Closed externally
            if (this.isClosed) {
                this.logger.debug('WebSocket closed by user');
                return;
            }
            // Any non-user close means the live push channel is down.
            this.config.onConnectionChange?.(false);
            // 401 is not a valid WebSocket close code (codes are 1000-4999), so
            // detect auth failures via the policy-violation code (1008) or an
            // auth-related close reason instead. Retrying fast with the same token is
            // pointless, but giving up would leave push down until the next token
            // refresh, so retry on the slow long-tail schedule.
            if (code === 1008 || /unauth|forbidden|401|403/i.test(reasonStr)) {
                this.consecutiveAuthCloses++;
                const message = `WebSocket auth failed: ${code} ${reasonStr}. Trying again in ${Math.round(this.config.maxReconnectDelay / 1000)} seconds.`;
                if (this.consecutiveAuthCloses === 1) {
                    this.logger.warn(message);
                }
                else {
                    this.logger.debug(message);
                }
                this.scheduleLongTailReconnect();
                return;
            }
            // Remote normal closes still require reconnecting to preserve push updates.
            if (code === 1000) {
                this.logger.info(`WebSocket closed normally by remote${after}`);
                this.scheduleReconnect();
                return;
            }
            // An attempt that never opened (a 502 from the load balancer, a handshake
            // timeout) was already logged by the error handler or the timeout, and ws
            // always gives it 1006. Nothing was connected, so it is not logged as a drop.
            if (!wasOpen) {
                this.logger.debug(`WebSocket closed before it connected: ${code}`);
                this.scheduleReconnect();
                return;
            }
            const codeDesc = CLOSE_CODES[code] || 'unknown';
            this.logger.info(`WebSocket closed: ${code} (${codeDesc})${after}`);
            this.scheduleReconnect();
        });
        this.ws.on('error', (error) => {
            clearTimeout(connectionTimeout);
            this.removeTimer(connectionTimeout);
            this.handshakeTimer = null;
            const message = `WebSocket error: ${error.message || 'Unknown error'}`;
            // A close the plugin made itself, on shutdown or after the timeout line.
            if (this.isClosed || closedByTimeout) {
                this.logger.debug(message);
            }
            else {
                this.logger.error(message);
            }
        });
        this.ws.on('message', (data) => {
            this.lastInboundAt = Date.now();
            this.handleMessage(rawDataToText(data));
        });
        // Pongs are inbound liveness too, even when no device updates are flowing.
        this.ws.on('pong', () => {
            this.lastInboundAt = Date.now();
        });
        this.ws.on('ping', () => {
            this.lastInboundAt = Date.now();
        });
    }
    /**
     * DNS lookup for one socket. Resolves every address so a change in Leviton's
     * load balancer addresses can be logged, then hands the socket the same
     * answer the default lookup would.
     */
    createLookup(generation) {
        return (hostname, options, callback) => this.lookup(generation, hostname, options, callback);
    }
    lookup(generation, ...[hostname, options, callback]) {
        const resolveAll = this.config.resolveAll ?? resolveAllWithSystemDns;
        resolveAll(hostname, options).then(addresses => {
            const first = addresses[0];
            if (!first) {
                callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }), '');
                return;
            }
            if (generation === this.connectionGeneration) {
                this.recordAddresses(addresses.map(entry => entry.address));
            }
            if (options.all) {
                callback(null, addresses);
            }
            else {
                callback(null, first.address, first.family);
            }
        }, (error) => callback(error instanceof Error ? error : new Error(String(error)), ''));
    }
    recordAddresses(addresses) {
        const current = [...new Set(addresses)].sort();
        const previous = this.knownAddresses;
        this.knownAddresses = current;
        if (previous && previous.join(',') !== current.join(',')) {
            this.logger.info(`Load balancer addresses changed: ${current.join(', ')} (was ${previous.join(', ')})`);
        }
    }
    /**
     * Handle incoming message
     */
    handleMessage(message) {
        let parsed;
        try {
            parsed = JSON.parse(message);
        }
        catch {
            // The size only: a frame can name a device or hold its details.
            this.logger.error(`Failed to parse WebSocket message (${Buffer.byteLength(message, 'utf8')} bytes)`);
            return;
        }
        if (!(0, validators_1.isRecord)(parsed)) {
            return;
        }
        const data = parsed;
        // Handle challenge - send FULL login response as token
        if (data.type === MessageType.CHALLENGE) {
            this.logger.debug(`Received challenge, responding with full login token`);
            // KEY: Send the entire login response object, not just the id!
            this.ws?.send(JSON.stringify({ token: this.loginResponse }));
            this.challengeAnswered = true;
            return;
        }
        // Handle ready status
        if (data.type === MessageType.STATUS && data.status === STATUS_READY) {
            this.logger.info('WebSocket authenticated and ready');
            if (this.handshakeTimer) {
                clearTimeout(this.handshakeTimer);
                this.removeTimer(this.handshakeTimer);
                this.handshakeTimer = null;
            }
            // Reset backoff only here: a server that accepts the upgrade and then
            // drops before ready must keep backing off.
            this.reconnectAttempt = 0;
            this.consecutiveAuthCloses = 0;
            this.consecutiveSilentHandshakes = 0;
            this.subscribeToDevices();
            this.startPing();
            this.config.onConnectionChange?.(true);
            return;
        }
        // Handle notifications
        if (data.type === MessageType.NOTIFICATION) {
            this.handleNotification(data);
        }
    }
    /**
     * Subscribe to device updates
     */
    subscribeToDevices() {
        this.logger.debug(`Subscribing to ${this.devices.length} device(s)`);
        for (const device of this.devices) {
            if (device?.id) {
                // Native WebSocket - no array wrapping needed
                this.ws?.send(JSON.stringify({
                    type: 'subscribe',
                    subscription: {
                        modelName: 'IotSwitch',
                        modelId: device.id,
                    },
                }));
            }
        }
    }
    /**
     * Handle notification message
     */
    handleNotification(data) {
        const notification = data.notification;
        if (!notification?.data || !notification.modelId) {
            return;
        }
        const modelId = notification.modelId;
        if (typeof modelId !== 'string' && typeof modelId !== 'number') {
            return;
        }
        const notificationData = notification.data;
        // Build payload. Validate each field at this trust boundary before it flows
        // into HomeKit — a malformed frame must not push NaN/garbage into a
        // characteristic. Unrecognized or wrong-typed values are simply dropped.
        const payload = {
            id: String(modelId),
        };
        if (notificationData.power === 'ON' || notificationData.power === 'OFF') {
            payload.power = notificationData.power;
        }
        if (typeof notificationData.brightness === 'number' &&
            Number.isFinite(notificationData.brightness)) {
            payload.brightness = notificationData.brightness;
        }
        if (typeof notificationData.occupancy === 'boolean') {
            payload.occupancy = notificationData.occupancy;
        }
        if (typeof notificationData.motion === 'boolean') {
            payload.motion = notificationData.motion;
        }
        const lastUpdated = (0, validators_1.parseTimestamp)(notificationData.lastUpdated);
        if (lastUpdated !== undefined) {
            payload.lastUpdated = lastUpdated;
        }
        const sender = frameSender(notificationData);
        if (sender !== undefined) {
            payload.sender = sender;
        }
        const changeReason = notificationData.chgReason;
        if (sender === 'switch' && typeof changeReason === 'number' && Number.isInteger(changeReason)) {
            payload.changeReason = changeReason;
        }
        if (hasValue(notificationData.client_id)) {
            payload.hasClientId = true;
        }
        // Only callback if we have meaningful data
        if (payload.power !== undefined || payload.brightness !== undefined || payload.occupancy !== undefined || payload.motion !== undefined) {
            this.lastNotificationAt = Date.now();
            const fields = ['power', 'brightness', 'occupancy', 'motion', 'sender', 'changeReason']
                .filter(key => payload[key] !== undefined)
                .map(key => `${key}=${String(payload[key])}`);
            this.logger.debug(`Device update: ${payload.id} ${fields.join(' ')}`);
            this.callback(payload);
        }
    }
    /**
     * Schedule reconnection
     */
    scheduleReconnect() {
        if (this.isClosed || this.isPaused) {
            return;
        }
        if (this.reconnectTimer) {
            return;
        }
        if (this.reconnectAttempt >= this.config.maxReconnectAttempts) {
            this.logger.warn(`WebSocket unavailable after ${this.config.maxReconnectAttempts} attempts: trying again in ${Math.round(this.config.maxReconnectDelay / 1000)} seconds`);
            this.scheduleLongTailReconnect();
            return;
        }
        // Jittered so that several Homebridge instances on one Leviton account do
        // not all reconnect on the same tick after an outage.
        const backoff = Math.min(this.config.initialReconnectDelay * Math.pow(2, this.reconnectAttempt), this.config.maxReconnectDelay);
        const delay = Math.round(backoff * (0.8 + Math.random() * 0.4));
        this.logger.info(`WebSocket reconnecting in ${Math.round(delay / 1000)}s (${this.reconnectAttempt + 1}/${this.config.maxReconnectAttempts})`);
        const timer = setTimeout(() => {
            this.removeTimer(timer);
            this.reconnectTimer = null;
            if (this.isClosed) {
                return;
            }
            this.reconnectAttempt++;
            this.connect();
        }, delay);
        this.reconnectTimer = timer;
        this.timers.push(timer);
    }
    /**
     * Schedule one reconnect after the maximum delay, starting a fresh backoff
     * cycle when it runs.
     */
    scheduleLongTailReconnect() {
        if (this.isClosed || this.reconnectTimer) {
            return;
        }
        const timer = setTimeout(() => {
            this.removeTimer(timer);
            this.reconnectTimer = null;
            if (this.isClosed) {
                return;
            }
            this.reconnectAttempt = 0;
            this.connect();
        }, this.config.maxReconnectDelay);
        this.reconnectTimer = timer;
        this.timers.push(timer);
    }
    /**
     * Remove a timer from tracking
     */
    removeTimer(timer) {
        const index = this.timers.indexOf(timer);
        if (index !== -1) {
            this.timers.splice(index, 1);
        }
    }
    /**
     * Clear all timers
     */
    clearTimers() {
        for (const timer of this.timers) {
            clearTimeout(timer);
        }
        this.timers = [];
        this.reconnectTimer = null;
        this.handshakeTimer = null;
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
    }
    /**
     * Start ping interval to keep connection alive
     */
    startPing() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
        }
        const deadAfterMs = this.config.pingInterval * MISSED_PINGS_BEFORE_DEAD;
        this.pingTimer = setInterval(() => {
            if (this.ws?.readyState !== ws_1.default.OPEN) {
                return;
            }
            if (this.lastInboundAt === null) {
                this.lastInboundAt = Date.now();
            }
            const silentMs = Date.now() - this.lastInboundAt;
            if (silentMs > deadAfterMs) {
                this.logger.warn(`WebSocket silent for ${Math.round(silentMs / 1000)}s: reconnecting`);
                // terminate() emits close 1006, which runs the normal reconnect path.
                this.ws.terminate();
                return;
            }
            this.ws.ping();
        }, this.config.pingInterval);
    }
    /**
     * Close the WebSocket connection
     */
    close() {
        this.isClosed = true;
        this.clearTimers();
        if (this.ws) {
            try {
                this.ws.close();
            }
            catch {
                // Ignore
            }
            this.ws = null;
        }
    }
    /**
     * Check if connected
     */
    get isConnected() {
        return this.ws?.readyState === ws_1.default.OPEN;
    }
    /**
     * Get connection status
     */
    getStatus() {
        return {
            isConnected: this.isConnected,
            isConnecting: this.isConnecting,
            isClosed: this.isClosed,
            reconnectAttempt: this.reconnectAttempt,
            lastInboundAt: this.lastInboundAt,
            lastEventAgeSec: this.lastInboundAt === null ? null : Math.round((Date.now() - this.lastInboundAt) / 1000),
            lastNotificationAt: this.lastNotificationAt,
            lastNotificationAgeSec: this.lastNotificationAt === null
                ? null
                : Math.round((Date.now() - this.lastNotificationAt) / 1000),
            subscribed: this.devices.length,
        };
    }
}
exports.LevitonWebSocket = LevitonWebSocket;
/**
 * Create and connect a WebSocket
 *
 * @param loginResponse - The FULL login response from the API
 * @param devices - Array of devices to subscribe to
 * @param callback - Callback for device updates
 * @param logger - Logger instance
 * @param config - Optional configuration overrides
 */
function createWebSocket(loginResponse, devices, callback, logger, config) {
    const ws = new LevitonWebSocket(loginResponse, devices, callback, logger, config);
    ws.connect();
    return ws;
}
//# sourceMappingURL=websocket.js.map