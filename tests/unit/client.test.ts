/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import {
  LevitonApiClient,
  MAX_RESPONSE_BYTES,
  readBoundedText,
} from '../../src/api/client'
import {
  AlreadyConfirmedError,
  AuthenticationError,
  RateLimitError,
  NetworkError,
  TimeoutError,
  ApiParseError,
  ApiResponseError,
  ValidationError,
} from '../../src/errors'

// Mock fetch globally
const mockFetch = jest.fn()
global.fetch = mockFetch

describe('LevitonApiClient', () => {
  let client: LevitonApiClient

  beforeEach(() => {
    jest.clearAllMocks()
    // Single attempt by default keeps the error-handling assertions below
    // deterministic; retry behavior is covered in its own describe block.
    client = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1 })
  })

  afterEach(() => {
    client.reset()
  })

  const mockJsonResponse = (data: unknown, status = 200, statusText = 'OK') => {
    mockFetch.mockResolvedValueOnce({
      ok: status >= 200 && status < 300,
      status,
      statusText,
      headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
      text: () => Promise.resolve(JSON.stringify(data)),
    })
  }

  const mockErrorResponse = (status: number, statusText: string, body = '') => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status,
      statusText,
      headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
      text: () => Promise.resolve(body),
    })
  }

  describe('login', () => {
    it('should login successfully', async () => {
      mockJsonResponse({ id: 'token123', userId: 'user1' })

      const result = await client.login('test@example.com', 'password123')

      expect(result.id).toBe('token123')
      expect(result.userId).toBe('user1')
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/Person/login'),
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('test@example.com'),
          redirect: 'error',
        }),
      )
    })

    it('should throw on invalid email', async () => {
      await expect(client.login('invalid', 'password')).rejects.toThrow(ValidationError)
    })

    it('should throw on empty password', async () => {
      await expect(client.login('test@example.com', '')).rejects.toThrow(ValidationError)
    })

    it('should throw AuthenticationError on 401', async () => {
      mockErrorResponse(401, 'Unauthorized')

      await expect(client.login('test@example.com', 'password')).rejects.toThrow(AuthenticationError)
    })

    it('should throw on invalid login response', async () => {
      mockJsonResponse({ invalid: 'response' })

      await expect(client.login('test@example.com', 'password')).rejects.toThrow(AuthenticationError)
    })
  })

  describe('getResidentialPermissions', () => {
    it('should fetch permissions', async () => {
      mockJsonResponse([{ residentialAccountId: 'acc1' }])

      const result = await client.getResidentialPermissions('person1', 'token123')

      expect(result).toHaveLength(1)
      expect(result[0]?.residentialAccountId).toBe('acc1')
    })

    it('should throw on invalid person ID', async () => {
      await expect(client.getResidentialPermissions('', 'token')).rejects.toThrow(ValidationError)
    })

    it('should throw on invalid token', async () => {
      await expect(client.getResidentialPermissions('person1', '')).rejects.toThrow(ValidationError)
    })
  })

  describe('getResidentialAccount', () => {
    it('should fetch account', async () => {
      mockJsonResponse({ id: 'acc1', primaryResidenceId: 'res1' })

      const result = await client.getResidentialAccount('acc1', 'token123')

      expect(result.id).toBe('acc1')
      expect(result.primaryResidenceId).toBe('res1')
    })
  })

  describe('getResidences', () => {
    it('should fetch residences', async () => {
      mockJsonResponse([{ id: 'res1' }, { id: 'res2' }])

      const result = await client.getResidences('acc1', 'token123')

      expect(result).toHaveLength(2)
    })
  })

  describe('getDevices', () => {
    it('should fetch devices', async () => {
      mockJsonResponse([
        { id: 'dev1', name: 'Light 1', serial: 'SER1', model: 'DW6HD' },
        { id: 'dev2', name: 'Light 2', serial: 'SER2', model: 'DW6HD' },
      ])

      const result = await client.getDevices('res1', 'token123')

      expect(result).toHaveLength(2)
      expect(result[0]?.name).toBe('Light 1')
    })
  })

  describe('getDeviceStatus', () => {
    it('keeps a successful response body out of debug logs', async () => {
      mockJsonResponse({ power: 'ON', brightness: 75, localIP: '192.0.2.10', lat: 0 })
      const debugLog = jest.fn()

      await client.getDeviceStatus('dev1', 'token123', debugLog)

      const lines = debugLog.mock.calls.map(call => String(call[0]))
      expect(lines.some(line => line.includes('Response: 200'))).toBe(true)
      expect(lines.some(line => line.includes('192.0.2.10') || line.includes('"power"'))).toBe(false)
    })

    // Debug logs end up in bug reports, and Leviton's error text can repeat the
    // request path or the value it refused, so only the error's code is shown.
    it('shows the error code of a failed response in debug logs, not its text', async () => {
      const text = 'Unknown "IotSwitch" id "990001".'
      mockErrorResponse(404, 'Not Found', JSON.stringify({ error: { statusCode: 404, name: 'Error', message: text, code: 'MODEL_NOT_FOUND' } }))
      const debugLog = jest.fn()

      await expect(client.getDeviceStatus('990001', 'token123', debugLog)).rejects.toThrow()

      const lines = debugLog.mock.calls.map(call => String(call[0]))
      expect(lines.some(line => line.includes('Response: 404 MODEL_NOT_FOUND'))).toBe(true)
      expect(lines.join('\n')).not.toContain('990001')
    })

    it.each([
      ['an HTML page', '<html><title>990001</title></html>'],
      ['a code that is not one word', '{"error":{"code":"no access to 990001","name":"990001"}}'],
      ['JSON that is not an object', '["990001"]'],
      ['nothing', ''],
    ])('shows only the status and size of a failed response that is %s', async (_name, body) => {
      mockErrorResponse(502, 'Bad Gateway', body)
      const debugLog = jest.fn()

      await expect(client.getDeviceStatus('dev1', 'token123', debugLog)).rejects.toThrow()

      const lines = debugLog.mock.calls.map(call => String(call[0]))
      expect(lines).toContain(`[API] Response: 502 (${body.length} bytes)`)
      expect(lines.join('\n')).not.toContain('990001')
    })

    it('leaves the account, person, residence and device ids out of the logged address', async () => {
      const debugLog = jest.fn()
      mockJsonResponse([])
      await client.getResidentialPermissions('770001', 'token123', debugLog)
      mockJsonResponse({ id: '880001' })
      await client.getResidentialAccount('880001', 'token123', debugLog)
      mockJsonResponse([])
      await client.getResidences('880001', 'token123', debugLog)
      mockJsonResponse([])
      await client.getDevices('990001', 'token123', debugLog)
      mockJsonResponse({ power: 'ON' })
      await client.getDeviceStatus('660001', 'token123', debugLog)
      await client.getDeviceStatus('660001', 'token123', debugLog) // from the cache

      const lines = debugLog.mock.calls.map(call => String(call[0]))
      expect(lines.join('\n')).not.toMatch(/770001|880001|990001|660001/)
      expect(lines).toEqual(expect.arrayContaining([
        '[API] GET /Person/***/residentialPermissions',
        '[API] GET /ResidentialAccounts/***',
        '[API] GET /ResidentialAccounts/***/residences',
        '[API] GET /Residences/***/iotSwitches',
        '[API] GET /IotSwitches/***',
        '[API] Cache hit: /IotSwitches/***',
      ]))
    })

    it('does not repeat a body it cannot parse in the error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
        text: () => Promise.resolve('test-token-0001 is not JSON'),
      })

      const failure = client.getDeviceStatus('dev1', 'token123')

      await expect(failure).rejects.toThrow('Failed to parse JSON (27 bytes)')
      await expect(failure).rejects.toThrow(ApiParseError)
    })

    it('should fetch device status', async () => {
      mockJsonResponse({ power: 'ON', brightness: 75 })

      const result = await client.getDeviceStatus('dev1', 'token123')

      expect(result.power).toBe('ON')
      expect(result.brightness).toBe(75)
    })

    it('should cache responses', async () => {
      mockJsonResponse({ power: 'ON', brightness: 75 })

      await client.getDeviceStatus('dev1', 'token123')
      await client.getDeviceStatus('dev1', 'token123')

      // Should only make one request due to caching
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('does not cache a read that was in flight when the device cache was invalidated', async () => {
      let finishFirst: () => void = () => {}
      mockFetch.mockImplementationOnce(() => new Promise(resolve => {
        finishFirst = () => resolve({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
          text: () => Promise.resolve(JSON.stringify({ power: 'ON' })),
        })
      }))
      mockJsonResponse({ power: 'OFF' })

      const stale = client.getDeviceStatus('dev1', 'token123')
      client.invalidateDeviceCache('dev1')
      finishFirst()

      expect((await stale).power).toBe('ON')
      expect((await client.getDeviceStatus('dev1', 'token123')).power).toBe('OFF')
      expect(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('starts a fresh read after invalidation instead of joining the in-flight one', async () => {
      let finishFirst: () => void = () => {}
      mockFetch.mockImplementationOnce(() => new Promise(resolve => {
        finishFirst = () => resolve({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
          text: () => Promise.resolve(JSON.stringify({ power: 'ON' })),
        })
      }))
      mockJsonResponse({ power: 'OFF' })

      const stale = client.getDeviceStatus('dev1', 'token123')
      client.invalidateDeviceCache('dev1')
      const fresh = client.getDeviceStatus('dev1', 'token123')
      finishFirst()

      expect((await stale).power).toBe('ON')
      expect((await fresh).power).toBe('OFF')
    })
  })

  describe('setDeviceState', () => {
    it('should set power state', async () => {
      mockJsonResponse({ power: 'OFF', brightness: 0 })

      const result = await client.setDeviceState('dev1', 'token123', { power: 'OFF' })

      expect(result.power).toBe('OFF')
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/IotSwitches/dev1'),
        expect.objectContaining({
          method: 'PUT',
          body: expect.stringContaining('OFF'),
        }),
      )
    })

    it('should set brightness', async () => {
      mockJsonResponse({ power: 'ON', brightness: 50 })

      const result = await client.setDeviceState('dev1', 'token123', { brightness: 50 })

      expect(result.brightness).toBe(50)
    })

    it('should throw on invalid brightness', async () => {
      await expect(
        client.setDeviceState('dev1', 'token123', { brightness: 150 }),
      ).rejects.toThrow(ValidationError)
    })

    it('should throw on invalid power state', async () => {
      await expect(
        client.setDeviceState('dev1', 'token123', { power: 'INVALID' as 'ON' }),
      ).rejects.toThrow(ValidationError)
    })

    it('should throw if no state provided', async () => {
      await expect(
        client.setDeviceState('dev1', 'token123', {}),
      ).rejects.toThrow(ValidationError)
    })

    it('should invalidate cache after update', async () => {
      mockJsonResponse({ power: 'ON', brightness: 75 })
      mockJsonResponse({ power: 'OFF', brightness: 0 })
      mockJsonResponse({ power: 'OFF', brightness: 0 })

      await client.getDeviceStatus('dev1', 'token123')
      await client.setDeviceState('dev1', 'token123', { power: 'OFF' })
      await client.getDeviceStatus('dev1', 'token123')

      // Should make 3 requests (cache invalidated after set)
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })
  })

  describe('setPower', () => {
    it('should set power on', async () => {
      mockJsonResponse({ power: 'ON' })

      await client.setPower('dev1', 'token123', true)

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.stringContaining('ON'),
        }),
      )
    })

    it('should set power off', async () => {
      mockJsonResponse({ power: 'OFF' })

      await client.setPower('dev1', 'token123', false)

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.stringContaining('OFF'),
        }),
      )
    })
  })

  describe('setBrightness', () => {
    it('should set brightness', async () => {
      mockJsonResponse({ power: 'ON', brightness: 75 })

      await client.setBrightness('dev1', 'token123', 75)

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.stringContaining('75'),
        }),
      )
    })
  })

  describe('error handling', () => {
    it('should handle rate limit errors', async () => {
      mockErrorResponse(429, 'Too Many Requests')

      await expect(client.getDevices('res1', 'token123')).rejects.toThrow(RateLimitError)
    })

    it('should handle network errors', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))

      await expect(client.getDevices('res1', 'token123')).rejects.toThrow(NetworkError)
    })

    it('should handle timeout', async () => {
      mockFetch.mockImplementationOnce(() => new Promise((_, reject) => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        setTimeout(() => reject(error), 50)
      }))

      await expect(client.getDevices('res1', 'token123')).rejects.toThrow(TimeoutError)
    })

    it('should handle parse errors', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
        text: () => Promise.resolve('not json'),
      })

      await expect(client.getDevices('res1', 'token123')).rejects.toThrow(ApiParseError)
    })

    it('should handle empty response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
        text: () => Promise.resolve(''),
      })

      await expect(client.getDevices('res1', 'token123')).rejects.toThrow(ApiParseError)
    })

    it('keeps sending reads after five 5xx failures open the circuit breaker', async () => {
      for (let i = 0; i < 5; i++) {
        mockErrorResponse(500, 'Server Error')
        await expect(client.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
      }
      expect(client.getStatus().circuitBreaker.state).toBe('OPEN')

      // During a load balancer burst about half of requests still succeed.
      mockJsonResponse([])
      await expect(client.getDevices('res1', 'token123')).resolves.toEqual([])
      expect(mockFetch).toHaveBeenCalledTimes(6)
    })

    it('logs that requests continue when the breaker opens, and when Leviton works again', async () => {
      let now = 1_000_000
      const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)
      try {
        const logger = { warn: jest.fn(), info: jest.fn(), debug: jest.fn() }
        const loggedClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, logger })
        for (let i = 0; i < 5; i++) {
          mockErrorResponse(502, 'Bad Gateway')
          await expect(loggedClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
        }
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Leviton requests failing (Circuit Breaker'))

        now += 30_000
        for (let i = 0; i < 3; i++) {
          mockJsonResponse([])
          await loggedClient.getDevices('res1', 'token123')
        }
        expect(loggedClient.getStatus().circuitBreaker.state).toBe('CLOSED')
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Leviton requests successful (Circuit Breaker'))
      } finally {
        nowSpy.mockRestore()
      }
    })
  })

  describe('retry behavior', () => {
    it('retries a transient 5xx then succeeds', async () => {
      const retryClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3 })
      mockErrorResponse(503, 'Service Unavailable')
      mockJsonResponse([{ id: 'd1' }])

      const result = await retryClient.getDevices('res1', 'token123')

      expect(result).toHaveLength(1)
      expect(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('retries a network error then succeeds', async () => {
      const retryClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3 })
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      mockJsonResponse([])

      const result = await retryClient.getDevices('res1', 'token123')

      expect(result).toEqual([])
      expect(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('does not retry auth (401) errors', async () => {
      const retryClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3 })
      mockErrorResponse(401, 'Unauthorized')

      await expect(retryClient.getDevices('res1', 'token123')).rejects.toThrow(AuthenticationError)
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('does not retry rate-limit (429) errors', async () => {
      const retryClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3 })
      mockErrorResponse(429, 'Too Many Requests')

      await expect(retryClient.getDevices('res1', 'token123')).rejects.toThrow(RateLimitError)
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('gives up after maxRetryAttempts on persistent 5xx', async () => {
      const retryClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3 })
      for (let i = 0; i < 3; i++) {
        mockErrorResponse(500, 'Server Error')
      }

      await expect(retryClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })

    it('does not retry a write when canRetry returns false', async () => {
      const retryClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3 })
      mockErrorResponse(503, 'Service Unavailable')
      mockJsonResponse({ power: 'ON' })

      await expect(
        retryClient.setPower('dev1', 'token123', true, { canRetry: () => false }),
      ).rejects.toThrow(ApiResponseError)
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('drops a scheduled retry when canRetry turns false during the backoff', async () => {
      jest.useFakeTimers()
      try {
        const retryClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3 })
        mockErrorResponse(503, 'Service Unavailable')
        mockJsonResponse({ power: 'ON' })

        let allowRetry = true
        const pending = retryClient.setPower('dev1', 'token123', true, {
          canRetry: () => allowRetry,
        })
        const settled = expect(pending).rejects.toThrow(ApiResponseError)

        // First attempt fails and schedules a retry; revoke before the 500ms backoff ends.
        await Promise.resolve()
        allowRetry = false
        await jest.advanceTimersByTimeAsync(5000)
        await settled

        expect(mockFetch).toHaveBeenCalledTimes(1)
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe('device writes during a load balancer burst', () => {
    /** A fetch that hangs until its signal aborts, like a Leviton call that never answers. */
    const mockHangingFetch = (): void => {
      mockFetch.mockImplementationOnce((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        }),
      )
    }

    it('gives up on an attempt that gets no answer after its own timeout, and retries', async () => {
      jest.useFakeTimers()
      try {
        // No jitter: the retry delay is exactly the 250 ms base.
        jest.spyOn(Math, 'random').mockReturnValue(0.5)
        const retryClient = new LevitonApiClient({ timeout: 10000, maxRetryAttempts: 3 })
        mockHangingFetch()
        mockJsonResponse({ power: 'ON' })

        const pending = retryClient.setPower('dev1', 'token123', true, { attemptTimeoutMs: 2500 })
        await jest.advanceTimersByTimeAsync(2499)
        expect(mockFetch).toHaveBeenCalledTimes(1)

        // The first attempt times out at 2.5 s, and the retry follows 250 ms later.
        await jest.advanceTimersByTimeAsync(250)
        expect(mockFetch).toHaveBeenCalledTimes(1)
        await jest.advanceTimersByTimeAsync(1)
        await expect(pending).resolves.toEqual({ power: 'ON' })
        expect(mockFetch).toHaveBeenCalledTimes(2)
      } finally {
        jest.restoreAllMocks()
        jest.useRealTimers()
      }
    })

    it('keeps retrying quick 502s on a write, up to 5 attempts', async () => {
      jest.useFakeTimers()
      try {
        const retryClient = new LevitonApiClient({ timeout: 10000, maxRetryAttempts: 3 })
        for (let i = 0; i < 4; i++) {
          mockErrorResponse(502, 'Bad Gateway')
        }
        mockJsonResponse({ power: 'ON' })

        const onAttempt = jest.fn()
        const pending = retryClient.setPower('dev1', 'token123', true, { attemptTimeoutMs: 2500, maxAttempts: 5, onAttempt })
        const settled = expect(pending).resolves.toEqual({ power: 'ON' })
        await jest.advanceTimersByTimeAsync(5000)
        await settled

        expect(mockFetch).toHaveBeenCalledTimes(5)
        expect(onAttempt).toHaveBeenCalledTimes(5)
      } finally {
        jest.useRealTimers()
      }
    })

    it('sends a write while failing reads hold the circuit breaker open', async () => {
      const breakerClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1 })
      // Five 5xx failures (failureThreshold) open the breaker.
      for (let i = 0; i < 5; i++) {
        mockErrorResponse(502, 'Bad Gateway')
        await expect(breakerClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
      }
      expect(breakerClient.getStatus().circuitBreaker.state).toBe('OPEN')
      mockJsonResponse({ power: 'ON' })

      await expect(breakerClient.setPower('dev1', 'token123', true)).resolves.toEqual({ power: 'ON' })
      expect(mockFetch).toHaveBeenCalledTimes(6)
    })

    it('sends a status read that asks to bypass an open circuit breaker', async () => {
      const breakerClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1 })
      for (let i = 0; i < 5; i++) {
        mockErrorResponse(502, 'Bad Gateway')
        await expect(breakerClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
      }
      mockJsonResponse({ power: 'ON' })

      await expect(breakerClient.getDeviceStatus('dev1', 'token123', undefined, { bypassCircuitBreaker: true }))
        .resolves.toEqual({ power: 'ON' })
      expect(mockFetch).toHaveBeenCalledTimes(6)
    })

    it('does not let failed writes open the circuit breaker', async () => {
      const breakerClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1 })
      for (let i = 0; i < 5; i++) {
        mockErrorResponse(502, 'Bad Gateway')
        await expect(breakerClient.setPower('dev1', 'token123', true)).rejects.toThrow(ApiResponseError)
      }
      mockJsonResponse([])

      await expect(breakerClient.getDevices('res1', 'token123')).resolves.toEqual([])
    })
  })

  describe('caller abort signal on writes', () => {
    /** A fetch that hangs until its signal aborts, like a stalled Leviton call. */
    const mockHangingFetch = (): void => {
      mockFetch.mockImplementationOnce((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        }),
      )
    }

    it('rejects with the abort reason and does not retry', async () => {
      const retryClient = new LevitonApiClient({ timeout: 60000, maxRetryAttempts: 3 })
      const controller = new AbortController()
      const reason = new TimeoutError(8000)
      mockHangingFetch()

      const pending = retryClient.setPower('dev1', 'token123', true, { signal: controller.signal })
      controller.abort(reason)

      await expect(pending).rejects.toBe(reason)
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('does not send the request when the signal has already fired', async () => {
      const controller = new AbortController()
      controller.abort(new TimeoutError(8000))

      await expect(
        client.setBrightness('dev1', 'token123', 50, { signal: controller.signal }),
      ).rejects.toThrow(TimeoutError)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('drops the cached device status when a write fails', async () => {
      mockJsonResponse({ power: 'OFF', brightness: 10 })
      await client.getDeviceStatus('dev1', 'token123')

      mockErrorResponse(500, 'Server Error')
      await expect(client.setPower('dev1', 'token123', true)).rejects.toThrow(ApiResponseError)

      mockJsonResponse({ power: 'ON', brightness: 10 })
      const status = await client.getDeviceStatus('dev1', 'token123')
      expect(status.power).toBe('ON')
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })
  })

  describe('metrics hook', () => {
    it('fires with ok=true and a duration on a successful request', async () => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })
      mockJsonResponse([{ id: 'd1' }])

      await metricsClient.getDevices('res1', 'token123')

      expect(metrics).toHaveBeenCalledTimes(1)
      const sample = metrics.mock.calls[0][0]
      expect(sample.ok).toBe(true)
      expect(typeof sample.durationMs).toBe('number')
      expect(sample.durationMs).toBeGreaterThanOrEqual(0)
    })

    it('fires with ok=false on an error response', async () => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })
      mockErrorResponse(500, 'Server Error')

      await expect(metricsClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)

      expect(metrics).toHaveBeenCalledTimes(1)
      expect(metrics.mock.calls[0][0].ok).toBe(false)
    })

    it('fires with ok=false on a timeout', async () => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })
      mockFetch.mockImplementationOnce(() => new Promise((_, reject) => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        setTimeout(() => reject(error), 20)
      }))

      await expect(metricsClient.getDevices('res1', 'token123')).rejects.toThrow(TimeoutError)

      expect(metrics).toHaveBeenCalledTimes(1)
      expect(metrics.mock.calls[0][0].ok).toBe(false)
    })

    it.each([
      ['as a success when it is stopped because its outcome is already confirmed', () => new AlreadyConfirmedError(), true],
      ['as an error when it is stopped for any other reason', () => new Error('Write superseded by a newer HomeKit command'), false],
    ])('counts a write %s', async (_name, reason, ok) => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })
      // The request gets no answer until it is stopped.
      mockFetch.mockImplementationOnce((_url: string, init: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      }))
      const controller = new AbortController()

      const pending = metricsClient.setPower('dev1', 'token123', true, { signal: controller.signal })
      const settled = expect(pending).rejects.toBeInstanceOf(Error)
      for (let i = 0; i < 50 && mockFetch.mock.calls.length === 0; i++) {
        await new Promise(resolve => setImmediate(resolve))
      }
      expect(mockFetch).toHaveBeenCalledTimes(1)
      controller.abort(reason())
      await settled

      expect(metrics).toHaveBeenCalledTimes(1)
      expect(metrics.mock.calls[0][0]).toMatchObject({ ok, networked: true })
    })

    it('fires once per logical request even when retries occur', async () => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 3, metrics })
      mockErrorResponse(503, 'Service Unavailable')
      mockJsonResponse([{ id: 'd1' }])

      await metricsClient.getDevices('res1', 'token123')

      // Two network attempts, but one logical request → one metrics sample.
      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(metrics).toHaveBeenCalledTimes(1)
      expect(metrics.mock.calls[0][0].ok).toBe(true)
    })

    it('does not fire on a cache hit', async () => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })
      mockJsonResponse({ power: 'ON', brightness: 75 })

      await metricsClient.getDeviceStatus('dev1', 'token123')
      await metricsClient.getDeviceStatus('dev1', 'token123')

      // Second call is served from cache (no network request) → only one sample.
      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(metrics).toHaveBeenCalledTimes(1)
    })

    it('reports networked=true when a fetch is attempted', async () => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })
      mockJsonResponse([{ id: 'd1' }])

      await metricsClient.getDevices('res1', 'token123')

      expect(metrics.mock.calls[0][0].networked).toBe(true)
    })

    it('reports networked=true for a read sent while the circuit breaker is open', async () => {
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })

      // Five 5xx failures (failureThreshold) open the breaker.
      for (let i = 0; i < 5; i++) {
        mockErrorResponse(500, 'Server Error')
        await expect(metricsClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
      }

      metrics.mockClear()
      mockJsonResponse([])
      await expect(metricsClient.getDevices('res1', 'token123')).resolves.toEqual([])

      expect(mockFetch).toHaveBeenCalledTimes(6)
      expect(metrics).toHaveBeenCalledTimes(1)
      expect(metrics.mock.calls[0][0]).toMatchObject({ ok: true, networked: true })
    })

    it('reports networked=false for a pre-flight rate-limit rejection', async () => {
      const { RateLimiter } = require('../../src/api/rate-limiter')
      const metrics = jest.fn()
      const metricsClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, metrics })
      const acquireSpy = jest.spyOn(RateLimiter.prototype, 'tryAcquire').mockReturnValue(false)

      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ power: 'ON' })),
      })

      await expect(metricsClient.setPower('dev1', 'token123', true)).rejects.toThrow(ApiResponseError)

      expect(metrics).toHaveBeenCalledTimes(1)
      expect(metrics.mock.calls[0][0].networked).toBe(false)

      acquireSpy.mockRestore()
    })
  })

  describe('onCircuitOpen hook', () => {
    it('fires once when the breaker transitions into the open state', async () => {
      const onCircuitOpen = jest.fn()
      const breakerClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1, onCircuitOpen })

      for (let i = 0; i < 5; i++) {
        mockErrorResponse(500, 'Server Error')
        await expect(breakerClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
      }

      expect(onCircuitOpen).toHaveBeenCalledTimes(1)
    })
  })

  describe('circuit breaker recovery', () => {
    let now: number
    let nowSpy: jest.SpyInstance

    beforeEach(() => {
      now = 1_000_000
      nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)
    })

    afterEach(() => {
      nowSpy.mockRestore()
    })

    const tripBreaker = async (breakerClient: LevitonApiClient): Promise<void> => {
      for (let i = 0; i < 5; i++) {
        mockErrorResponse(500, 'Server Error')
        await expect(breakerClient.getDevices('res1', 'token123')).rejects.toThrow(ApiResponseError)
      }
      expect(breakerClient.getStatus().circuitBreaker.state).toBe('OPEN')
      now += 30_000
    }

    it('closes after Leviton answers half-open probes with client errors', async () => {
      const breakerClient = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1 })
      await tripBreaker(breakerClient)

      for (let i = 0; i < 3; i++) {
        mockErrorResponse(404, 'Not Found')
        await expect(breakerClient.getDevices('res1', 'token123')).rejects.toThrow('404')
      }

      mockJsonResponse([])
      await expect(breakerClient.getDevices('res1', 'token123')).resolves.toEqual([])
      expect(breakerClient.getStatus().circuitBreaker.state).toBe('CLOSED')
    })
  })

  describe('cache management', () => {
    it('should clear cache', () => {
      client.clearCache()
      // No error means success
    })

    it('should invalidate device cache', () => {
      client.invalidateDeviceCache('dev1')
      // No error means success
    })
  })

  describe('getStatus', () => {
    it('should return client status', () => {
      const status = client.getStatus()

      expect(status).toHaveProperty('circuitBreaker')
      expect(status).toHaveProperty('rateLimiter')
      expect(status).toHaveProperty('cache')
    })
  })

  describe('reset', () => {
    it('should reset all state', () => {
      client.reset()
      // No error means success
    })
  })
})

describe('Leviton HTTP redirects and body limits', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('does not follow redirects on device reads', async () => {
    const client = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1 })
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Map([['content-type', 'application/json']]) as unknown as Headers,
      text: () => Promise.resolve('[]'),
    })

    await client.getDevices('res1', 'token123')

    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ redirect: 'error' }),
    )
    client.reset()
  })

  it('maps a fetch redirect failure to NetworkError', async () => {
    const client = new LevitonApiClient({ timeout: 1000, maxRetryAttempts: 1 })
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'))

    await expect(client.login('test@example.com', 'password123')).rejects.toThrow(NetworkError)
    client.reset()
  })

  it('refuses a declared content-length over the cap without reading the body', async () => {
    const text = jest.fn(() => Promise.resolve('x'.repeat(100)))
    await expect(readBoundedText({
      headers: { get: (name: string) => (name === 'content-length' ? String(MAX_RESPONSE_BYTES + 1) : null) },
      text,
    } as unknown as Response)).rejects.toThrow(ApiParseError)
    expect(text).not.toHaveBeenCalled()
  })

  it('refuses a streamed body once it exceeds the cap', async () => {
    const releaseLock = jest.fn()
    let reads = 0
    const response = {
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: () => {
            reads += 1
            if (reads === 1) {
              return Promise.resolve({ done: false, value: new Uint8Array(MAX_RESPONSE_BYTES + 1) })
            }
            return Promise.resolve({ done: true, value: undefined })
          },
          releaseLock,
        }),
      },
      text: jest.fn(),
    } as unknown as Response

    await expect(readBoundedText(response)).rejects.toThrow(/byte limit/)
    expect(releaseLock).toHaveBeenCalled()
    expect(response.text).not.toHaveBeenCalled()
  })

  it('refuses a streamed chunk that is not bytes', async () => {
    const releaseLock = jest.fn()
    const response = {
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: () => Promise.resolve({ done: false, value: 'not bytes' }),
          releaseLock,
        }),
      },
      text: jest.fn(),
    } as unknown as Response

    await expect(readBoundedText(response)).rejects.toThrow(ApiParseError)
    expect(releaseLock).toHaveBeenCalled()
  })

  it('reads a streamed body in several chunks', async () => {
    // Small Buffers share Node's pool, so each chunk starts partway into a
    // larger ArrayBuffer; reading the whole ArrayBuffer would add pool bytes.
    const chunks = [Buffer.from('{"power":'), Buffer.from('"ON"}')]
    expect(chunks.some(chunk => chunk.byteOffset > 0)).toBe(true)
    const response = {
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: () => {
            const value = chunks.shift()
            return Promise.resolve(value ? { done: false, value } : { done: true, value: undefined })
          },
          releaseLock: jest.fn(),
        }),
      },
      text: jest.fn(),
    } as unknown as Response

    await expect(readBoundedText(response)).resolves.toBe('{"power":"ON"}')
  })

  it('accepts a body at the cap', async () => {
    const text = 'a'.repeat(32)
    await expect(readBoundedText({
      headers: { get: () => null },
      text: () => Promise.resolve(text),
    } as unknown as Response)).resolves.toBe(text)
  })

  it('refuses a text() fallback body over the cap', async () => {
    await expect(readBoundedText({
      headers: { get: () => null },
      text: () => Promise.resolve('x'.repeat(MAX_RESPONSE_BYTES + 1)),
    } as unknown as Response)).rejects.toThrow(/byte limit/)
  })
})
