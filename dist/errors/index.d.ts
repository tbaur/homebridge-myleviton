/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Structured error hierarchy for better error handling
 */
/**
 * Base error class for all Leviton plugin errors
 */
export declare abstract class LevitonError extends Error {
    abstract code: string;
    abstract readonly isRetryable: boolean;
    readonly httpStatus?: number;
    readonly timestamp: Date;
    constructor(message: string, options?: {
        cause?: Error;
    });
    /**
     * Convert to JSON for logging
     */
    toJSON(): Record<string, unknown>;
}
/**
 * Authentication/authorization errors (401, 403)
 */
export declare class AuthenticationError extends LevitonError {
    code: string;
    /** Platform handles token refresh; HTTP client must not retry auth failures. */
    readonly isRetryable = false;
    readonly httpStatus = 401;
    constructor(message?: string, options?: {
        cause?: Error;
    });
}
/**
 * Rate limiting errors (429)
 */
export declare class RateLimitError extends LevitonError {
    readonly code = "RATE_LIMITED";
    readonly isRetryable = true;
    readonly httpStatus = 429;
    readonly retryAfter: number;
    constructor(message?: string, retryAfter?: number, options?: {
        cause?: Error;
    });
}
/**
 * Network/connectivity errors
 */
export declare class NetworkError extends LevitonError {
    code: string;
    readonly isRetryable = true;
    readonly originalError?: Error;
    constructor(message?: string, options?: {
        cause?: Error;
    });
}
/**
 * Request timeout errors
 */
export declare class TimeoutError extends NetworkError {
    readonly timeoutMs: number;
    constructor(timeoutMs: number, options?: {
        cause?: Error;
    });
}
/**
 * API response parsing errors
 */
export declare class ApiParseError extends LevitonError {
    readonly code = "PARSE_ERROR";
    readonly isRetryable = false;
    readonly responsePreview?: string;
    constructor(message: string, responsePreview?: string, options?: {
        cause?: Error;
    });
}
/**
 * Invalid API response errors
 */
export declare class ApiResponseError extends LevitonError {
    readonly code = "API_ERROR";
    readonly isRetryable: boolean;
    readonly httpStatus: number;
    readonly responseBody?: string;
    constructor(httpStatus: number, statusText: string, responseBody?: string, options?: {
        cause?: Error;
    });
}
/**
 * Configuration validation errors
 */
export declare class ConfigurationError extends LevitonError {
    readonly code = "CONFIG_ERROR";
    readonly isRetryable = false;
    readonly field?: string;
    readonly details?: string[];
    constructor(message: string, field?: string, details?: string[], options?: {
        cause?: Error;
    });
}
/**
 * Validation errors for input data
 */
export declare class ValidationError extends LevitonError {
    readonly code = "VALIDATION_ERROR";
    readonly isRetryable = false;
    readonly field: string;
    readonly value?: unknown;
    constructor(field: string, message: string, value?: unknown, options?: {
        cause?: Error;
    });
}
/**
 * Abort reason for a request whose answer is no longer needed: what it asked
 * for is already confirmed another way, such as Leviton's WebSocket update
 * showing a write's change. Stopping the request is not a failure.
 */
export declare class AlreadyConfirmedError extends LevitonError {
    readonly code = "ALREADY_CONFIRMED";
    readonly isRetryable = false;
    constructor(message?: string, options?: {
        cause?: Error;
    });
}
/**
 * Error factory for creating appropriate error types from API responses
 */
export declare function createApiError(httpStatus: number, statusText: string, responseBody?: string): LevitonError;
//# sourceMappingURL=index.d.ts.map