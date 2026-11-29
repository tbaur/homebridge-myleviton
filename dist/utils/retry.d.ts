/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Centralized retry logic with configurable policies
 */
import type { RetryPolicy } from '../types';
/**
 * Default retry policy
 */
export declare const DEFAULT_RETRY_POLICY: RetryPolicy;
/**
 * Sleep for a specified duration
 */
export declare function sleep(ms: number): Promise<void>;
/**
 * Calculate delay with exponential backoff and jitter
 */
export declare function calculateBackoffDelay(attempt: number, baseDelay: number, maxDelay: number, multiplier: number): number;
/**
 * Execute a function with retry logic
 */
export declare function withRetry<T>(fn: () => Promise<T>, policy?: Partial<RetryPolicy>): Promise<T>;
//# sourceMappingURL=retry.d.ts.map