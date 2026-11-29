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
  maxRequests: number
  /** Window duration in milliseconds */
  windowMs: number
}

/**
 * Default rate limiter configuration.
 * Leviton allows max 99 devices per residence. The rate limiter applies only
 * to non-GET (write) operations; read requests are not throttled by this limiter.
 */
export const DEFAULT_RATE_LIMITER_CONFIG: RateLimiterConfig = {
  maxRequests: 300,
  windowMs: 60000, // 1 minute
}

/**
 * Token bucket rate limiter
 * Prevents overwhelming the Leviton API with too many requests
 */
export class RateLimiter {
  private readonly maxRequests: number
  private readonly windowMs: number
  private requests: number[] = []

  constructor(config: Partial<RateLimiterConfig> = {}) {
    const merged = { ...DEFAULT_RATE_LIMITER_CONFIG, ...config }
    this.maxRequests = merged.maxRequests
    this.windowMs = merged.windowMs
  }

  /**
   * Clean up expired request timestamps
   */
  private cleanup(): void {
    const now = Date.now()
    this.requests = this.requests.filter(timestamp => now - timestamp < this.windowMs)
  }

  /**
   * Get current request count in window
   */
  get currentCount(): number {
    this.cleanup()
    return this.requests.length
  }

  /**
   * Get remaining requests in window
   */
  get remaining(): number {
    return Math.max(0, this.maxRequests - this.currentCount)
  }

  /**
   * Get time until window resets (oldest request expires)
   */
  get resetTime(): number {
    if (this.requests.length === 0) {return 0}
    const oldest = Math.min(...this.requests)
    return Math.max(0, this.windowMs - (Date.now() - oldest))
  }

  /**
   * Try to acquire a request token
   * @returns true if acquired, false if rate limited
   */
  tryAcquire(): boolean {
    this.cleanup()

    if (this.requests.length >= this.maxRequests) {
      return false
    }

    this.requests.push(Date.now())
    return true
  }

  /**
   * Reset the rate limiter
   */
  reset(): void {
    this.requests = []
  }

  /**
   * Get rate limiter status for monitoring
   */
  getStatus(): {
    currentCount: number
    maxRequests: number
    remaining: number
    resetTime: number
    windowMs: number
  } {
    return {
      currentCount: this.currentCount,
      maxRequests: this.maxRequests,
      remaining: this.remaining,
      resetTime: this.resetTime,
      windowMs: this.windowMs,
    }
  }
}
