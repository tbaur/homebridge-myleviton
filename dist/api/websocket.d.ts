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
import { type LookupAddress, type LookupOptions } from 'dns';
import WebSocket from 'ws';
import type { WebSocketPayload, DeviceInfo, Logger, LoginResponse } from '../types';
/**
 * WebSocket configuration
 */
export interface WebSocketConfig {
    /** Socket URL - must be native WebSocket endpoint */
    socketUrl: string;
    /** Connection timeout in ms */
    connectionTimeout: number;
    /** Maximum reconnection attempts */
    maxReconnectAttempts: number;
    /** Initial reconnection delay in ms */
    initialReconnectDelay: number;
    /** Maximum reconnection delay in ms */
    maxReconnectDelay: number;
    /** Ping interval in ms to keep connection alive */
    pingInterval: number;
    /**
     * Optional callback invoked when the live connection state changes:
     * `true` once authenticated and ready, `false` on a non-user close.
     * Used to surface real-time connectivity (e.g. a HomeKit status sensor).
     */
    onConnectionChange?: (connected: boolean) => void;
    /**
     * Called when 2, 4, 8, 16... connections in a row answered the challenge but
     * never got `ready`. Leviton goes silent on a token it no longer accepts
     * instead of closing, so the owner should get a new token.
     */
    onTokenRejected?: () => void;
    /** Resolves every address of a host. Defaults to the system resolver. */
    resolveAll?: (host: string, options: LookupOptions) => Promise<LookupAddress[]>;
}
/** Formats a duration as "45s", "12m 5s" or "3h 12m". */
export declare function formatDuration(ms: number): string;
/**
 * Default WebSocket configuration
 * Note: Uses native WebSocket endpoint, NOT SockJS
 */
export declare const DEFAULT_WEBSOCKET_CONFIG: WebSocketConfig;
/**
 * Logger interface for WebSocket
 */
interface WebSocketLogger {
    debug: (message: string) => void;
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
}
/**
 * The text of a WebSocket frame. `ws` hands over a Buffer by default, but an
 * ArrayBuffer or a list of fragments must not become "[object ArrayBuffer]".
 */
export declare function rawDataToText(data: WebSocket.RawData): string;
/**
 * WebSocket connection for real-time updates
 *
 * Uses native WebSocket (not SockJS) and sends full login response for auth.
 */
export declare class LevitonWebSocket {
    private readonly config;
    private readonly logger;
    private ws;
    private loginResponse;
    private devices;
    private callback;
    private reconnectAttempt;
    private lastInboundAt;
    /** Timestamp of the last device notification (not ping/pong). Exposed via getStatus for diagnostics. */
    private lastNotificationAt;
    private timers;
    private reconnectTimer;
    private pingTimer;
    private handshakeTimer;
    private consecutiveAuthCloses;
    /** Connections in a row that answered the challenge and never became ready. */
    private consecutiveSilentHandshakes;
    /** True once the current connection has answered the challenge. */
    private challengeAnswered;
    /** Server address of the current connection, from the upgrade response. */
    private remoteAddress;
    private openedAt;
    /** Sorted addresses from the last successful lookup of the socket host. */
    private knownAddresses;
    /** Increments for each new socket so a late lookup from an old one is ignored. */
    private connectionGeneration;
    private isConnecting;
    private isClosed;
    /** Paused by the owner (for example while sign-in is rejected); forceReconnect resumes. */
    private isPaused;
    /**
     * Create a new WebSocket connection
     *
     * @param loginResponse - The FULL login response from the API (not just the token id!)
     * @param devices - Array of devices to subscribe to
     * @param callback - Callback for device updates
     * @param logger - Logger instance
     * @param config - Optional configuration overrides
     */
    constructor(loginResponse: LoginResponse, devices: DeviceInfo[], callback: (payload: WebSocketPayload) => void, logger: WebSocketLogger | Logger, config?: Partial<WebSocketConfig>);
    /**
     * Normalize logger to standard interface
     */
    private normalizeLogger;
    /**
     * Update login response (after token refresh)
     *
     * @param loginResponse - The new full login response
     */
    updateLoginResponse(loginResponse: LoginResponse): void;
    /**
     * Close the live connection and reconnect with the current login response.
     * Used after token refresh so the socket does not keep stale credentials.
     */
    forceReconnect(): void;
    /**
     * Closes the connection and stops reconnecting until forceReconnect() runs.
     * Used while the owner has no token Leviton accepts.
     */
    pause(): void;
    /**
     * Connect to WebSocket
     */
    connect(): void;
    /**
     * Setup WebSocket event handlers
     */
    private setupEventHandlers;
    /**
     * DNS lookup for one socket. Resolves every address so a change in Leviton's
     * load balancer addresses can be logged, then hands the socket the same
     * answer the default lookup would.
     */
    private createLookup;
    private lookup;
    private recordAddresses;
    /**
     * Handle incoming message
     */
    private handleMessage;
    /**
     * Subscribe to device updates
     */
    private subscribeToDevices;
    /**
     * Handle notification message
     */
    private handleNotification;
    /**
     * Schedule reconnection
     */
    private scheduleReconnect;
    /**
     * Schedule one reconnect after the maximum delay, starting a fresh backoff
     * cycle when it runs.
     */
    private scheduleLongTailReconnect;
    /**
     * Remove a timer from tracking
     */
    private removeTimer;
    /**
     * Clear all timers
     */
    private clearTimers;
    /**
     * Start ping interval to keep connection alive
     */
    private startPing;
    /**
     * Close the WebSocket connection
     */
    close(): void;
    /**
     * Check if connected
     */
    get isConnected(): boolean;
    /**
     * Get connection status
     */
    getStatus(): {
        isConnected: boolean;
        isConnecting: boolean;
        isClosed: boolean;
        reconnectAttempt: number;
        lastInboundAt: number | null;
        lastEventAgeSec: number | null;
        lastNotificationAt: number | null;
        lastNotificationAgeSec: number | null;
        subscribed: number;
    };
}
/**
 * Create and connect a WebSocket
 *
 * @param loginResponse - The FULL login response from the API
 * @param devices - Array of devices to subscribe to
 * @param callback - Callback for device updates
 * @param logger - Logger instance
 * @param config - Optional configuration overrides
 */
export declare function createWebSocket(loginResponse: LoginResponse, devices: DeviceInfo[], callback: (payload: WebSocketPayload) => void, logger: WebSocketLogger | Logger, config?: Partial<WebSocketConfig>): LevitonWebSocket;
export {};
//# sourceMappingURL=websocket.d.ts.map