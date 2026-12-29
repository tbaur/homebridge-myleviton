/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Leviton API HTTP client
 */

import {
  AlreadyConfirmedError,
  AuthenticationError,
  NetworkError,
  TimeoutError,
  ApiParseError,
  ApiResponseError,
  createApiError,
  LevitonError,
  ValidationError,
} from '../errors'
import { RateLimiter } from './rate-limiter'
import { CircuitBreaker, CircuitState } from './circuit-breaker'
import { ResponseCache } from './cache'
import { RequestDeduplicator } from './request-queue'
import { validateEmail, validatePassword, validateDeviceId, validateToken, validateBrightness, validatePowerState } from '../utils/validators'
import { maskToken, describeErrorBody, describeUrl } from '../utils/sanitizers'
import { withRetry } from '../utils/retry'
import type { 
  DeviceInfo, 
  DeviceStatus, 
  LoginResponse, 
  ResidentialPermission, 
  ResidentialAccount, 
  Residence,
  PowerState,
  ApiRequestOptions,
  DeviceWriteOptions,
} from '../types'

/**
 * Minimal logger surface used by the client for resilience observability.
 * Optional methods so a partial logger (or none) can be supplied.
 */
export interface ClientLogger {
  debug?: (message: string) => void
  info?: (message: string) => void
  warn?: (message: string) => void
}

/**
 * A single request measurement reported to the optional `metrics` hook.
 */
export interface RequestMetric {
  /** Wall-clock duration of the logical request in milliseconds. */
  durationMs: number
  /** Whether the request ultimately succeeded. */
  ok: boolean
  /**
   * Whether a network fetch was actually attempted. False for a pre-flight
   * rejection (rate limit exceeded), which returns in ~0ms and would otherwise
   * skew latency percentiles.
   */
  networked: boolean
}

/**
 * API configuration
 */
export interface ApiClientConfig {
  /** Base URL for Leviton API */
  baseUrl: string
  /** Request timeout in ms */
  timeout: number
  /** Whether to use response caching */
  useCache: boolean
  /** Cache TTL in ms */
  cacheTtl: number
  /** Maximum attempts for transient (network/5xx) failures before giving up */
  maxRetryAttempts: number
  /** Optional logger for resilience events (circuit breaker, rate limiting) */
  logger?: ClientLogger
  /**
   * Optional metrics hook fired around EVERY logical request, including
   * timeouts, network errors and rate-limit rejections. Cache hits are not
   * reported (no request is made).
   */
  metrics?: (sample: RequestMetric) => void
  /**
   * Optional hook fired whenever the circuit breaker transitions into the open
   * state, so observers can count trips at the moment they happen.
   */
  onCircuitOpen?: () => void
}

/**
 * Default API configuration
 */
export const DEFAULT_API_CONFIG: ApiClientConfig = {
  baseUrl: 'https://my.leviton.com/api',
  timeout: 10000,
  useCache: true,
  cacheTtl: 2000,
  maxRetryAttempts: 3,
}

/**
 * First delay before a device write is retried (then doubled). Short, because
 * the whole write must finish within HomeKit's limit and an immediate retry
 * during a load balancer burst succeeds about as often as a delayed one.
 */
const WRITE_RETRY_BASE_DELAY_MS = 250

/**
 * Default headers for API requests
 */
const DEFAULT_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
}

/**
 * Largest Leviton JSON body the client will buffer.
 *
 * Enforced while reading, not after `response.text()`. Login, account, and
 * device-list payloads are small; a chunked response has no content-length,
 * so awaiting the whole body first would already have committed the memory
 * in the Homebridge process.
 */
export const MAX_RESPONSE_BYTES = 1024 * 1024

function responseTooLarge(): ApiParseError {
  return new ApiParseError(
    `Leviton returned more than the ${MAX_RESPONSE_BYTES} byte limit`,
  )
}

/**
 * Read a response body, refusing to buffer more than {@link MAX_RESPONSE_BYTES}.
 *
 * Test doubles that only implement `text()` fall back to that path and are
 * checked after the fact. Live `fetch` responses are metered from the stream.
 */
export async function readBoundedText(response: Response): Promise<string> {
  const declared = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new ApiParseError(
      `Leviton announced ${declared} bytes, beyond the ${MAX_RESPONSE_BYTES} byte limit`,
    )
  }

  const body = response.body
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      throw responseTooLarge()
    }
    return text
  }

  const reader = body.getReader()
  const chunks: Buffer[] = []
  let total = 0

  try {
    for (;;) {
      const result = await reader.read()
      const chunk: unknown = result.value
      if (result.done || chunk === undefined) {
        break
      }
      // isView, not instanceof: fetch's chunks can come from another realm.
      if (!ArrayBuffer.isView(chunk)) {
        throw new ApiParseError('Leviton sent a response body that is not bytes')
      }
      total += chunk.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        throw responseTooLarge()
      }
      chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
    }
  } finally {
    reader.releaseLock?.()
  }

  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Convert object to URL query string
 */
function toQueryString(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
}

/**
 * Transient errors worth retrying: network/timeouts and 5xx responses.
 * Auth (401/403), not-found (404), and rate-limit (429) errors are excluded so
 * they surface immediately to the caller.
 */
function isTransientError(error: unknown): boolean {
  if (error instanceof NetworkError) {
    return true // includes TimeoutError
  }
  if (error instanceof ApiResponseError) {
    return error.httpStatus >= 500 && error.httpStatus < 600
  }
  return false
}

/**
 * Errors that should count against the circuit breaker: server-side and
 * connectivity problems. Client errors (4xx) reflect the request, not service
 * health, and must not trip the breaker.
 */
function isCircuitBreakerFailure(error: unknown): boolean {
  if (error instanceof NetworkError || error instanceof ApiParseError) {
    return true
  }
  if (error instanceof ApiResponseError) {
    return error.httpStatus >= 500 && error.httpStatus < 600
  }
  return false
}

/**
 * Throws the caller's abort reason (or a generic timeout) if `signal` has fired.
 */
function throwIfAborted(signal: AbortSignal | undefined, timeoutMs: number): void {
  if (signal?.aborted) {
    throw abortReason(signal, timeoutMs)
  }
}

function abortReason(signal: AbortSignal, timeoutMs: number): Error {
  return signal.reason instanceof Error ? signal.reason : new TimeoutError(timeoutMs)
}

/**
 * Leviton API client
 */
export class LevitonApiClient {
  private readonly config: ApiClientConfig
  private readonly rateLimiter: RateLimiter
  private readonly circuitBreaker: CircuitBreaker
  private readonly cache: ResponseCache
  private readonly deduplicator: RequestDeduplicator
  // Bumped when a cache key is invalidated. A read stores its result only if
  // the count is unchanged since it started, so it cannot restore stale data.
  private readonly cacheGenerations: Map<string, number> = new Map()

  constructor(config: Partial<ApiClientConfig> = {}) {
    this.config = { ...DEFAULT_API_CONFIG, ...config }
    // Each client owns its resilience state so independent platform instances
    // (e.g. multiple Leviton accounts) don't share a circuit breaker, rate
    // limiter, or cache and trip each other.
    this.rateLimiter = new RateLimiter()
    this.circuitBreaker = new CircuitBreaker({
      onStateChange: (from, to) => this.logCircuitTransition(from, to),
    })
    this.cache = new ResponseCache({ ttlMs: this.config.cacheTtl })
    this.deduplicator = new RequestDeduplicator()
  }

  /**
   * Surface circuit-breaker transitions so operators can see when Leviton
   * requests start failing and when they work again. The breaker never
   * refuses a request: during a load balancer burst about half still succeed.
   */
  private logCircuitTransition(from: CircuitState, to: CircuitState): void {
    if (to === CircuitState.OPEN) {
      this.config.logger?.warn?.(
        `Leviton requests failing (Circuit Breaker ${from} -> ${to})`,
      )
      this.config.onCircuitOpen?.()
    } else if (to === CircuitState.CLOSED) {
      this.config.logger?.info?.(`Leviton requests successful (Circuit Breaker ${from} -> ${to})`)
    } else {
      this.config.logger?.debug?.(`Circuit Breaker ${from} -> ${to}`)
    }
  }

  /**
   * Make an API request with all protections
   */
  private async request<T>(
    url: string,
    options: RequestInit = {},
    requestOptions: ApiRequestOptions = {},
  ): Promise<T> {
    const {
      useCache = false,
      cacheKey = url,
      bypassCircuitBreaker: _bypassCircuitBreaker = false,
      debugLog = () => {},
    } = requestOptions

    const method = options.method || 'GET'
    const dedupeKey = `${method}:${url}`

    const address = describeUrl(url, this.config.baseUrl)
    debugLog(`[API] ${method} ${address}`)

    // Check cache first
    if (useCache && method === 'GET') {
      const cached = this.cache.get(cacheKey)
      if (cached !== null) {
        debugLog(`[API] Cache hit: ${address}`)
        return cached as T
      }
    }

    // Deduplicate concurrent requests for same resource
    if (useCache && method === 'GET') {
      return this.deduplicator.execute(dedupeKey, () =>
        this.executeRequest<T>(url, options, requestOptions),
      )
    }

    return this.executeRequest<T>(url, options, requestOptions)
  }

  /**
   * Execute the actual request, reporting a metrics sample around the full
   * logical request (including breaker/rate-limit rejections, timeouts, and
   * errors) when a `metrics` hook is configured.
   */
  private async executeRequest<T>(
    url: string,
    options: RequestInit,
    requestOptions: ApiRequestOptions,
  ): Promise<T> {
    if (!this.config.metrics) {
      return this.runRequest<T>(url, options, requestOptions)
    }

    const startTime = Date.now()
    let ok = false
    let networked = false
    try {
      const result = await this.runRequest<T>(url, options, requestOptions, () => {
        networked = true
      })
      ok = true
      return result
    } finally {
      // A request stopped because its outcome is already confirmed did not fail.
      const { signal } = requestOptions
      const confirmed = signal?.aborted === true && signal.reason instanceof AlreadyConfirmedError
      this.config.metrics({ durationMs: Date.now() - startTime, ok: ok || confirmed, networked })
    }
  }

  /**
   * Run a single logical request with circuit breaker, rate limiting, retry,
   * and caching protections. `markNetworked` is invoked once the request clears
   * the pre-flight gates and is about to hit the network.
   */
  private async runRequest<T>(
    url: string,
    options: RequestInit,
    requestOptions: ApiRequestOptions,
    markNetworked: () => void = () => {},
  ): Promise<T> {
    const {
      useCache = false,
      cacheKey = url,
      bypassCircuitBreaker = false,
      debugLog = () => {},
      signal,
      canRetry = () => true,
      attemptTimeoutMs = this.config.timeout,
      retryBaseDelayMs = 500,
      maxAttempts = this.config.maxRetryAttempts,
      onAttempt,
    } = requestOptions

    const method = options.method || 'GET'
    const cacheGeneration = this.cacheGenerations.get(cacheKey) ?? 0

    throwIfAborted(signal, attemptTimeoutMs)

    // The circuit breaker only tracks Leviton's health; it never refuses a
    // request. With one device list per poll the load is small, and during a
    // load balancer burst about half of requests still succeed.
    if (!bypassCircuitBreaker) {
      this.circuitBreaker.noteRequest()
    }

    // Rate limit write operations (counted once per logical request, not per retry)
    if (method !== 'GET') {
      if (!this.rateLimiter.tryAcquire()) {
        this.config.logger?.warn?.(`Rate limit exceeded for ${method} ${describeUrl(url, this.config.baseUrl)}`)
        throw new ApiResponseError(429, 'Rate limit exceeded')
      }
    }

    // Pre-flight gates cleared; a network fetch is about to be attempted.
    markNetworked()

    try {
      // Retry only transient failures (network, timeout, 5xx). Auth (401/403)
      // and rate-limit (429) errors are surfaced immediately so the platform's
      // token-refresh path and the caller can react without blocking here.
      let lastAttempt: { error: unknown } | undefined
      const data = await withRetry<T>(
        async () => {
          // Checked per attempt, after the backoff delay, so a retry never
          // starts after the caller gave up or no longer wants it.
          throwIfAborted(signal, attemptTimeoutMs)
          if (lastAttempt && !canRetry()) {
            throw lastAttempt.error
          }
          try {
            onAttempt?.()
            return await this.fetchAndParse<T>(url, options, debugLog, attemptTimeoutMs, signal)
          } catch (error) {
            lastAttempt = { error }
            throw error
          }
        },
        {
          maxAttempts: Math.max(1, maxAttempts),
          baseDelay: retryBaseDelayMs,
          maxDelay: 5000,
          backoffMultiplier: 2,
          shouldRetry: error => !signal?.aborted && isTransientError(error) && canRetry(),
          onRetry: (attempt, error) =>
            debugLog(`[API] Retry ${attempt} after transient error: ${error.message}`),
        },
      )

      if (!bypassCircuitBreaker) {
        this.circuitBreaker.recordSuccess()
      }

      // Cache response
      if (useCache && method === 'GET' && (this.cacheGenerations.get(cacheKey) ?? 0) === cacheGeneration) {
        this.cache.set(cacheKey, data)
      }

      return data
    } catch (error) {
      // A single failure is recorded per logical request after retries are
      // exhausted, so retries don't artificially accelerate the breaker.
      if (!bypassCircuitBreaker) {
        if (isCircuitBreakerFailure(error)) {
          this.circuitBreaker.recordFailure()
        } else if (error instanceof LevitonError && error.httpStatus !== undefined) {
          // Leviton answered, so the service is up even though it refused
          // this request. In half-open this counts toward closing the circuit.
          this.circuitBreaker.recordSuccess()
        }
      }
      throw error
    }
  }

  /**
   * Performs a single fetch + parse cycle, translating low-level failures into
   * typed errors. Intentionally free of circuit-breaker, rate-limit, and cache
   * side effects so it can be safely retried.
   */
  private async fetchAndParse<T>(
    url: string,
    options: RequestInit,
    debugLog: (msg: string) => void,
    timeoutMs: number,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
    const abortFromCaller = (): void => controller.abort()
    callerSignal?.addEventListener('abort', abortFromCaller, { once: true })

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          ...DEFAULT_HEADERS,
          ...options.headers,
        },
        // After the spread so a caller cannot turn following back on. Leviton
        // never redirects these calls; the default would chase hops and, on a
        // 307/308, replay a login POST (email and password) to the Location.
        redirect: 'error',
      })

      const responseText = await readBoundedText(response)
      // A successful body can hold the home's location and device addresses,
      // and Leviton's error text can repeat the account's ids. Debug logs end up
      // in bug reports, so neither is shown.
      debugLog(response.ok
        ? `[API] Response: ${response.status} (${Buffer.byteLength(responseText, 'utf8')} bytes)`
        : `[API] Response: ${response.status} ${describeErrorBody(responseText)}`)

      if (!response.ok) {
        throw createApiError(response.status, response.statusText, responseText)
      }

      const contentType = response.headers.get('content-type') || ''
      if (!contentType.includes('application/json') && !contentType.includes('text/json')) {
        throw new ApiParseError(`Expected JSON response, got ${contentType}`, responseText)
      }

      if (!responseText || responseText.trim().length === 0) {
        throw new ApiParseError('Empty response body')
      }

      try {
        return JSON.parse(responseText) as T
      } catch {
        // The parser's own message quotes the body, which can hold a token.
        throw new ApiParseError(`Failed to parse JSON (${Buffer.byteLength(responseText, 'utf8')} bytes)`, responseText)
      }
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        if (callerSignal?.aborted) {
          throw abortReason(callerSignal, timeoutMs)
        }
        throw new TimeoutError(timeoutMs)
      }

      if (error instanceof TypeError || (error as Error).message?.includes('fetch')) {
        throw new NetworkError((error as Error).message, { cause: error as Error })
      }

      throw error
    } finally {
      clearTimeout(timeoutId)
      callerSignal?.removeEventListener('abort', abortFromCaller)
    }
  }

  /**
   * Login and get authentication token
   */
  async login(email: string, password: string, debugLog?: (msg: string) => void): Promise<LoginResponse> {
    const validEmail = validateEmail(email)
    const validPassword = validatePassword(password)

    const query = toQueryString({ include: 'user' })
    const url = `${this.config.baseUrl}/Person/login?${query}`

    debugLog?.('[login] Authenticating user')

    const response = await this.request<LoginResponse>(
      url,
      {
        method: 'POST',
        body: JSON.stringify({ email: validEmail, password: validPassword }),
      },
      {
        bypassCircuitBreaker: true, // Login bypasses circuit breaker
        debugLog,
      },
    )

    if (!response.id || !response.userId) {
      throw new AuthenticationError('Invalid login response: missing token or userId')
    }

    debugLog?.(`[login] Success, token: ${maskToken(response.id)}`)
    return response
  }

  /**
   * Get residential permissions for a person
   */
  async getResidentialPermissions(
    personId: string,
    token: string,
    debugLog?: (msg: string) => void,
  ): Promise<ResidentialPermission[]> {
    const validPersonId = validateDeviceId(personId)
    const validToken = validateToken(token)

    const url = `${this.config.baseUrl}/Person/${validPersonId}/residentialPermissions`

    return this.request<ResidentialPermission[]>(
      url,
      {
        method: 'GET',
        headers: { Authorization: validToken },
      },
      { debugLog },
    )
  }

  /**
   * Get residential account details
   */
  async getResidentialAccount(
    accountId: string,
    token: string,
    debugLog?: (msg: string) => void,
  ): Promise<ResidentialAccount> {
    const validAccountId = validateDeviceId(accountId)
    const validToken = validateToken(token)

    const url = `${this.config.baseUrl}/ResidentialAccounts/${validAccountId}`

    return this.request<ResidentialAccount>(
      url,
      {
        method: 'GET',
        headers: { Authorization: validToken },
      },
      { debugLog },
    )
  }

  /**
   * Get residences using v2 API
   */
  async getResidences(
    residenceObjectId: string,
    token: string,
    debugLog?: (msg: string) => void,
  ): Promise<Residence[]> {
    const validId = validateDeviceId(residenceObjectId)
    const validToken = validateToken(token)

    const url = `${this.config.baseUrl}/ResidentialAccounts/${validId}/residences`

    return this.request<Residence[]>(
      url,
      {
        method: 'GET',
        headers: { Authorization: validToken },
      },
      { debugLog },
    )
  }

  /**
   * Get IoT switches for a residence
   */
  async getDevices(
    residenceId: string,
    token: string,
    debugLog?: (msg: string) => void,
  ): Promise<DeviceInfo[]> {
    const validResidenceId = validateDeviceId(residenceId)
    const validToken = validateToken(token)

    const url = `${this.config.baseUrl}/Residences/${validResidenceId}/iotSwitches`

    return this.request<DeviceInfo[]>(
      url,
      {
        method: 'GET',
        headers: { Authorization: validToken },
      },
      { debugLog },
    )
  }

  /**
   * Get status of a specific device
   */
  async getDeviceStatus(
    deviceId: string,
    token: string,
    debugLog?: (msg: string) => void,
    options: { bypassCircuitBreaker?: boolean } = {},
  ): Promise<DeviceStatus> {
    const validDeviceId = validateDeviceId(deviceId)
    const validToken = validateToken(token)

    const url = `${this.config.baseUrl}/IotSwitches/${validDeviceId}`
    const cacheKey = `device:${validDeviceId}`

    return this.request<DeviceStatus>(
      url,
      {
        method: 'GET',
        headers: { Authorization: validToken },
      },
      {
        useCache: true,
        cacheKey,
        debugLog,
        bypassCircuitBreaker: options.bypassCircuitBreaker,
      },
    )
  }

  /**
   * Update device state
   */
  async setDeviceState(
    deviceId: string,
    token: string,
    state: { power?: PowerState; brightness?: number },
    options: DeviceWriteOptions = {},
  ): Promise<DeviceStatus> {
    const validDeviceId = validateDeviceId(deviceId)
    const validToken = validateToken(token)

    // Validate state
    const body: Record<string, unknown> = {}

    if (state.power !== undefined) {
      body.power = validatePowerState(state.power)
    }

    if (state.brightness !== undefined) {
      body.brightness = validateBrightness(state.brightness)
    }

    if (Object.keys(body).length === 0) {
      throw new ValidationError('state', 'At least one of power or brightness must be provided')
    }

    const url = `${this.config.baseUrl}/IotSwitches/${validDeviceId}`
    const cacheKey = `device:${validDeviceId}`

    try {
      return await this.request<DeviceStatus>(
        url,
        {
          method: 'PUT',
          body: JSON.stringify(body),
          headers: { Authorization: validToken },
        },
        {
          debugLog: options.debugLog,
          signal: options.signal,
          canRetry: options.canRetry,
          attemptTimeoutMs: options.attemptTimeoutMs,
          retryBaseDelayMs: WRITE_RETRY_BASE_DELAY_MS,
          maxAttempts: options.maxAttempts,
          onAttempt: options.onAttempt,
          // A HomeKit tap is rare and the person is waiting for it. During a
          // load balancer burst about half of requests still succeed, so a
          // breaker opened by failing polls must not refuse taps outright, and
          // taps do not count toward opening it.
          bypassCircuitBreaker: true,
        },
      )
    } finally {
      // Also on failure: a timed-out or aborted PUT may still have been applied,
      // so a cached pre-write status must not be served to a follow-up read.
      this.invalidateCacheKey(cacheKey, url)
    }
  }

  /**
   * Set device power
   */
  async setPower(
    deviceId: string,
    token: string,
    power: boolean,
    options: DeviceWriteOptions = {},
  ): Promise<DeviceStatus> {
    return this.setDeviceState(deviceId, token, { power: power ? 'ON' : 'OFF' }, options)
  }

  /**
   * Set device brightness
   */
  async setBrightness(
    deviceId: string,
    token: string,
    brightness: number,
    options: DeviceWriteOptions = {},
  ): Promise<DeviceStatus> {
    return this.setDeviceState(deviceId, token, { brightness }, options)
  }

  /**
   * Clear response cache
   */
  clearCache(): void {
    this.cache.clear()
  }

  /**
   * Invalidate cache for a specific device
   */
  invalidateDeviceCache(deviceId: string): void {
    this.invalidateCacheKey(`device:${deviceId}`, `${this.config.baseUrl}/IotSwitches/${deviceId}`)
  }

  /**
   * Drops a cached status, stops sharing an in-flight read of it, and keeps a
   * read that started earlier from caching its now-stale answer.
   */
  private invalidateCacheKey(cacheKey: string, url: string): void {
    this.cache.delete(cacheKey)
    this.cacheGenerations.set(cacheKey, (this.cacheGenerations.get(cacheKey) ?? 0) + 1)
    this.deduplicator.forget(`GET:${url}`)
  }

  /**
   * Get client status
   */
  getStatus(): {
    circuitBreaker: ReturnType<CircuitBreaker['getStatus']>
    rateLimiter: ReturnType<RateLimiter['getStatus']>
    cache: ReturnType<ResponseCache['getStats']>
  } {
    return {
      circuitBreaker: this.circuitBreaker.getStatus(),
      rateLimiter: this.rateLimiter.getStatus(),
      cache: this.cache.getStats(),
    }
  }

  /**
   * Reset all client state (for testing)
   */
  reset(): void {
    this.cache.clear()
    this.circuitBreaker.reset()
    this.rateLimiter.reset()
    this.deduplicator.clear()
  }
}
