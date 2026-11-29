/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import { RateLimiter } from '../../src/api/rate-limiter'

describe('RateLimiter', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  describe('basic functionality', () => {
    it('should allow requests under limit', () => {
      const limiter = new RateLimiter({ maxRequests: 5, windowMs: 1000 })
      
      expect(limiter.tryAcquire()).toBe(true)
      expect(limiter.tryAcquire()).toBe(true)
      expect(limiter.tryAcquire()).toBe(true)
      expect(limiter.currentCount).toBe(3)
    })

    it('refuses a request over the limit and does not count it', () => {
      const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 })

      expect(limiter.tryAcquire()).toBe(true)
      expect(limiter.tryAcquire()).toBe(true)

      expect(limiter.tryAcquire()).toBe(false)
      expect(limiter.currentCount).toBe(2)
      expect(limiter.remaining).toBe(0)
    })

    it('allows requests again once the window has passed', () => {
      const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 })
      limiter.tryAcquire()
      limiter.tryAcquire()
      expect(limiter.tryAcquire()).toBe(false)

      jest.advanceTimersByTime(1000)

      expect(limiter.remaining).toBe(2)
      expect(limiter.tryAcquire()).toBe(true)
    })

    it('frees each request on its own as the window slides', () => {
      const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 })
      limiter.tryAcquire()
      jest.advanceTimersByTime(600)
      limiter.tryAcquire()

      // The first request leaves the window; the second is still in it.
      jest.advanceTimersByTime(400)

      expect(limiter.currentCount).toBe(1)
      expect(limiter.tryAcquire()).toBe(true)
      expect(limiter.tryAcquire()).toBe(false)
    })
  })

  describe('remaining and resetTime', () => {
    it('should track remaining requests', () => {
      const limiter = new RateLimiter({ maxRequests: 3, windowMs: 1000 })
      
      expect(limiter.remaining).toBe(3)
      
      limiter.tryAcquire()
      expect(limiter.remaining).toBe(2)
      
      limiter.tryAcquire()
      limiter.tryAcquire()
      expect(limiter.remaining).toBe(0)
    })

    it('reports the time until the oldest request leaves the window', () => {
      const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 })
      expect(limiter.resetTime).toBe(0)

      limiter.tryAcquire()
      expect(limiter.resetTime).toBe(1000)

      jest.advanceTimersByTime(400)
      expect(limiter.resetTime).toBe(600)
    })
  })

  describe('reset', () => {
    it('should clear all requests', () => {
      const limiter = new RateLimiter({ maxRequests: 2, windowMs: 1000 })
      
      limiter.tryAcquire()
      limiter.tryAcquire()
      expect(limiter.currentCount).toBe(2)
      
      limiter.reset()
      
      expect(limiter.currentCount).toBe(0)
      expect(limiter.remaining).toBe(2)
    })
  })

  describe('getStatus', () => {
    it('should return complete status', () => {
      const limiter = new RateLimiter({ maxRequests: 5, windowMs: 1000 })
      
      limiter.tryAcquire()
      limiter.tryAcquire()
      
      const status = limiter.getStatus()
      
      expect(status).toEqual({
        currentCount: 2,
        maxRequests: 5,
        remaining: 3,
        resetTime: expect.any(Number),
        windowMs: 1000,
      })
    })
  })
})
