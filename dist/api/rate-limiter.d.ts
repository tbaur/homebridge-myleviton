/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Token bucket rate limiter for API requests
 */
/**
 * Rate limiter configuration
 */
export interface RateLimiterConfig {
    /** Maximum requests per window */
    maxRequests: number;
    /** Window duration in milliseconds */
    windowMs: number;
}
/**
 * Default rate limiter configuration.
 * Leviton allows max 99 devices per residence. The rate limiter applies only
 * to non-GET (write) operations; read requests are not throttled by this limiter.
 */
export declare const DEFAULT_RATE_LIMITER_CONFIG: RateLimiterConfig;
/**
 * Token bucket rate limiter
 * Prevents overwhelming the Leviton API with too many requests
 */
export declare class RateLimiter {
    private readonly maxRequests;
    private readonly windowMs;
    private requests;
    constructor(config?: Partial<RateLimiterConfig>);
    /**
     * Clean up expired request timestamps
     */
    private cleanup;
    /**
     * Get current request count in window
     */
    get currentCount(): number;
    /**
     * Get remaining requests in window
     */
    get remaining(): number;
    /**
     * Get time until window resets (oldest request expires)
     */
    get resetTime(): number;
    /**
     * Try to acquire a request token
     * @returns true if acquired, false if rate limited
     */
    tryAcquire(): boolean;
    /**
     * Reset the rate limiter
     */
    reset(): void;
    /**
     * Get rate limiter status for monitoring
     */
    getStatus(): {
        currentCount: number;
        maxRequests: number;
        remaining: number;
        resetTime: number;
        windowMs: number;
    };
}
//# sourceMappingURL=rate-limiter.d.ts.map