/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Data sanitization utilities for security
 */
/**
 * Sanitize error messages to prevent exposing sensitive data
 */
export declare function sanitizeError(err: unknown): string;
/**
 * Sanitize a string by removing sensitive data
 */
export declare function sanitizeString(str: string): string;
/**
 * Returns true if the supplied string already passes HAP-NodeJS Name validation.
 * Exposed primarily so callers can avoid redundant work on already-clean inputs.
 */
export declare function isValidHapName(name: string): boolean;
/**
 * Sanitize a HomeKit accessory/service name to satisfy Homebridge 2 / HAP-NodeJS
 * Name validation. Disallowed characters are replaced with a space so words stay
 * separated, then leading/trailing punctuation is trimmed.
 */
export declare function sanitizeHapName(name: string, fallback?: string): string;
/**
 * Sanitize an object by redacting sensitive fields. Nested objects and arrays
 * are handled recursively; arrays keep their array shape.
 */
export declare function sanitizeObject<T extends Record<string, unknown>>(obj: T): T;
/**
 * Fingerprint a token for logging.
 *
 * Emits a salted hash and a length rather than any part of the token itself.
 * Showing the first and last characters, as this used to, spends real entropy
 * for no diagnostic gain: telling two tokens apart across log lines is the
 * only thing the value is needed for, and a hash does that.
 */
export declare function maskToken(token: string): string;
/**
 * A request address for the log: the path with every id replaced, so a log in
 * a bug report does not say whose account it came from.
 */
export declare function describeUrl(url: string, baseUrl?: string): string;
/**
 * A failed response's body for the log: Leviton's error code, when it has one,
 * and the size. Leviton's error text can repeat the request path or the value
 * it refused, so the text itself is never shown.
 */
export declare function describeErrorBody(body: string): string;
/**
 * Sanitize stack trace by removing absolute file paths that might expose
 * system info. Uses index scans instead of a regex to avoid ReDoS
 * (CodeQL js/polynomial-redos).
 */
export declare function sanitizeStackTrace(stack: string | undefined): string | undefined;
//# sourceMappingURL=sanitizers.d.ts.map