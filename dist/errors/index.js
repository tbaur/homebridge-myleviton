"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Structured error hierarchy for better error handling
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.AlreadyConfirmedError = exports.ValidationError = exports.ConfigurationError = exports.ApiResponseError = exports.ApiParseError = exports.TimeoutError = exports.NetworkError = exports.RateLimitError = exports.AuthenticationError = exports.LevitonError = void 0;
exports.createApiError = createApiError;
const sanitizers_1 = require("../utils/sanitizers");
/**
 * Base error class for all Leviton plugin errors
 */
class LevitonError extends Error {
    httpStatus;
    timestamp;
    constructor(message, options) {
        super(message, options);
        this.name = this.constructor.name;
        this.timestamp = new Date();
        // Capture stack trace
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, this.constructor);
        }
    }
    /**
     * Convert to JSON for logging
     */
    toJSON() {
        return {
            name: this.name,
            code: this.code,
            message: this.message,
            isRetryable: this.isRetryable,
            httpStatus: this.httpStatus,
            timestamp: this.timestamp.toISOString(),
            stack: (0, sanitizers_1.sanitizeStackTrace)(this.stack),
        };
    }
}
exports.LevitonError = LevitonError;
/**
 * Authentication/authorization errors (401, 403)
 */
class AuthenticationError extends LevitonError {
    code = 'AUTH_ERROR';
    /** Platform handles token refresh; HTTP client must not retry auth failures. */
    isRetryable = false;
    httpStatus = 401;
    constructor(message = 'Authentication failed', options) {
        super(message, options);
    }
}
exports.AuthenticationError = AuthenticationError;
/**
 * Rate limiting errors (429)
 */
class RateLimitError extends LevitonError {
    code = 'RATE_LIMITED';
    isRetryable = true;
    httpStatus = 429;
    retryAfter;
    constructor(message = 'Rate limit exceeded', retryAfter = 60, options) {
        super(message, options);
        this.retryAfter = retryAfter;
    }
}
exports.RateLimitError = RateLimitError;
/**
 * Network/connectivity errors
 */
class NetworkError extends LevitonError {
    code = 'NETWORK_ERROR';
    isRetryable = true;
    originalError;
    constructor(message = 'Network request failed', options) {
        super(message, options);
        this.originalError = options?.cause;
    }
}
exports.NetworkError = NetworkError;
/**
 * Request timeout errors
 */
class TimeoutError extends NetworkError {
    timeoutMs;
    constructor(timeoutMs, options) {
        super(`Request timed out after ${timeoutMs}ms`, options);
        this.code = 'TIMEOUT';
        this.timeoutMs = timeoutMs;
    }
}
exports.TimeoutError = TimeoutError;
/**
 * API response parsing errors
 */
class ApiParseError extends LevitonError {
    code = 'PARSE_ERROR';
    isRetryable = false;
    responsePreview;
    constructor(message, responsePreview, options) {
        super(message, options);
        this.responsePreview = responsePreview?.substring(0, 200);
    }
}
exports.ApiParseError = ApiParseError;
/**
 * Invalid API response errors
 */
class ApiResponseError extends LevitonError {
    code = 'API_ERROR';
    isRetryable;
    httpStatus;
    responseBody;
    constructor(httpStatus, statusText, responseBody, options) {
        super(`API request failed: ${httpStatus} ${statusText}`, options);
        this.httpStatus = httpStatus;
        this.responseBody = responseBody?.substring(0, 500);
        // Server errors (5xx) are retryable, client errors (4xx) are not
        this.isRetryable = httpStatus >= 500 && httpStatus < 600;
    }
}
exports.ApiResponseError = ApiResponseError;
/**
 * Configuration validation errors
 */
class ConfigurationError extends LevitonError {
    code = 'CONFIG_ERROR';
    isRetryable = false;
    field;
    details;
    constructor(message, field, details, options) {
        super(message, options);
        this.field = field;
        this.details = details;
    }
}
exports.ConfigurationError = ConfigurationError;
/**
 * Validation errors for input data
 */
class ValidationError extends LevitonError {
    code = 'VALIDATION_ERROR';
    isRetryable = false;
    field;
    value;
    constructor(field, message, value, options) {
        super(`Invalid ${field}: ${message}`, options);
        this.field = field;
        this.value = value;
    }
}
exports.ValidationError = ValidationError;
/**
 * Abort reason for a request whose answer is no longer needed: what it asked
 * for is already confirmed another way, such as Leviton's WebSocket update
 * showing a write's change. Stopping the request is not a failure.
 */
class AlreadyConfirmedError extends LevitonError {
    code = 'ALREADY_CONFIRMED';
    isRetryable = false;
    constructor(message = 'Leviton already reported the requested state', options) {
        super(message, options);
    }
}
exports.AlreadyConfirmedError = AlreadyConfirmedError;
/**
 * Error factory for creating appropriate error types from API responses
 */
function createApiError(httpStatus, statusText, responseBody) {
    switch (httpStatus) {
        case 401:
            return new AuthenticationError(`Unauthorized: ${statusText}`);
        case 403:
            return new AuthenticationError(`Forbidden: ${statusText}`);
        case 404:
            return new ApiResponseError(httpStatus, statusText, responseBody);
        case 429:
            return new RateLimitError(`Rate limited: ${statusText}`);
        default:
            return new ApiResponseError(httpStatus, statusText, responseBody);
    }
}
//# sourceMappingURL=index.js.map