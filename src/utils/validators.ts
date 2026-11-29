/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Input validation utilities
 */

import { ValidationError, ConfigurationError } from '../errors'
import { isValidHapName } from './sanitizers'
import type { LevitonConfig, PowerState } from '../types'

/**
 * Email regex pattern
 */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Device ID pattern (alphanumeric)
 */
const DEVICE_ID_REGEX = /^[a-zA-Z0-9-]+$/

/**
 * Serial number pattern
 */
const SERIAL_REGEX = /^[A-Za-z0-9]+$/

/**
 * Validate email format
 */
export function validateEmail(email: unknown): string {
  if (!email || typeof email !== 'string') {
    throw new ValidationError('email', 'must be a non-empty string')
  }
  
  const trimmed = email.trim()
  if (trimmed.length === 0) {
    throw new ValidationError('email', 'cannot be empty')
  }
  
  if (trimmed.length > 254) {
    throw new ValidationError('email', 'exceeds maximum length of 254 characters')
  }
  
  if (!EMAIL_REGEX.test(trimmed)) {
    throw new ValidationError('email', 'invalid format')
  }
  
  return trimmed.toLowerCase()
}

/**
 * Validate password
 */
export function validatePassword(password: unknown): string {
  if (!password || typeof password !== 'string') {
    throw new ValidationError('password', 'must be a non-empty string')
  }
  
  if (password.length === 0) {
    throw new ValidationError('password', 'cannot be empty')
  }
  
  if (password.length > 128) {
    throw new ValidationError('password', 'exceeds maximum length of 128 characters')
  }
  
  return password
}

/**
 * Validate device ID
 * Accepts strings or numbers (Leviton API returns numeric IDs)
 */
export function validateDeviceId(id: unknown): string {
  // Handle numeric IDs from API
  if (typeof id === 'number' && Number.isFinite(id)) {
    return String(id)
  }
  
  if (!id || typeof id !== 'string') {
    throw new ValidationError('deviceId', 'must be a non-empty string or number')
  }
  
  const trimmed = id.trim()
  if (trimmed.length === 0) {
    throw new ValidationError('deviceId', 'cannot be empty')
  }
  
  if (!DEVICE_ID_REGEX.test(trimmed)) {
    throw new ValidationError('deviceId', 'contains invalid characters')
  }
  
  return trimmed
}

/**
 * Validate device serial
 */
export function validateSerial(serial: unknown): string {
  if (!serial || typeof serial !== 'string') {
    throw new ValidationError('serial', 'must be a non-empty string')
  }
  
  const trimmed = serial.trim()
  if (trimmed.length === 0) {
    throw new ValidationError('serial', 'cannot be empty')
  }
  
  if (!SERIAL_REGEX.test(trimmed)) {
    throw new ValidationError('serial', 'contains invalid characters')
  }
  
  return trimmed
}

/**
 * Validate authentication token
 */
export function validateToken(token: unknown): string {
  if (!token || typeof token !== 'string') {
    throw new ValidationError('token', 'must be a non-empty string')
  }
  
  const trimmed = token.trim()
  if (trimmed.length === 0) {
    throw new ValidationError('token', 'cannot be empty')
  }
  
  return trimmed
}

/**
 * Validate power state
 */
export function validatePowerState(power: unknown): PowerState {
  if (power !== 'ON' && power !== 'OFF') {
    throw new ValidationError('power', "must be 'ON' or 'OFF'", power)
  }
  return power
}

/**
 * Validate brightness value (0-100)
 */
export function validateBrightness(brightness: unknown): number {
  if (typeof brightness !== 'number') {
    throw new ValidationError('brightness', 'must be a number', brightness)
  }
  
  if (!Number.isFinite(brightness)) {
    throw new ValidationError('brightness', 'must be a finite number', brightness)
  }
  
  if (brightness < 0 || brightness > 100) {
    throw new ValidationError('brightness', 'must be between 0 and 100', brightness)
  }
  
  return Math.round(brightness)
}

/**
 * Clamp a device-reported level into the range a characteristic advertises.
 *
 * Leviton reports levels against its own floor and ceiling, which do not always
 * agree with the props HomeKit was given — a device reporting 100 against a
 * maxLevel of 80 makes HAP reject the value and log it on every update. A
 * non-finite reading falls back to the low bound rather than reaching HomeKit.
 */
export function clampLevel(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return min
  }
  return Math.min(max, Math.max(min, value))
}

/** Device state read from a Leviton status answer, with only the values that are valid. */
export interface DeviceStateRead {
  power?: PowerState
  brightness?: number
  minLevel?: number
  maxLevel?: number
  occupancy?: boolean
  motion?: boolean
}

/**
 * Reads the state fields of a Leviton status answer (REST), keeping only
 * well-formed values, as the WebSocket path does for pushes. `invalid` names
 * the fields that were present but not usable.
 */
export function readDeviceState(raw: unknown): { state: DeviceStateRead; invalid: string[] } {
  const state: DeviceStateRead = {}
  const invalid: string[] = []
  if (typeof raw !== 'object' || raw === null) {
    return { state, invalid: ['status'] }
  }
  const record = raw as Record<string, unknown>
  if (record.power === 'ON' || record.power === 'OFF') {
    state.power = record.power
  } else if (record.power !== undefined) {
    invalid.push('power')
  }
  for (const field of ['brightness', 'minLevel', 'maxLevel'] as const) {
    const value = record[field]
    if (typeof value === 'number' && Number.isFinite(value)) {
      state[field] = value
    } else if (value !== undefined && value !== null) {
      invalid.push(field)
    }
  }
  for (const field of ['occupancy', 'motion'] as const) {
    const value = record[field]
    if (typeof value === 'boolean') {
      state[field] = value
    }
  }
  return { state, invalid }
}

/**
 * Parse a Leviton ISO timestamp such as `lastUpdated` into epoch milliseconds.
 * Anything that is not a string holding a valid date returns `undefined`.
 */
export function parseTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined
  }
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * Validate plugin configuration
 */
export function validateConfig(config: unknown): LevitonConfig {
  const errors: string[] = []
  
  if (!config || typeof config !== 'object') {
    throw new ConfigurationError('Configuration must be an object')
  }
  
  // Copy so an env-supplied password (and any clamp) stay on the returned
  // object. Mutating the Homebridge config object would write that password
  // into config.json the next time the settings page saved.
  const cfg = { ...(config as Record<string, unknown>) }
  
  // Required fields
  if (!cfg.name || typeof cfg.name !== 'string' || cfg.name.trim().length === 0) {
    errors.push('name is required')
  }

  if (!cfg.email) {
    errors.push('email is required')
  } else {
    try {
      validateEmail(cfg.email)
    } catch (e) {
      errors.push(`email: ${(e as Error).message}`)
    }
  }
  
  if (!cfg.password && process.env.MYLEVITON_PASSWORD) {
    cfg.password = process.env.MYLEVITON_PASSWORD
  }

  if (!cfg.password) {
    errors.push('password is required (or set MYLEVITON_PASSWORD environment variable)')
  } else {
    try {
      validatePassword(cfg.password)
    } catch (e) {
      errors.push(`password: ${(e as Error).message}`)
    }
  }
  
  // Optional fields
  if (cfg.loglevel !== undefined) {
    const validLevels = ['debug', 'info', 'warn', 'error']
    if (!validLevels.includes(cfg.loglevel as string)) {
      errors.push(`loglevel must be one of: ${validLevels.join(', ')}`)
    }
  }
  
  if (cfg.excludedModels !== undefined) {
    if (!Array.isArray(cfg.excludedModels)) {
      errors.push('excludedModels must be an array')
    } else {
      cfg.excludedModels.forEach((model, i) => {
        if (typeof model !== 'string') {
          errors.push(`excludedModels[${i}] must be a string`)
        }
      })
    }
  }
  
  if (cfg.excludedSerials !== undefined) {
    if (!Array.isArray(cfg.excludedSerials)) {
      errors.push('excludedSerials must be an array')
    } else {
      cfg.excludedSerials.forEach((serial, i) => {
        if (typeof serial !== 'string') {
          errors.push(`excludedSerials[${i}] must be a string`)
        }
      })
    }
  }
  
  if (cfg.pollInterval !== undefined) {
    const interval = cfg.pollInterval as number
    if (typeof interval !== 'number' || interval < 10 || interval > 3600) {
      errors.push('pollInterval must be a number between 10 and 3600')
    }
  }

  if (cfg.connectedPollInterval !== undefined) {
    const interval = cfg.connectedPollInterval as number
    if (typeof interval !== 'number' || interval < 10 || interval > 3600) {
      errors.push('connectedPollInterval must be a number between 10 and 3600')
    }
  }

  if (cfg.pollingInterval !== undefined) {
    const interval = cfg.pollingInterval as number
    if (typeof interval !== 'number' || interval < 10 || interval > 3600) {
      errors.push('pollingInterval must be a number between 10 and 3600')
    }
  }
  
  if (cfg.connectionTimeout !== undefined) {
    const timeout = cfg.connectionTimeout as number
    if (typeof timeout !== 'number' || timeout < 5000 || timeout > 60000) {
      errors.push('connectionTimeout must be a number between 5000 and 60000')
    }
  }

  if (cfg.diagnosticsInterval !== undefined) {
    const interval = cfg.diagnosticsInterval as number
    // 0 disables diagnostics; 1–29 are invalid in UI schema but coerced to minimum 30.
    if (typeof interval !== 'number' || !Number.isFinite(interval)) {
      errors.push('diagnosticsInterval must be a number')
    } else if (interval !== 0 && interval < 30) {
      cfg.diagnosticsInterval = 30
    } else if (interval > 3600) {
      errors.push('diagnosticsInterval must be 0 (off) or between 30 and 3600')
    }
  }

  if (cfg.structuredLogs !== undefined && typeof cfg.structuredLogs !== 'boolean') {
    errors.push('structuredLogs must be a boolean')
  }

  if (cfg.connectivitySensor !== undefined && typeof cfg.connectivitySensor !== 'boolean') {
    errors.push('connectivitySensor must be a boolean')
  }

  if (cfg.pagerdutySignals !== undefined && typeof cfg.pagerdutySignals !== 'boolean') {
    errors.push('pagerdutySignals must be a boolean')
  }

  if (cfg.removeMissingDevices !== undefined && typeof cfg.removeMissingDevices !== 'boolean') {
    errors.push('removeMissingDevices must be a boolean')
  }

  if (cfg.connectivitySensorName !== undefined) {
    if (typeof cfg.connectivitySensorName !== 'string' || cfg.connectivitySensorName.trim().length === 0) {
      errors.push('connectivitySensorName must be a non-empty string')
    } else if (!isValidHapName(cfg.connectivitySensorName)) {
      errors.push('connectivitySensorName contains invalid HomeKit characters')
    }
  }

  if (errors.length > 0) {
    throw new ConfigurationError(
      `Configuration validation failed: ${errors.join('; ')}`,
      undefined,
      errors,
    )
  }
  
  return cfg as unknown as LevitonConfig
}

/**
 * Validate that a value is defined (not null or undefined)
 */
export function assertDefined<T>(value: T | null | undefined, name: string): T {
  if (value === null || value === undefined) {
    throw new ValidationError(name, 'is required but was not provided')
  }
  return value
}

/**
 * Validate that a value is a non-empty array
 */
export function validateNonEmptyArray<T>(arr: unknown, name: string): T[] {
  if (!Array.isArray(arr)) {
    throw new ValidationError(name, 'must be an array')
  }
  if (arr.length === 0) {
    throw new ValidationError(name, 'cannot be empty')
  }
  return arr as T[]
}

