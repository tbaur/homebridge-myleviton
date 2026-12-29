"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Leviton API HTTP client
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.LevitonApiClient = exports.MAX_RESPONSE_BYTES = exports.DEFAULT_API_CONFIG = void 0;
exports.readBoundedText = readBoundedText;
const errors_1 = require("../errors");
const rate_limiter_1 = require("./rate-limiter");
const circuit_breaker_1 = require("./circuit-breaker");
const cache_1 = require("./cache");
const request_queue_1 = require("./request-queue");
const validators_1 = require("../utils/validators");
const sanitizers_1 = require("../utils/sanitizers");
const retry_1 = require("../utils/retry");
/**
 * Default API configuration
 */
exports.DEFAULT_API_CONFIG = {
    baseUrl: 'https://my.leviton.com/api',
    timeout: 10000,
    useCache: true,
    cacheTtl: 2000,
    maxRetryAttempts: 3,
};
/**
 * First delay before a device write is retried (then doubled). Short, because
 * the whole write must finish within HomeKit's limit and an immediate retry
 * during a load balancer burst succeeds about as often as a delayed one.
 */
const WRITE_RETRY_BASE_DELAY_MS = 250;
/**
 * Default headers for API requests
 */
const DEFAULT_HEADERS = {
    'Content-Type': 'application/json; charset=utf-8',
};
/**
 * Largest Leviton JSON body the client will buffer.
 *
 * Enforced while reading, not after `response.text()`. Login, account, and
 * device-list payloads are small; a chunked response has no content-length,
 * so awaiting the whole body first would already have committed the memory
 * in the Homebridge process.
 */
exports.MAX_RESPONSE_BYTES = 1024 * 1024;
function responseTooLarge() {
    return new errors_1.ApiParseError(`Leviton returned more than the ${exports.MAX_RESPONSE_BYTES} byte limit`);
}
/**
 * Read a response body, refusing to buffer more than {@link MAX_RESPONSE_BYTES}.
 *
 * Test doubles that only implement `text()` fall back to that path and are
 * checked after the fact. Live `fetch` responses are metered from the stream.
 */
async function readBoundedText(response) {
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > exports.MAX_RESPONSE_BYTES) {
        throw new errors_1.ApiParseError(`Leviton announced ${declared} bytes, beyond the ${exports.MAX_RESPONSE_BYTES} byte limit`);
    }
    const body = response.body;
    if (!body || typeof body.getReader !== 'function') {
        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > exports.MAX_RESPONSE_BYTES) {
            throw responseTooLarge();
        }
        return text;
    }
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const result = await reader.read();
            const chunk = result.value;
            if (result.done || chunk === undefined) {
                break;
            }
            // isView, not instanceof: fetch's chunks can come from another realm.
            if (!ArrayBuffer.isView(chunk)) {
                throw new errors_1.ApiParseError('Leviton sent a response body that is not bytes');
            }
            total += chunk.byteLength;
            if (total > exports.MAX_RESPONSE_BYTES) {
                throw responseTooLarge();
            }
            chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        }
    }
    finally {
        reader.releaseLock?.();
    }
    return Buffer.concat(chunks).toString('utf8');
}
/**
 * Convert object to URL query string
 */
function toQueryString(params) {
    return Object.entries(params)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join('&');
}
/**
 * Transient errors worth retrying: network/timeouts and 5xx responses.
 * Auth (401/403), not-found (404), and rate-limit (429) errors are excluded so
 * they surface immediately to the caller.
 */
function isTransientError(error) {
    if (error instanceof errors_1.NetworkError) {
        return true; // includes TimeoutError
    }
    if (error instanceof errors_1.ApiResponseError) {
        return error.httpStatus >= 500 && error.httpStatus < 600;
    }
    return false;
}
/**
 * Errors that should count against the circuit breaker: server-side and
 * connectivity problems. Client errors (4xx) reflect the request, not service
 * health, and must not trip the breaker.
 */
function isCircuitBreakerFailure(error) {
    if (error instanceof errors_1.NetworkError || error instanceof errors_1.ApiParseError) {
        return true;
    }
    if (error instanceof errors_1.ApiResponseError) {
        return error.httpStatus >= 500 && error.httpStatus < 600;
    }
    return false;
}
/**
 * Throws the caller's abort reason (or a generic timeout) if `signal` has fired.
 */
function throwIfAborted(signal, timeoutMs) {
    if (signal?.aborted) {
        throw abortReason(signal, timeoutMs);
    }
}
function abortReason(signal, timeoutMs) {
    return signal.reason instanceof Error ? signal.reason : new errors_1.TimeoutError(timeoutMs);
}
/**
 * Leviton API client
 */
class LevitonApiClient {
    config;
    rateLimiter;
    circuitBreaker;
    cache;
    deduplicator;
    // Bumped when a cache key is invalidated. A read stores its result only if
    // the count is unchanged since it started, so it cannot restore stale data.
    cacheGenerations = new Map();
    constructor(config = {}) {
        this.config = { ...exports.DEFAULT_API_CONFIG, ...config };
        // Each client owns its resilience state so independent platform instances
        // (e.g. multiple Leviton accounts) don't share a circuit breaker, rate
        // limiter, or cache and trip each other.
        this.rateLimiter = new rate_limiter_1.RateLimiter();
        this.circuitBreaker = new circuit_breaker_1.CircuitBreaker({
            onStateChange: (from, to) => this.logCircuitTransition(from, to),
        });
        this.cache = new cache_1.ResponseCache({ ttlMs: this.config.cacheTtl });
        this.deduplicator = new request_queue_1.RequestDeduplicator();
    }
    /**
     * Surface circuit-breaker transitions so operators can see when Leviton
     * requests start failing and when they work again. The breaker never
     * refuses a request: during a load balancer burst about half still succeed.
     */
    logCircuitTransition(from, to) {
        if (to === circuit_breaker_1.CircuitState.OPEN) {
            this.config.logger?.warn?.(`Leviton requests failing (Circuit Breaker ${from} -> ${to})`);
            this.config.onCircuitOpen?.();
        }
        else if (to === circuit_breaker_1.CircuitState.CLOSED) {
            this.config.logger?.info?.(`Leviton requests successful (Circuit Breaker ${from} -> ${to})`);
        }
        else {
            this.config.logger?.debug?.(`Circuit Breaker ${from} -> ${to}`);
        }
    }
    /**
     * Make an API request with all protections
     */
    async request(url, options = {}, requestOptions = {}) {
        const { useCache = false, cacheKey = url, bypassCircuitBreaker: _bypassCircuitBreaker = false, debugLog = () => { }, } = requestOptions;
        const method = options.method || 'GET';
        const dedupeKey = `${method}:${url}`;
        const address = (0, sanitizers_1.describeUrl)(url, this.config.baseUrl);
        debugLog(`[API] ${method} ${address}`);
        // Check cache first
        if (useCache && method === 'GET') {
            const cached = this.cache.get(cacheKey);
            if (cached !== null) {
                debugLog(`[API] Cache hit: ${address}`);
                return cached;
            }
        }
        // Deduplicate concurrent requests for same resource
        if (useCache && method === 'GET') {
            return this.deduplicator.execute(dedupeKey, () => this.executeRequest(url, options, requestOptions));
        }
        return this.executeRequest(url, options, requestOptions);
    }
    /**
     * Execute the actual request, reporting a metrics sample around the full
     * logical request (including breaker/rate-limit rejections, timeouts, and
     * errors) when a `metrics` hook is configured.
     */
    async executeRequest(url, options, requestOptions) {
        if (!this.config.metrics) {
            return this.runRequest(url, options, requestOptions);
        }
        const startTime = Date.now();
        let ok = false;
        let networked = false;
        try {
            const result = await this.runRequest(url, options, requestOptions, () => {
                networked = true;
            });
            ok = true;
            return result;
        }
        finally {
            // A request stopped because its outcome is already confirmed did not fail.
            const { signal } = requestOptions;
            const confirmed = signal?.aborted === true && signal.reason instanceof errors_1.AlreadyConfirmedError;
            this.config.metrics({ durationMs: Date.now() - startTime, ok: ok || confirmed, networked });
        }
    }
    /**
     * Run a single logical request with circuit breaker, rate limiting, retry,
     * and caching protections. `markNetworked` is invoked once the request clears
     * the pre-flight gates and is about to hit the network.
     */
    async runRequest(url, options, requestOptions, markNetworked = () => { }) {
        const { useCache = false, cacheKey = url, bypassCircuitBreaker = false, debugLog = () => { }, signal, canRetry = () => true, attemptTimeoutMs = this.config.timeout, retryBaseDelayMs = 500, maxAttempts = this.config.maxRetryAttempts, onAttempt, } = requestOptions;
        const method = options.method || 'GET';
        const cacheGeneration = this.cacheGenerations.get(cacheKey) ?? 0;
        throwIfAborted(signal, attemptTimeoutMs);
        // The circuit breaker only tracks Leviton's health; it never refuses a
        // request. With one device list per poll the load is small, and during a
        // load balancer burst about half of requests still succeed.
        if (!bypassCircuitBreaker) {
            this.circuitBreaker.noteRequest();
        }
        // Rate limit write operations (counted once per logical request, not per retry)
        if (method !== 'GET') {
            if (!this.rateLimiter.tryAcquire()) {
                this.config.logger?.warn?.(`Rate limit exceeded for ${method} ${(0, sanitizers_1.describeUrl)(url, this.config.baseUrl)}`);
                throw new errors_1.ApiResponseError(429, 'Rate limit exceeded');
            }
        }
        // Pre-flight gates cleared; a network fetch is about to be attempted.
        markNetworked();
        try {
            // Retry only transient failures (network, timeout, 5xx). Auth (401/403)
            // and rate-limit (429) errors are surfaced immediately so the platform's
            // token-refresh path and the caller can react without blocking here.
            let lastAttempt;
            const data = await (0, retry_1.withRetry)(async () => {
                // Checked per attempt, after the backoff delay, so a retry never
                // starts after the caller gave up or no longer wants it.
                throwIfAborted(signal, attemptTimeoutMs);
                if (lastAttempt && !canRetry()) {
                    throw lastAttempt.error;
                }
                try {
                    onAttempt?.();
                    return await this.fetchAndParse(url, options, debugLog, attemptTimeoutMs, signal);
                }
                catch (error) {
                    lastAttempt = { error };
                    throw error;
                }
            }, {
                maxAttempts: Math.max(1, maxAttempts),
                baseDelay: retryBaseDelayMs,
                maxDelay: 5000,
                backoffMultiplier: 2,
                shouldRetry: error => !signal?.aborted && isTransientError(error) && canRetry(),
                onRetry: (attempt, error) => debugLog(`[API] Retry ${attempt} after transient error: ${error.message}`),
            });
            if (!bypassCircuitBreaker) {
                this.circuitBreaker.recordSuccess();
            }
            // Cache response
            if (useCache && method === 'GET' && (this.cacheGenerations.get(cacheKey) ?? 0) === cacheGeneration) {
                this.cache.set(cacheKey, data);
            }
            return data;
        }
        catch (error) {
            // A single failure is recorded per logical request after retries are
            // exhausted, so retries don't artificially accelerate the breaker.
            if (!bypassCircuitBreaker) {
                if (isCircuitBreakerFailure(error)) {
                    this.circuitBreaker.recordFailure();
                }
                else if (error instanceof errors_1.LevitonError && error.httpStatus !== undefined) {
                    // Leviton answered, so the service is up even though it refused
                    // this request. In half-open this counts toward closing the circuit.
                    this.circuitBreaker.recordSuccess();
                }
            }
            throw error;
        }
    }
    /**
     * Performs a single fetch + parse cycle, translating low-level failures into
     * typed errors. Intentionally free of circuit-breaker, rate-limit, and cache
     * side effects so it can be safely retried.
     */
    async fetchAndParse(url, options, debugLog, timeoutMs, callerSignal) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        const abortFromCaller = () => controller.abort();
        callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
        try {
            const response = await fetch(url, {
                ...options,
                signal: controller.signal,
                headers: {
                    ...DEFAULT_HEADERS,
                    ...options.headers,
                },
                // After the spread so a caller cannot turn following back on. Leviton
                // never redirects these calls; the default would chase hops and, on a
                // 307/308, replay a login POST (email and password) to the Location.
                redirect: 'error',
            });
            const responseText = await readBoundedText(response);
            // A successful body can hold the home's location and device addresses,
            // and Leviton's error text can repeat the account's ids. Debug logs end up
            // in bug reports, so neither is shown.
            debugLog(response.ok
                ? `[API] Response: ${response.status} (${Buffer.byteLength(responseText, 'utf8')} bytes)`
                : `[API] Response: ${response.status} ${(0, sanitizers_1.describeErrorBody)(responseText)}`);
            if (!response.ok) {
                throw (0, errors_1.createApiError)(response.status, response.statusText, responseText);
            }
            const contentType = response.headers.get('content-type') || '';
            if (!contentType.includes('application/json') && !contentType.includes('text/json')) {
                throw new errors_1.ApiParseError(`Expected JSON response, got ${contentType}`, responseText);
            }
            if (!responseText || responseText.trim().length === 0) {
                throw new errors_1.ApiParseError('Empty response body');
            }
            try {
                return JSON.parse(responseText);
            }
            catch {
                // The parser's own message quotes the body, which can hold a token.
                throw new errors_1.ApiParseError(`Failed to parse JSON (${Buffer.byteLength(responseText, 'utf8')} bytes)`, responseText);
            }
        }
        catch (error) {
            if (error.name === 'AbortError') {
                if (callerSignal?.aborted) {
                    throw abortReason(callerSignal, timeoutMs);
                }
                throw new errors_1.TimeoutError(timeoutMs);
            }
            if (error instanceof TypeError || error.message?.includes('fetch')) {
                throw new errors_1.NetworkError(error.message, { cause: error });
            }
            throw error;
        }
        finally {
            clearTimeout(timeoutId);
            callerSignal?.removeEventListener('abort', abortFromCaller);
        }
    }
    /**
     * Login and get authentication token
     */
    async login(email, password, debugLog) {
        const validEmail = (0, validators_1.validateEmail)(email);
        const validPassword = (0, validators_1.validatePassword)(password);
        const query = toQueryString({ include: 'user' });
        const url = `${this.config.baseUrl}/Person/login?${query}`;
        debugLog?.('[login] Authenticating user');
        const response = await this.request(url, {
            method: 'POST',
            body: JSON.stringify({ email: validEmail, password: validPassword }),
        }, {
            bypassCircuitBreaker: true, // Login bypasses circuit breaker
            debugLog,
        });
        if (!response.id || !response.userId) {
            throw new errors_1.AuthenticationError('Invalid login response: missing token or userId');
        }
        debugLog?.(`[login] Success, token: ${(0, sanitizers_1.maskToken)(response.id)}`);
        return response;
    }
    /**
     * Get residential permissions for a person
     */
    async getResidentialPermissions(personId, token, debugLog) {
        const validPersonId = (0, validators_1.validateDeviceId)(personId);
        const validToken = (0, validators_1.validateToken)(token);
        const url = `${this.config.baseUrl}/Person/${validPersonId}/residentialPermissions`;
        return this.request(url, {
            method: 'GET',
            headers: { Authorization: validToken },
        }, { debugLog });
    }
    /**
     * Get residential account details
     */
    async getResidentialAccount(accountId, token, debugLog) {
        const validAccountId = (0, validators_1.validateDeviceId)(accountId);
        const validToken = (0, validators_1.validateToken)(token);
        const url = `${this.config.baseUrl}/ResidentialAccounts/${validAccountId}`;
        return this.request(url, {
            method: 'GET',
            headers: { Authorization: validToken },
        }, { debugLog });
    }
    /**
     * Get residences using v2 API
     */
    async getResidences(residenceObjectId, token, debugLog) {
        const validId = (0, validators_1.validateDeviceId)(residenceObjectId);
        const validToken = (0, validators_1.validateToken)(token);
        const url = `${this.config.baseUrl}/ResidentialAccounts/${validId}/residences`;
        return this.request(url, {
            method: 'GET',
            headers: { Authorization: validToken },
        }, { debugLog });
    }
    /**
     * Get IoT switches for a residence
     */
    async getDevices(residenceId, token, debugLog) {
        const validResidenceId = (0, validators_1.validateDeviceId)(residenceId);
        const validToken = (0, validators_1.validateToken)(token);
        const url = `${this.config.baseUrl}/Residences/${validResidenceId}/iotSwitches`;
        return this.request(url, {
            method: 'GET',
            headers: { Authorization: validToken },
        }, { debugLog });
    }
    /**
     * Get status of a specific device
     */
    async getDeviceStatus(deviceId, token, debugLog, options = {}) {
        const validDeviceId = (0, validators_1.validateDeviceId)(deviceId);
        const validToken = (0, validators_1.validateToken)(token);
        const url = `${this.config.baseUrl}/IotSwitches/${validDeviceId}`;
        const cacheKey = `device:${validDeviceId}`;
        return this.request(url, {
            method: 'GET',
            headers: { Authorization: validToken },
        }, {
            useCache: true,
            cacheKey,
            debugLog,
            bypassCircuitBreaker: options.bypassCircuitBreaker,
        });
    }
    /**
     * Update device state
     */
    async setDeviceState(deviceId, token, state, options = {}) {
        const validDeviceId = (0, validators_1.validateDeviceId)(deviceId);
        const validToken = (0, validators_1.validateToken)(token);
        // Validate state
        const body = {};
        if (state.power !== undefined) {
            body.power = (0, validators_1.validatePowerState)(state.power);
        }
        if (state.brightness !== undefined) {
            body.brightness = (0, validators_1.validateBrightness)(state.brightness);
        }
        if (Object.keys(body).length === 0) {
            throw new errors_1.ValidationError('state', 'At least one of power or brightness must be provided');
        }
        const url = `${this.config.baseUrl}/IotSwitches/${validDeviceId}`;
        const cacheKey = `device:${validDeviceId}`;
        try {
            return await this.request(url, {
                method: 'PUT',
                body: JSON.stringify(body),
                headers: { Authorization: validToken },
            }, {
                debugLog: options.debugLog,
                signal: options.signal,
                canRetry: options.canRetry,
                attemptTimeoutMs: options.attemptTimeoutMs,
                retryBaseDelayMs: WRITE_RETRY_BASE_DELAY_MS,
                maxAttempts: options.maxAttempts,
                onAttempt: options.onAttempt,
                // A HomeKit tap is rare and the person is waiting for it. During a
                // load balancer burst about half of requests still succeed, so a
                // breaker opened by failing polls must not refuse taps outright, and
                // taps do not count toward opening it.
                bypassCircuitBreaker: true,
            });
        }
        finally {
            // Also on failure: a timed-out or aborted PUT may still have been applied,
            // so a cached pre-write status must not be served to a follow-up read.
            this.invalidateCacheKey(cacheKey, url);
        }
    }
    /**
     * Set device power
     */
    async setPower(deviceId, token, power, options = {}) {
        return this.setDeviceState(deviceId, token, { power: power ? 'ON' : 'OFF' }, options);
    }
    /**
     * Set device brightness
     */
    async setBrightness(deviceId, token, brightness, options = {}) {
        return this.setDeviceState(deviceId, token, { brightness }, options);
    }
    /**
     * Clear response cache
     */
    clearCache() {
        this.cache.clear();
    }
    /**
     * Invalidate cache for a specific device
     */
    invalidateDeviceCache(deviceId) {
        this.invalidateCacheKey(`device:${deviceId}`, `${this.config.baseUrl}/IotSwitches/${deviceId}`);
    }
    /**
     * Drops a cached status, stops sharing an in-flight read of it, and keeps a
     * read that started earlier from caching its now-stale answer.
     */
    invalidateCacheKey(cacheKey, url) {
        this.cache.delete(cacheKey);
        this.cacheGenerations.set(cacheKey, (this.cacheGenerations.get(cacheKey) ?? 0) + 1);
        this.deduplicator.forget(`GET:${url}`);
    }
    /**
     * Get client status
     */
    getStatus() {
        return {
            circuitBreaker: this.circuitBreaker.getStatus(),
            rateLimiter: this.rateLimiter.getStatus(),
            cache: this.cache.getStats(),
        };
    }
    /**
     * Reset all client state (for testing)
     */
    reset() {
        this.cache.clear();
        this.circuitBreaker.reset();
        this.rateLimiter.reset();
        this.deduplicator.clear();
    }
}
exports.LevitonApiClient = LevitonApiClient;
//# sourceMappingURL=client.js.map