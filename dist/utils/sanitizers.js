"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Data sanitization utilities for security
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeError = sanitizeError;
exports.sanitizeString = sanitizeString;
exports.isValidHapName = isValidHapName;
exports.sanitizeHapName = sanitizeHapName;
exports.sanitizeObject = sanitizeObject;
exports.maskToken = maskToken;
exports.describeUrl = describeUrl;
exports.describeErrorBody = describeErrorBody;
exports.sanitizeStackTrace = sanitizeStackTrace;
const node_crypto_1 = require("node:crypto");
/**
 * Patterns for sensitive data that should be redacted
 */
const SENSITIVE_PATTERNS = [
    { pattern: /password[=:]\s*\S+/gi, replacement: 'password=***' },
    { pattern: /token[=:]\s*\S+/gi, replacement: 'token=***' },
    { pattern: /email[=:]\s*\S+/gi, replacement: 'email=***' },
    { pattern: /authorization[=:]\s*\S+/gi, replacement: 'Authorization=***' },
    { pattern: /bearer\s+\S+/gi, replacement: 'Bearer ***' },
    { pattern: /"password"\s*:\s*"[^"]+"/gi, replacement: '"password":"***"' },
    { pattern: /"token"\s*:\s*"[^"]+"/gi, replacement: '"token":"***"' },
    { pattern: /"email"\s*:\s*"[^"]+"/gi, replacement: '"email":"***"' },
    { pattern: /"id"\s*:\s*"[A-Za-z0-9._-]{20,}"/gi, replacement: '"id":"***"' },
];
/**
 * Sanitize error messages to prevent exposing sensitive data
 */
function sanitizeError(err) {
    let message;
    if (err instanceof Error) {
        message = err.message;
    }
    else if (typeof err === 'string') {
        message = err;
    }
    else {
        message = String(err);
    }
    return sanitizeString(message);
}
/**
 * Sanitize a string by removing sensitive data
 */
function sanitizeString(str) {
    let result = str;
    for (const { pattern, replacement } of SENSITIVE_PATTERNS) {
        result = result.replace(pattern, replacement);
    }
    return result;
}
const HAP_NAME_MAX_LENGTH = 64;
// Mirrors HAP-NodeJS's allowed character set for the Name characteristic:
// https://github.com/homebridge/HAP-NodeJS/blob/master/src/lib/util/checkName.ts
// Allowed: Unicode letters/numbers, spaces, ASCII apostrophe, U+2019 (right single
// quotation mark), comma, period, and hyphen. The accessory must start and end
// with a letter, number, or U+2019.
const HAP_NAME_ALLOWED_INTERIOR = /[^\p{L}\p{N}\u2019 '.,-]+/gu;
const HAP_NAME_TRIM_BOUNDARY = /^[^\p{L}\p{N}\u2019]+|[^\p{L}\p{N}\u2019]+$/gu;
const HAP_NAME_VALID = /^[\p{L}\p{N}][\p{L}\p{N}\u2019 '.,-]*[\p{L}\p{N}\u2019]$/u;
/**
 * Returns true if the supplied string already passes HAP-NodeJS Name validation.
 * Exposed primarily so callers can avoid redundant work on already-clean inputs.
 */
function isValidHapName(name) {
    return typeof name === 'string' && HAP_NAME_VALID.test(name);
}
/**
 * Sanitize a HomeKit accessory/service name to satisfy Homebridge 2 / HAP-NodeJS
 * Name validation. Disallowed characters are replaced with a space so words stay
 * separated, then leading/trailing punctuation is trimmed.
 */
function sanitizeHapName(name, fallback = 'Leviton Device') {
    if (typeof name !== 'string' || name.length === 0) {
        return fallback;
    }
    if (isValidHapName(name) && name.length <= HAP_NAME_MAX_LENGTH) {
        return name;
    }
    const sanitized = name
        .replace(HAP_NAME_ALLOWED_INTERIOR, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(HAP_NAME_TRIM_BOUNDARY, '');
    const validName = sanitized || fallback;
    const truncated = validName.slice(0, HAP_NAME_MAX_LENGTH).trim();
    const trimmed = truncated.replace(HAP_NAME_TRIM_BOUNDARY, '');
    return trimmed || fallback;
}
const SENSITIVE_KEYS = new Set([
    'password',
    'token',
    'authorization',
    'secret',
    'apikey',
    'api_key',
    'accesstoken',
    'access_token',
    'refreshtoken',
    'refresh_token',
]);
/**
 * Recursively sanitize an arbitrary value, preserving arrays as arrays (so
 * structured log consumers can still treat them as lists) and redacting
 * sensitive object keys.
 */
function sanitizeValue(value) {
    if (Array.isArray(value)) {
        return value.map(sanitizeValue);
    }
    if (typeof value === 'object' && value !== null) {
        const result = {};
        for (const [key, val] of Object.entries(value)) {
            result[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? '***' : sanitizeValue(val);
        }
        return result;
    }
    if (typeof value === 'string') {
        return sanitizeString(value);
    }
    return value;
}
/**
 * Sanitize an object by redacting sensitive fields. Nested objects and arrays
 * are handled recursively; arrays keep their array shape.
 */
function sanitizeObject(obj) {
    return sanitizeValue(obj);
}
/**
 * Per-process salt so a fingerprint cannot be matched against a token that
 * leaked from somewhere else, or correlated across restarts.
 */
const TOKEN_FINGERPRINT_SALT = (0, node_crypto_1.randomBytes)(16);
/**
 * Fingerprint a token for logging.
 *
 * Emits a salted hash and a length rather than any part of the token itself.
 * Showing the first and last characters, as this used to, spends real entropy
 * for no diagnostic gain: telling two tokens apart across log lines is the
 * only thing the value is needed for, and a hash does that.
 */
function maskToken(token) {
    if (token.length === 0) {
        return '***';
    }
    const fingerprint = (0, node_crypto_1.createHash)('sha256')
        .update(TOKEN_FINGERPRINT_SALT)
        .update(token)
        .digest('hex')
        .substring(0, 8);
    return `***${fingerprint}(len=${token.length})`;
}
/** Leviton's collections whose next path segment is an id. */
const ID_PATH_SEGMENT = /\/(Person|ResidentialAccounts|Residences|IotSwitches)\/(?!login\b)[^/?]+/g;
/**
 * A request address for the log: the path with every id replaced, so a log in
 * a bug report does not say whose account it came from.
 */
function describeUrl(url, baseUrl = '') {
    const path = baseUrl !== '' && url.startsWith(baseUrl) ? url.slice(baseUrl.length) : url;
    return path.replace(ID_PATH_SEGMENT, '/$1/***');
}
/** Leviton's own error codes, such as MODEL_NOT_FOUND. */
const ERROR_CODE = /^[A-Z][A-Z_]{0,40}$/;
/**
 * A failed response's body for the log: Leviton's error code, when it has one,
 * and the size. Leviton's error text can repeat the request path or the value
 * it refused, so the text itself is never shown.
 */
function describeErrorBody(body) {
    const size = `(${Buffer.byteLength(body, 'utf8')} bytes)`;
    let parsed;
    try {
        parsed = JSON.parse(body);
    }
    catch {
        return size;
    }
    const error = typeof parsed === 'object' && parsed !== null && 'error' in parsed ? parsed.error : undefined;
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    return typeof code === 'string' && ERROR_CODE.test(code) ? `${code} ${size}` : size;
}
/**
 * Sanitize stack trace by removing absolute file paths that might expose
 * system info. Uses index scans instead of a regex to avoid ReDoS
 * (CodeQL js/polynomial-redos).
 */
function sanitizeStackTrace(stack) {
    if (!stack) {
        return undefined;
    }
    return stack.split('\n').map((line) => {
        // V8 frames look like: "    at foo (/abs/path/file.js:10:5)"
        const open = line.lastIndexOf('(/');
        if (open === -1) {
            return line;
        }
        const close = line.indexOf(')', open + 2);
        if (close === -1) {
            return line;
        }
        const path = line.slice(open + 1, close);
        if (!path.startsWith('/')) {
            return line;
        }
        const filename = path.split('/').pop() || path;
        return `${line.slice(0, open + 1)}${filename}${line.slice(close)}`;
    }).join('\n');
}
//# sourceMappingURL=sanitizers.js.map