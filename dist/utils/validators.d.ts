/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Input validation utilities
 */
import type { LevitonConfig, PowerState } from '../types';
/**
 * Validate email format
 */
export declare function validateEmail(email: unknown): string;
/**
 * Validate password
 */
export declare function validatePassword(password: unknown): string;
/**
 * Validate device ID
 * Accepts strings or numbers (Leviton API returns numeric IDs)
 */
export declare function validateDeviceId(id: unknown): string;
/**
 * Validate device serial
 */
export declare function validateSerial(serial: unknown): string;
/**
 * Validate authentication token
 */
export declare function validateToken(token: unknown): string;
/**
 * Validate power state
 */
export declare function validatePowerState(power: unknown): PowerState;
/**
 * Validate brightness value (0-100)
 */
export declare function validateBrightness(brightness: unknown): number;
/**
 * Clamp a device-reported level into the range a characteristic advertises.
 *
 * Leviton reports levels against its own floor and ceiling, which do not always
 * agree with the props HomeKit was given — a device reporting 100 against a
 * maxLevel of 80 makes HAP reject the value and log it on every update. A
 * non-finite reading falls back to the low bound rather than reaching HomeKit.
 */
export declare function clampLevel(value: unknown, min: number, max: number): number;
/** Device state read from a Leviton status answer, with only the values that are valid. */
export interface DeviceStateRead {
    power?: PowerState;
    brightness?: number;
    minLevel?: number;
    maxLevel?: number;
    occupancy?: boolean;
    motion?: boolean;
}
/**
 * Reads the state fields of a Leviton status answer (REST), keeping only
 * well-formed values, as the WebSocket path does for pushes. `invalid` names
 * the fields that were present but not usable.
 */
export declare function readDeviceState(raw: unknown): {
    state: DeviceStateRead;
    invalid: string[];
};
/**
 * Parse a Leviton ISO timestamp such as `lastUpdated` into epoch milliseconds.
 * Anything that is not a string holding a valid date returns `undefined`.
 */
export declare function parseTimestamp(value: unknown): number | undefined;
/**
 * Validate plugin configuration
 */
export declare function validateConfig(config: unknown): LevitonConfig;
/**
 * Validate that a value is defined (not null or undefined)
 */
export declare function assertDefined<T>(value: T | null | undefined, name: string): T;
/**
 * Validate that a value is a non-empty array
 */
export declare function validateNonEmptyArray<T>(arr: unknown, name: string): T[];
//# sourceMappingURL=validators.d.ts.map