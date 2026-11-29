/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import {
  CircuitBreaker,
  CircuitState,
} from '../../src/api/circuit-breaker'

describe('CircuitBreaker', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  describe('initial state', () => {
    it('should start in CLOSED state', () => {
      const breaker = new CircuitBreaker()
      
      expect(breaker.state).toBe(CircuitState.CLOSED)
      expect(breaker.isOpen).toBe(false)
    })

    it('should allow requests when closed', () => {
      const breaker = new CircuitBreaker()
      
      expect(breaker.canRequest()).toBe(true)
    })
  })

  describe('failure tracking', () => {
    it('should open after threshold failures', () => {
      const breaker = new CircuitBreaker({ failureThreshold: 3 })
      
      breaker.recordFailure()
      breaker.recordFailure()
      expect(breaker.state).toBe(CircuitState.CLOSED)
      
      breaker.recordFailure()
      expect(breaker.state).toBe(CircuitState.OPEN)
      expect(breaker.isOpen).toBe(true)
    })

    it('should block requests when open', () => {
      const breaker = new CircuitBreaker({ failureThreshold: 1 })
      
      breaker.recordFailure()
      
      expect(breaker.canRequest()).toBe(false)
    })

    it('should expire old failures', () => {
      const breaker = new CircuitBreaker({ 
        failureThreshold: 3,
        failureWindow: 1000,
      })
      
      breaker.recordFailure()
      breaker.recordFailure()
      
      // Advance past failure window
      jest.advanceTimersByTime(1100)
      
      breaker.recordSuccess() // Triggers cleanup
      
      // Old failures should be expired
      const status = breaker.getStatus()
      expect(status.failures).toBe(0)
    })
  })

  describe('half-open state', () => {
    it('should transition to half-open after reset timeout', () => {
      const breaker = new CircuitBreaker({ 
        failureThreshold: 1,
        resetTimeout: 1000,
      })
      
      breaker.recordFailure()
      expect(breaker.state).toBe(CircuitState.OPEN)
      
      // Advance past reset timeout
      jest.advanceTimersByTime(1100)
      
      // Should allow test request
      expect(breaker.canRequest()).toBe(true)
      expect(breaker.state).toBe(CircuitState.HALF_OPEN)
    })

    it('should limit requests in half-open', () => {
      const breaker = new CircuitBreaker({ 
        failureThreshold: 1,
        resetTimeout: 1000,
        halfOpenMax: 2,
      })
      
      breaker.recordFailure()
      jest.advanceTimersByTime(1100)
      
      // First requests allowed
      expect(breaker.canRequest()).toBe(true)
      breaker.trackHalfOpenRequest()
      expect(breaker.canRequest()).toBe(true)
      breaker.trackHalfOpenRequest()
      
      // Third blocked
      expect(breaker.canRequest()).toBe(false)
    })

    it('reopens a half-open slot when a probe is released', () => {
      const breaker = new CircuitBreaker({
        failureThreshold: 1,
        resetTimeout: 1000,
        halfOpenMax: 1,
      })

      breaker.recordFailure()
      jest.advanceTimersByTime(1100)
      expect(breaker.canRequest()).toBe(true)
      breaker.trackHalfOpenRequest()
      expect(breaker.canRequest()).toBe(false)

      breaker.releaseHalfOpenRequest()
      expect(breaker.canRequest()).toBe(true)
      expect(breaker.state).toBe(CircuitState.HALF_OPEN)

      // A release with no slot taken does nothing.
      breaker.releaseHalfOpenRequest()
      expect(breaker.getStatus().halfOpenRequests).toBe(0)
    })

    it('should close after enough successes in half-open', () => {
      const breaker = new CircuitBreaker({ 
        failureThreshold: 1,
        resetTimeout: 1000,
        halfOpenMax: 2,
      })
      
      breaker.recordFailure()
      jest.advanceTimersByTime(1100)
      breaker.canRequest() // Trigger half-open
      
      breaker.recordSuccess()
      expect(breaker.state).toBe(CircuitState.HALF_OPEN)
      
      breaker.recordSuccess()
      expect(breaker.state).toBe(CircuitState.CLOSED)
    })

    it('should re-open on failure in half-open', () => {
      const breaker = new CircuitBreaker({ 
        failureThreshold: 1,
        resetTimeout: 1000,
      })
      
      breaker.recordFailure()
      jest.advanceTimersByTime(1100)
      breaker.canRequest() // Trigger half-open
      
      breaker.recordFailure()
      
      expect(breaker.state).toBe(CircuitState.OPEN)
    })
  })

  describe('reset', () => {
    it('should reset all state', () => {
      const breaker = new CircuitBreaker({ failureThreshold: 1 })
      
      breaker.recordFailure()
      expect(breaker.state).toBe(CircuitState.OPEN)
      
      breaker.reset()
      
      expect(breaker.state).toBe(CircuitState.CLOSED)
      expect(breaker.isOpen).toBe(false)
      expect(breaker.getStatus().failures).toBe(0)
    })
  })

  describe('getStatus', () => {
    it('should return complete status', () => {
      const breaker = new CircuitBreaker({ 
        failureThreshold: 5,
        resetTimeout: 30000,
      })
      
      breaker.recordFailure()
      breaker.recordFailure()
      
      const status = breaker.getStatus()
      
      expect(status).toEqual({
        state: CircuitState.CLOSED,
        failures: 2,
        successes: 0,
        lastFailureTime: expect.any(Number),
        halfOpenRequests: 0,
        isOpen: false,
        remainingResetTime: null,
      })
    })

    it('should include remainingResetTime when open', () => {
      const breaker = new CircuitBreaker({ 
        failureThreshold: 1,
        resetTimeout: 30000,
      })
      
      breaker.recordFailure()
      
      const status = breaker.getStatus()
      
      expect(status.remainingResetTime).toBeGreaterThan(0)
      expect(status.remainingResetTime).toBeLessThanOrEqual(30000)
    })
  })

  describe('onStateChange callback', () => {
    it('fires on CLOSED -> OPEN and OPEN -> HALF_OPEN -> CLOSED transitions', () => {
      const transitions: Array<[CircuitState, CircuitState]> = []
      const breaker = new CircuitBreaker({
        failureThreshold: 2,
        resetTimeout: 0,
        halfOpenMax: 1,
        onStateChange: (from, to) => transitions.push([from, to]),
      })

      breaker.recordFailure()
      breaker.recordFailure() // trips open

      expect(transitions).toContainEqual([CircuitState.CLOSED, CircuitState.OPEN])

      // resetTimeout of 0 means the next canRequest() moves to HALF_OPEN
      expect(breaker.canRequest()).toBe(true)
      expect(transitions).toContainEqual([CircuitState.OPEN, CircuitState.HALF_OPEN])

      breaker.recordSuccess() // closes again (halfOpenMax = 1)
      expect(transitions).toContainEqual([CircuitState.HALF_OPEN, CircuitState.CLOSED])
    })

    it('does not fire when the state is unchanged', () => {
      const onStateChange = jest.fn()
      const breaker = new CircuitBreaker({ onStateChange })

      breaker.recordSuccess() // already CLOSED, no transition

      expect(onStateChange).not.toHaveBeenCalled()
    })
  })
})
