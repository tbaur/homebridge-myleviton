/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import {
  withRetry,
  sleep,
  calculateBackoffDelay,
} from '../../src/utils/retry'
import { RateLimitError, AuthenticationError, ConfigurationError, NetworkError } from '../../src/errors'

// Restored after each test, so a failed test cannot leave fake timers on.
afterEach(() => {
  jest.useRealTimers()
})

describe('sleep', () => {
  it('resolves once the given time has passed, and not before', async () => {
    jest.useFakeTimers()
    let resolved = false
    const done = sleep(100).then(() => {
      resolved = true
    })

    await jest.advanceTimersByTimeAsync(99)
    expect(resolved).toBe(false)

    await jest.advanceTimersByTimeAsync(1)
    await done
    expect(resolved).toBe(true)
  })
})

describe('calculateBackoffDelay', () => {
  it('should calculate exponential backoff', () => {
    const delay1 = calculateBackoffDelay(1, 1000, 30000, 2)
    const delay2 = calculateBackoffDelay(2, 1000, 30000, 2)
    const delay3 = calculateBackoffDelay(3, 1000, 30000, 2)
    
    // Allow for jitter (±25%)
    expect(delay1).toBeGreaterThan(750)
    expect(delay1).toBeLessThan(1250)
    
    expect(delay2).toBeGreaterThan(1500)
    expect(delay2).toBeLessThan(2500)
    
    expect(delay3).toBeGreaterThan(3000)
    expect(delay3).toBeLessThan(5000)
  })

  it('should cap at maxDelay', () => {
    const delay = calculateBackoffDelay(10, 1000, 5000, 2)
    
    expect(delay).toBeLessThanOrEqual(5000)
  })

  it('should add jitter', () => {
    const delays = new Set<number>()
    for (let i = 0; i < 10; i++) {
      delays.add(calculateBackoffDelay(1, 1000, 30000, 2))
    }
    
    // With jitter, we should get some variance
    expect(delays.size).toBeGreaterThan(1)
  })
})

describe('withRetry', () => {
  it('should return result on first success', async () => {
    const fn = jest.fn().mockResolvedValue('success')
    
    const result = await withRetry(fn, { maxAttempts: 3 })
    
    expect(result).toBe('success')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('retries a network failure by default', async () => {
    const fn = jest.fn()
      .mockRejectedValueOnce(new NetworkError('socket hang up'))
      .mockResolvedValueOnce('success')
    
    const result = await withRetry(fn, { 
      maxAttempts: 3,
      baseDelay: 10, // Fast for testing
    })
    
    expect(result).toBe('success')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('should throw after max attempts', async () => {
    const error = new NetworkError('socket hang up')
    const fn = jest.fn().mockRejectedValue(error)
    
    await expect(withRetry(fn, { 
      maxAttempts: 3,
      baseDelay: 10,
    })).rejects.toThrow(NetworkError)
    
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('does not retry an authentication error by default', async () => {
    const fn = jest.fn().mockRejectedValue(new AuthenticationError())

    await expect(withRetry(fn, { maxAttempts: 3, baseDelay: 10 })).rejects.toThrow(AuthenticationError)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('should not retry non-retryable errors', async () => {
    const error = new ConfigurationError('config error')
    const fn = jest.fn().mockRejectedValue(error)
    
    await expect(withRetry(fn, { maxAttempts: 3 })).rejects.toThrow(ConfigurationError)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('waits the retryAfter of a RateLimitError when the caller retries it', async () => {
    jest.useFakeTimers()
    const fn = jest.fn()
      .mockRejectedValueOnce(new RateLimitError('rate limited', 1)) // 1 second
      .mockResolvedValueOnce('success')

    // The normal backoff is 10 ms here, so only retryAfter explains a 1 s wait.
    const result = withRetry(fn, { maxAttempts: 3, baseDelay: 10, maxDelay: 10, shouldRetry: () => true })
    await jest.advanceTimersByTimeAsync(999)
    expect(fn).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toBe('success')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('should call onRetry callback', async () => {
    const onRetry = jest.fn()
    const fn = jest.fn()
      .mockRejectedValueOnce(new NetworkError('socket hang up'))
      .mockResolvedValueOnce('success')
    
    await withRetry(fn, { 
      maxAttempts: 3,
      baseDelay: 10,
      onRetry,
    })
    
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledWith(1, expect.any(NetworkError))
  })
})
