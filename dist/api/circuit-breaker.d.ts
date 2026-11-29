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
export declare enum CircuitState {
    /** Normal operation - requests flow through */
    CLOSED = "CLOSED",
    /** Several requests failed recently; requests still go out */
    OPEN = "OPEN",
    /** Testing if service recovered */
    HALF_OPEN = "HALF_OPEN"
}
/**
 * Circuit breaker configuration
 */
export interface CircuitBreakerConfig {
    /** Number of failures before opening circuit */
    failureThreshold: number;
    /** Time in ms before trying half-open */
    resetTimeout: number;
    /** Max requests allowed in half-open state */
    halfOpenMax: number;
    /** Window for counting failures (ms) */
    failureWindow?: number;
    /**
     * Invoked whenever the circuit transitions between states. Used for
     * observability so operators can see when the breaker opens or recovers.
     */
    onStateChange?: (from: CircuitState, to: CircuitState) => void;
}
/**
 * Default circuit breaker configuration
 */
export declare const DEFAULT_CIRCUIT_BREAKER_CONFIG: CircuitBreakerConfig;
/**
 * Circuit breaker status
 */
export interface CircuitBreakerStatus {
    state: CircuitState;
    failures: number;
    successes: number;
    lastFailureTime: number | null;
    isOpen: boolean;
    remainingResetTime: number | null;
}
/**
 * Tracks whether Leviton requests are failing, for the logs and diagnostics.
 * The client never refuses a request because of it: during a load balancer
 * burst about half of requests still succeed.
 */
export declare class CircuitBreaker {
    private readonly failureThreshold;
    private readonly resetTimeout;
    private readonly halfOpenMax;
    private readonly failureWindow;
    private readonly onStateChange?;
    private _state;
    private failures;
    private successes;
    private lastFailureTime;
    private failureTimestamps;
    constructor(config?: Partial<CircuitBreakerConfig>);
    /**
     * Current circuit state
     */
    get state(): CircuitState;
    /**
     * Transition to a new state, notifying observers only on an actual change.
     */
    private transitionTo;
    /**
     * Check if circuit is open
     */
    get isOpen(): boolean;
    /**
     * Clean up old failure timestamps
     */
    private cleanupFailures;
    /**
     * Check if circuit allows requests
     */
    canRequest(): boolean;
    /**
     * Notes that a request is starting. Nothing is refused: this only moves an
     * open circuit to half-open once its reset time has passed, so the state
     * keeps describing Leviton's health for the logs and diagnostics.
     */
    noteRequest(): void;
    /**
     * Record a successful request
     */
    recordSuccess(): void;
    /**
     * Record a failed request
     */
    recordFailure(): void;
    /**
     * Reset the circuit breaker to closed state
     */
    reset(): void;
    /**
     * Get current circuit breaker status
     */
    getStatus(): CircuitBreakerStatus;
}
//# sourceMappingURL=circuit-breaker.d.ts.map