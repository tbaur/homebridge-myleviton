/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Circuit breaker pattern for API resilience
 */

/**
 * Circuit breaker states
 */
export enum CircuitState {
  /** Normal operation - requests flow through */
  CLOSED = 'CLOSED',
  /** Several requests failed recently; requests still go out */
  OPEN = 'OPEN',
  /** Testing if service recovered */
  HALF_OPEN = 'HALF_OPEN',
}

/**
 * Circuit breaker configuration
 */
export interface CircuitBreakerConfig {
  /** Number of failures before opening circuit */
  failureThreshold: number
  /** Time in ms before trying half-open */
  resetTimeout: number
  /** Max requests allowed in half-open state */
  halfOpenMax: number
  /** Window for counting failures (ms) */
  failureWindow?: number
  /**
   * Invoked whenever the circuit transitions between states. Used for
   * observability so operators can see when the breaker opens or recovers.
   */
  onStateChange?: (from: CircuitState, to: CircuitState) => void
}

/**
 * Default circuit breaker configuration
 */
export const DEFAULT_CIRCUIT_BREAKER_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  resetTimeout: 30000,
  halfOpenMax: 3,
  failureWindow: 60000,
}

/**
 * Circuit breaker status
 */
export interface CircuitBreakerStatus {
  state: CircuitState
  failures: number
  successes: number
  lastFailureTime: number | null
  isOpen: boolean
  remainingResetTime: number | null
}

/**
 * Tracks whether Leviton requests are failing, for the logs and diagnostics.
 * The client never refuses a request because of it: during a load balancer
 * burst about half of requests still succeed.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number
  private readonly resetTimeout: number
  private readonly halfOpenMax: number
  private readonly failureWindow: number
  private readonly onStateChange?: (from: CircuitState, to: CircuitState) => void

  private _state: CircuitState = CircuitState.CLOSED
  private failures = 0
  private successes = 0
  private lastFailureTime: number | null = null
  private failureTimestamps: number[] = []

  constructor(config: Partial<CircuitBreakerConfig> = {}) {
    const merged = { ...DEFAULT_CIRCUIT_BREAKER_CONFIG, ...config }
    this.failureThreshold = merged.failureThreshold
    this.resetTimeout = merged.resetTimeout
    this.halfOpenMax = merged.halfOpenMax
    this.failureWindow = merged.failureWindow ?? 60000
    this.onStateChange = merged.onStateChange
  }

  /**
   * Current circuit state
   */
  get state(): CircuitState {
    return this._state
  }

  /**
   * Transition to a new state, notifying observers only on an actual change.
   */
  private transitionTo(next: CircuitState): void {
    if (this._state === next) {
      return
    }
    const previous = this._state
    this._state = next
    this.onStateChange?.(previous, next)
  }

  /**
   * Check if circuit is open
   */
  get isOpen(): boolean {
    return this._state === CircuitState.OPEN
  }

  /**
   * Clean up old failure timestamps
   */
  private cleanupFailures(): void {
    const cutoff = Date.now() - this.failureWindow
    this.failureTimestamps = this.failureTimestamps.filter(ts => ts > cutoff)
    this.failures = this.failureTimestamps.length
  }

  /**
   * Check if circuit allows requests
   */
  canRequest(): boolean {
    if (this._state === CircuitState.CLOSED) {
      return true
    }

    if (this._state === CircuitState.OPEN) {
      // Check if enough time has passed to try again
      if (this.lastFailureTime && (Date.now() - this.lastFailureTime) >= this.resetTimeout) {
        this.successes = 0
        this.transitionTo(CircuitState.HALF_OPEN)
        return true
      }
      return false
    }

    return true
  }

  /**
   * Notes that a request is starting. Nothing is refused: this only moves an
   * open circuit to half-open once its reset time has passed, so the state
   * keeps describing Leviton's health for the logs and diagnostics.
   */
  noteRequest(): void {
    this.canRequest()
  }

  /**
   * Record a successful request
   */
  recordSuccess(): void {
    if (this._state === CircuitState.HALF_OPEN) {
      this.successes++
      // After enough successes in half-open, close the circuit
      if (this.successes >= this.halfOpenMax) {
        this.reset()
      }
    } else if (this._state === CircuitState.CLOSED) {
      // Gradually reduce failure count on success
      this.cleanupFailures()
    }
  }

  /**
   * Record a failed request
   */
  recordFailure(): void {
    const now = Date.now()
    this.lastFailureTime = now
    this.failureTimestamps.push(now)

    if (this._state === CircuitState.HALF_OPEN) {
      // Any failure in half-open state opens the circuit again
      this.successes = 0
      this.transitionTo(CircuitState.OPEN)
    } else if (this._state === CircuitState.CLOSED) {
      this.cleanupFailures()
      if (this.failures >= this.failureThreshold) {
        this.transitionTo(CircuitState.OPEN)
      }
    } else {
      // Requests keep going while open; keep only the window's failures.
      this.cleanupFailures()
    }
  }

  /**
   * Reset the circuit breaker to closed state
   */
  reset(): void {
    this.failures = 0
    this.successes = 0
    this.lastFailureTime = null
    this.failureTimestamps = []
    this.transitionTo(CircuitState.CLOSED)
  }

  /**
   * Get current circuit breaker status
   */
  getStatus(): CircuitBreakerStatus {
    const now = Date.now()
    let remainingResetTime: number | null = null

    if (this._state === CircuitState.OPEN && this.lastFailureTime) {
      remainingResetTime = Math.max(0, this.resetTimeout - (now - this.lastFailureTime))
    }

    return {
      state: this._state,
      failures: this.failures,
      successes: this.successes,
      lastFailureTime: this.lastFailureTime,
      isOpen: this.isOpen,
      remainingResetTime,
    }
  }

}
