"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Input validation utilities
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateEmail = validateEmail;
exports.validatePassword = validatePassword;
exports.validateDeviceId = validateDeviceId;
exports.validateSerial = validateSerial;
exports.validateToken = validateToken;
exports.validatePowerState = validatePowerState;
exports.validateBrightness = validateBrightness;
exports.clampLevel = clampLevel;
exports.readDeviceState = readDeviceState;
exports.parseTimestamp = parseTimestamp;
exports.validateConfig = validateConfig;
exports.assertDefined = assertDefined;
exports.validateNonEmptyArray = validateNonEmptyArray;
const errors_1 = require("../errors");
const sanitizers_1 = require("./sanitizers");
/**
 * Email regex pattern
 */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/**
 * Device ID pattern (alphanumeric)
 */
const DEVICE_ID_REGEX = /^[a-zA-Z0-9-]+$/;
/**
 * Serial number pattern
 */
const SERIAL_REGEX = /^[A-Za-z0-9]+$/;
/**
 * Validate email format
 */
function validateEmail(email) {
    if (!email || typeof email !== 'string') {
        throw new errors_1.ValidationError('email', 'must be a non-empty string');
    }
    const trimmed = email.trim();
    if (trimmed.length === 0) {
        throw new errors_1.ValidationError('email', 'cannot be empty');
    }
    if (trimmed.length > 254) {
        throw new errors_1.ValidationError('email', 'exceeds maximum length of 254 characters');
    }
    if (!EMAIL_REGEX.test(trimmed)) {
        throw new errors_1.ValidationError('email', 'invalid format');
    }
    return trimmed.toLowerCase();
}
/**
 * Validate password
 */
function validatePassword(password) {
    if (!password || typeof password !== 'string') {
        throw new errors_1.ValidationError('password', 'must be a non-empty string');
    }
    if (password.length === 0) {
        throw new errors_1.ValidationError('password', 'cannot be empty');
    }
    if (password.length > 128) {
        throw new errors_1.ValidationError('password', 'exceeds maximum length of 128 characters');
    }
    return password;
}
/**
 * Validate device ID
 * Accepts strings or numbers (Leviton API returns numeric IDs)
 */
function validateDeviceId(id) {
    // Handle numeric IDs from API
    if (typeof id === 'number' && Number.isFinite(id)) {
        return String(id);
    }
    if (!id || typeof id !== 'string') {
        throw new errors_1.ValidationError('deviceId', 'must be a non-empty string or number');
    }
    const trimmed = id.trim();
    if (trimmed.length === 0) {
        throw new errors_1.ValidationError('deviceId', 'cannot be empty');
    }
    if (!DEVICE_ID_REGEX.test(trimmed)) {
        throw new errors_1.ValidationError('deviceId', 'contains invalid characters');
    }
    return trimmed;
}
/**
 * Validate device serial
 */
function validateSerial(serial) {
    if (!serial || typeof serial !== 'string') {
        throw new errors_1.ValidationError('serial', 'must be a non-empty string');
    }
    const trimmed = serial.trim();
    if (trimmed.length === 0) {
        throw new errors_1.ValidationError('serial', 'cannot be empty');
    }
    if (!SERIAL_REGEX.test(trimmed)) {
        throw new errors_1.ValidationError('serial', 'contains invalid characters');
    }
    return trimmed;
}
/**
 * Validate authentication token
 */
function validateToken(token) {
    if (!token || typeof token !== 'string') {
        throw new errors_1.ValidationError('token', 'must be a non-empty string');
    }
    const trimmed = token.trim();
    if (trimmed.length === 0) {
        throw new errors_1.ValidationError('token', 'cannot be empty');
    }
    return trimmed;
}
/**
 * Validate power state
 */
function validatePowerState(power) {
    if (power !== 'ON' && power !== 'OFF') {
        throw new errors_1.ValidationError('power', "must be 'ON' or 'OFF'", power);
    }
    return power;
}
/**
 * Validate brightness value (0-100)
 */
function validateBrightness(brightness) {
    if (typeof brightness !== 'number') {
        throw new errors_1.ValidationError('brightness', 'must be a number', brightness);
    }
    if (!Number.isFinite(brightness)) {
        throw new errors_1.ValidationError('brightness', 'must be a finite number', brightness);
    }
    if (brightness < 0 || brightness > 100) {
        throw new errors_1.ValidationError('brightness', 'must be between 0 and 100', brightness);
    }
    return Math.round(brightness);
}
/**
 * Clamp a device-reported level into the range a characteristic advertises.
 *
 * Leviton reports levels against its own floor and ceiling, which do not always
 * agree with the props HomeKit was given — a device reporting 100 against a
 * maxLevel of 80 makes HAP reject the value and log it on every update. A
 * non-finite reading falls back to the low bound rather than reaching HomeKit.
 */
function clampLevel(value, min, max) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return min;
    }
    return Math.min(max, Math.max(min, value));
}
/**
 * Reads the state fields of a Leviton status answer (REST), keeping only
 * well-formed values, as the WebSocket path does for pushes. `invalid` names
 * the fields that were present but not usable.
 */
function readDeviceState(raw) {
    const state = {};
    const invalid = [];
    if (typeof raw !== 'object' || raw === null) {
        return { state, invalid: ['status'] };
    }
    const record = raw;
    if (record.power === 'ON' || record.power === 'OFF') {
        state.power = record.power;
    }
    else if (record.power !== undefined) {
        invalid.push('power');
    }
    for (const field of ['brightness', 'minLevel', 'maxLevel']) {
        const value = record[field];
        if (typeof value === 'number' && Number.isFinite(value)) {
            state[field] = value;
        }
        else if (value !== undefined && value !== null) {
            invalid.push(field);
        }
    }
    for (const field of ['occupancy', 'motion']) {
        const value = record[field];
        if (typeof value === 'boolean') {
            state[field] = value;
        }
    }
    return { state, invalid };
}
/**
 * Parse a Leviton ISO timestamp such as `lastUpdated` into epoch milliseconds.
 * Anything that is not a string holding a valid date returns `undefined`.
 */
function parseTimestamp(value) {
    if (typeof value !== 'string' || value.length === 0) {
        return undefined;
    }
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : undefined;
}
/**
 * Validate plugin configuration
 */
function validateConfig(config) {
    const errors = [];
    if (!config || typeof config !== 'object') {
        throw new errors_1.ConfigurationError('Configuration must be an object');
    }
    // Copy so an env-supplied password (and any clamp) stay on the returned
    // object. Mutating the Homebridge config object would write that password
    // into config.json the next time the settings page saved.
    const cfg = { ...config };
    // Required fields
    if (!cfg.name || typeof cfg.name !== 'string' || cfg.name.trim().length === 0) {
        errors.push('name is required');
    }
    if (!cfg.email) {
        errors.push('email is required');
    }
    else {
        try {
            validateEmail(cfg.email);
        }
        catch (e) {
            errors.push(`email: ${e.message}`);
        }
    }
    if (!cfg.password && process.env.MYLEVITON_PASSWORD) {
        cfg.password = process.env.MYLEVITON_PASSWORD;
    }
    if (!cfg.password) {
        errors.push('password is required (or set MYLEVITON_PASSWORD environment variable)');
    }
    else {
        try {
            validatePassword(cfg.password);
        }
        catch (e) {
            errors.push(`password: ${e.message}`);
        }
    }
    // Optional fields
    if (cfg.loglevel !== undefined) {
        const validLevels = ['debug', 'info', 'warn', 'error'];
        if (!validLevels.includes(cfg.loglevel)) {
            errors.push(`loglevel must be one of: ${validLevels.join(', ')}`);
        }
    }
    if (cfg.excludedModels !== undefined) {
        if (!Array.isArray(cfg.excludedModels)) {
            errors.push('excludedModels must be an array');
        }
        else {
            cfg.excludedModels.forEach((model, i) => {
                if (typeof model !== 'string') {
                    errors.push(`excludedModels[${i}] must be a string`);
                }
            });
        }
    }
    if (cfg.excludedSerials !== undefined) {
        if (!Array.isArray(cfg.excludedSerials)) {
            errors.push('excludedSerials must be an array');
        }
        else {
            cfg.excludedSerials.forEach((serial, i) => {
                if (typeof serial !== 'string') {
                    errors.push(`excludedSerials[${i}] must be a string`);
                }
            });
        }
    }
    if (cfg.pollInterval !== undefined) {
        const interval = cfg.pollInterval;
        if (typeof interval !== 'number' || interval < 10 || interval > 3600) {
            errors.push('pollInterval must be a number between 10 and 3600');
        }
    }
    if (cfg.connectedPollInterval !== undefined) {
        const interval = cfg.connectedPollInterval;
        if (typeof interval !== 'number' || interval < 10 || interval > 3600) {
            errors.push('connectedPollInterval must be a number between 10 and 3600');
        }
    }
    if (cfg.pollingInterval !== undefined) {
        const interval = cfg.pollingInterval;
        if (typeof interval !== 'number' || interval < 10 || interval > 3600) {
            errors.push('pollingInterval must be a number between 10 and 3600');
        }
    }
    if (cfg.connectionTimeout !== undefined) {
        const timeout = cfg.connectionTimeout;
        if (typeof timeout !== 'number' || timeout < 5000 || timeout > 60000) {
            errors.push('connectionTimeout must be a number between 5000 and 60000');
        }
    }
    if (cfg.diagnosticsInterval !== undefined) {
        const interval = cfg.diagnosticsInterval;
        // 0 disables diagnostics; 1–29 are invalid in UI schema but coerced to minimum 30.
        if (typeof interval !== 'number' || !Number.isFinite(interval)) {
            errors.push('diagnosticsInterval must be a number');
        }
        else if (interval !== 0 && interval < 30) {
            cfg.diagnosticsInterval = 30;
        }
        else if (interval > 3600) {
            errors.push('diagnosticsInterval must be 0 (off) or between 30 and 3600');
        }
    }
    if (cfg.structuredLogs !== undefined && typeof cfg.structuredLogs !== 'boolean') {
        errors.push('structuredLogs must be a boolean');
    }
    if (cfg.connectivitySensor !== undefined && typeof cfg.connectivitySensor !== 'boolean') {
        errors.push('connectivitySensor must be a boolean');
    }
    if (cfg.pagerdutySignals !== undefined && typeof cfg.pagerdutySignals !== 'boolean') {
        errors.push('pagerdutySignals must be a boolean');
    }
    if (cfg.removeMissingDevices !== undefined && typeof cfg.removeMissingDevices !== 'boolean') {
        errors.push('removeMissingDevices must be a boolean');
    }
    if (cfg.connectivitySensorName !== undefined) {
        if (typeof cfg.connectivitySensorName !== 'string' || cfg.connectivitySensorName.trim().length === 0) {
            errors.push('connectivitySensorName must be a non-empty string');
        }
        else if (!(0, sanitizers_1.isValidHapName)(cfg.connectivitySensorName)) {
            errors.push('connectivitySensorName contains invalid HomeKit characters');
        }
    }
    if (errors.length > 0) {
        throw new errors_1.ConfigurationError(`Configuration validation failed: ${errors.join('; ')}`, undefined, errors);
    }
    return cfg;
}
/**
 * Validate that a value is defined (not null or undefined)
 */
function assertDefined(value, name) {
    if (value === null || value === undefined) {
        throw new errors_1.ValidationError(name, 'is required but was not provided');
    }
    return value;
}
/**
 * Validate that a value is a non-empty array
 */
function validateNonEmptyArray(arr, name) {
    if (!Array.isArray(arr)) {
        throw new errors_1.ValidationError(name, 'must be an array');
    }
    if (arr.length === 0) {
        throw new errors_1.ValidationError(name, 'cannot be empty');
    }
    return arr;
}
//# sourceMappingURL=validators.js.map