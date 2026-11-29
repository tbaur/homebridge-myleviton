"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Token bucket rate limiter for API requests
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.RateLimiter = exports.DEFAULT_RATE_LIMITER_CONFIG = void 0;
/**
 * Default rate limiter configuration.
 * Leviton allows max 99 devices per residence. The rate limiter applies only
 * to non-GET (write) operations; read requests are not throttled by this limiter.
 */
exports.DEFAULT_RATE_LIMITER_CONFIG = {
    maxRequests: 300,
    windowMs: 60000, // 1 minute
};
/**
 * Token bucket rate limiter
 * Prevents overwhelming the Leviton API with too many requests
 */
class RateLimiter {
    maxRequests;
    windowMs;
    requests = [];
    constructor(config = {}) {
        const merged = { ...exports.DEFAULT_RATE_LIMITER_CONFIG, ...config };
        this.maxRequests = merged.maxRequests;
        this.windowMs = merged.windowMs;
    }
    /**
     * Clean up expired request timestamps
     */
    cleanup() {
        const now = Date.now();
        this.requests = this.requests.filter(timestamp => now - timestamp < this.windowMs);
    }
    /**
     * Get current request count in window
     */
    get currentCount() {
        this.cleanup();
        return this.requests.length;
    }
    /**
     * Get remaining requests in window
     */
    get remaining() {
        return Math.max(0, this.maxRequests - this.currentCount);
    }
    /**
     * Get time until window resets (oldest request expires)
     */
    get resetTime() {
        if (this.requests.length === 0) {
            return 0;
        }
        const oldest = Math.min(...this.requests);
        return Math.max(0, this.windowMs - (Date.now() - oldest));
    }
    /**
     * Try to acquire a request token
     * @returns true if acquired, false if rate limited
     */
    tryAcquire() {
        this.cleanup();
        if (this.requests.length >= this.maxRequests) {
            return false;
        }
        this.requests.push(Date.now());
        return true;
    }
    /**
     * Reset the rate limiter
     */
    reset() {
        this.requests = [];
    }
    /**
     * Get rate limiter status for monitoring
     */
    getStatus() {
        return {
            currentCount: this.currentCount,
            maxRequests: this.maxRequests,
            remaining: this.remaining,
            resetTime: this.resetTime,
            windowMs: this.windowMs,
        };
    }
}
exports.RateLimiter = RateLimiter;
//# sourceMappingURL=rate-limiter.js.map