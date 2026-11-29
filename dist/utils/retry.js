"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Centralized retry logic with configurable policies
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_RETRY_POLICY = void 0;
exports.sleep = sleep;
exports.calculateBackoffDelay = calculateBackoffDelay;
exports.withRetry = withRetry;
const errors_1 = require("../errors");
/**
 * Default retry policy
 */
exports.DEFAULT_RETRY_POLICY = {
    maxAttempts: 3,
    baseDelay: 1000,
    maxDelay: 30000,
    backoffMultiplier: 2,
};
/**
 * Sleep for a specified duration
 */
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
/**
 * Calculate delay with exponential backoff and jitter
 */
function calculateBackoffDelay(attempt, baseDelay, maxDelay, multiplier) {
    // Exponential backoff
    const exponentialDelay = baseDelay * Math.pow(multiplier, attempt - 1);
    // Add jitter (±25%)
    const jitter = exponentialDelay * 0.25 * (Math.random() * 2 - 1);
    // Cap at max delay
    return Math.min(exponentialDelay + jitter, maxDelay);
}
/**
 * Execute a function with retry logic
 */
async function withRetry(fn, policy = {}) {
    const { maxAttempts, baseDelay, maxDelay, backoffMultiplier, onRetry, shouldRetry, } = { ...exports.DEFAULT_RETRY_POLICY, ...policy };
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await fn();
        }
        catch (error) {
            lastError = error;
            // Without a predicate only network failures and timeouts are retried.
            const isRetryable = shouldRetry ? shouldRetry(error) : error instanceof errors_1.NetworkError;
            if (!isRetryable || attempt === maxAttempts) {
                throw error;
            }
            // Calculate delay
            let delay;
            if (error instanceof errors_1.RateLimitError) {
                // Use retry-after from rate limit error if available
                delay = error.retryAfter * 1000;
            }
            else {
                delay = calculateBackoffDelay(attempt, baseDelay, maxDelay, backoffMultiplier);
            }
            // Call retry callback if provided
            onRetry?.(attempt, error);
            // Wait before retrying
            await sleep(delay);
        }
    }
    throw lastError;
}
//# sourceMappingURL=retry.js.map