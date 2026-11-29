/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Centralized retry logic with configurable policies
 */

import { NetworkError, RateLimitError } from '../errors'
import type { RetryPolicy } from '../types'

/**
 * Default retry policy
 */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelay: 1000,
  maxDelay: 30000,
  backoffMultiplier: 2,
}

/**
 * Sleep for a specified duration
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Calculate delay with exponential backoff and jitter
 */
export function calculateBackoffDelay(
  attempt: number,
  baseDelay: number,
  maxDelay: number,
  multiplier: number,
): number {
  // Exponential backoff
  const exponentialDelay = baseDelay * Math.pow(multiplier, attempt - 1)
  
  // Add jitter (±25%)
  const jitter = exponentialDelay * 0.25 * (Math.random() * 2 - 1)
  
  // Cap at max delay
  return Math.min(exponentialDelay + jitter, maxDelay)
}

/**
 * Execute a function with retry logic
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  policy: Partial<RetryPolicy> = {},
): Promise<T> {
  const {
    maxAttempts,
    baseDelay,
    maxDelay,
    backoffMultiplier,
    onRetry,
    shouldRetry,
  } = { ...DEFAULT_RETRY_POLICY, ...policy }

  let lastError: Error | undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn()
    } catch (error) {
      lastError = error as Error

      // Without a predicate only network failures and timeouts are retried.
      const isRetryable = shouldRetry ? shouldRetry(error) : error instanceof NetworkError
      
      if (!isRetryable || attempt === maxAttempts) {
        throw error
      }

      // Calculate delay
      let delay: number
      if (error instanceof RateLimitError) {
        // Use retry-after from rate limit error if available
        delay = error.retryAfter * 1000
      } else {
        delay = calculateBackoffDelay(attempt, baseDelay, maxDelay, backoffMultiplier)
      }

      // Call retry callback if provided
      onRetry?.(attempt, error as Error)

      // Wait before retrying
      await sleep(delay)
    }
  }

  throw lastError!
}
