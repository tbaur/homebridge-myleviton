/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import {
  LevitonError,
  AuthenticationError,
  RateLimitError,
  NetworkError,
  TimeoutError,
  ApiParseError,
  ApiResponseError,
  ConfigurationError,
  ValidationError,
  createApiError,
} from '../../src/errors'

describe('Error Hierarchy', () => {
  describe('LevitonError base class', () => {
    it('should have proper inheritance', () => {
      const error = new AuthenticationError('test')
      expect(error).toBeInstanceOf(Error)
      expect(error).toBeInstanceOf(LevitonError)
      expect(error).toBeInstanceOf(AuthenticationError)
    })

    it('should have timestamp', () => {
      const before = new Date()
      const error = new AuthenticationError('test')
      const after = new Date()
      
      expect(error.timestamp).toBeInstanceOf(Date)
      expect(error.timestamp.getTime()).toBeGreaterThanOrEqual(before.getTime())
      expect(error.timestamp.getTime()).toBeLessThanOrEqual(after.getTime())
    })

    it('should serialize to JSON', () => {
      const error = new AuthenticationError('test error')
      const json = error.toJSON()
      
      expect(json).toHaveProperty('name', 'AuthenticationError')
      expect(json).toHaveProperty('code', 'AUTH_ERROR')
      expect(json).toHaveProperty('message', 'test error')
      expect(json).toHaveProperty('isRetryable', false)
      expect(json).toHaveProperty('timestamp')
    })
  })

  describe('AuthenticationError', () => {
    it('should have correct properties', () => {
      const error = new AuthenticationError('auth failed')
      
      expect(error.code).toBe('AUTH_ERROR')
      expect(error.isRetryable).toBe(false)
      expect(error.httpStatus).toBe(401)
      expect(error.message).toBe('auth failed')
    })

    it('should have default message', () => {
      const error = new AuthenticationError()
      expect(error.message).toBe('Authentication failed')
    })
  })

  describe('RateLimitError', () => {
    it('should have retryAfter', () => {
      const error = new RateLimitError('rate limited', 30)
      
      expect(error.code).toBe('RATE_LIMITED')
      expect(error.isRetryable).toBe(true)
      expect(error.httpStatus).toBe(429)
      expect(error.retryAfter).toBe(30)
    })

    it('should have default retryAfter', () => {
      const error = new RateLimitError()
      expect(error.retryAfter).toBe(60)
    })
  })

  describe('NetworkError', () => {
    it('should store original error', () => {
      const cause = new Error('ECONNRESET')
      const error = new NetworkError('Network failed', { cause })
      
      expect(error.code).toBe('NETWORK_ERROR')
      expect(error.isRetryable).toBe(true)
      expect(error.originalError).toBe(cause)
    })
  })

  describe('TimeoutError', () => {
    it('should extend NetworkError', () => {
      const error = new TimeoutError(10000)
      
      expect(error).toBeInstanceOf(NetworkError)
      expect(error.code).toBe('TIMEOUT')
      expect(error.timeoutMs).toBe(10000)
      expect(error.message).toContain('10000')
    })
  })

  describe('ApiParseError', () => {
    it('should include response preview', () => {
      const longResponse = 'x'.repeat(300)
      const error = new ApiParseError('Parse failed', longResponse)
      
      expect(error.code).toBe('PARSE_ERROR')
      expect(error.isRetryable).toBe(false)
      expect(error.responsePreview).toHaveLength(200)
    })
  })

  describe('ApiResponseError', () => {
    it('should be retryable for 5xx errors', () => {
      const error500 = new ApiResponseError(500, 'Server Error')
      const error502 = new ApiResponseError(502, 'Bad Gateway')
      const error400 = new ApiResponseError(400, 'Bad Request')
      
      expect(error500.isRetryable).toBe(true)
      expect(error502.isRetryable).toBe(true)
      expect(error400.isRetryable).toBe(false)
    })
  })

  describe('ConfigurationError', () => {
    it('should include field and details', () => {
      const error = new ConfigurationError(
        'Config invalid',
        'email',
        ['email is required', 'email format invalid'],
      )
      
      expect(error.code).toBe('CONFIG_ERROR')
      expect(error.isRetryable).toBe(false)
      expect(error.field).toBe('email')
      expect(error.details).toEqual(['email is required', 'email format invalid'])
    })
  })

  describe('ValidationError', () => {
    it('should include field and value', () => {
      const error = new ValidationError('brightness', 'must be 0-100', 150)
      
      expect(error.code).toBe('VALIDATION_ERROR')
      expect(error.isRetryable).toBe(false)
      expect(error.field).toBe('brightness')
      expect(error.value).toBe(150)
      expect(error.message).toContain('brightness')
    })
  })
})

describe('createApiError factory', () => {
  it('should create AuthenticationError for 401', () => {
    const error = createApiError(401, 'Unauthorized')
    expect(error).toBeInstanceOf(AuthenticationError)
  })

  it('should create AuthenticationError for 403', () => {
    const error = createApiError(403, 'Forbidden')
    expect(error).toBeInstanceOf(AuthenticationError)
  })

  it('should create RateLimitError for 429', () => {
    const error = createApiError(429, 'Too Many Requests')
    expect(error).toBeInstanceOf(RateLimitError)
  })

  it('should create ApiResponseError for other status codes', () => {
    const error = createApiError(500, 'Server Error', 'response body')
    expect(error).toBeInstanceOf(ApiResponseError)
  })
})
