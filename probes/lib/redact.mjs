// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Keeps personal data out of everything a probe prints or writes, so its output can be shared.
 *
 * - Secrets (the email, the password and every token) are replaced with [redacted] wherever they
 *   appear, in any letter case.
 * - Ids get stable aliases (id-1, id-2, ...), so records about the same device still match up.
 * - Values from Leviton's records are kept only for fields on an allowlist, and only when they
 *   look like a state value: a number, a short word, a version or a timestamp. Any other field
 *   keeps its name and type, for example "name": "<string>".
 * - A field name that does not look like one, such as a serial number used as a key, gets an
 *   alias too (key-1, key-2, ...).
 */

import { isRecord } from './json.mjs'

const REDACTED = '[redacted]'

/** Shorter values are not treated as secrets, because replacing them would garble unrelated text. */
const MIN_SECRET_LENGTH = 4

/** Fields whose values say nothing about who or where the account is. */
const SAFE_FIELDS = new Set([
  // Device state and reachability
  'power', 'brightness', 'minLevel', 'maxLevel', 'canSetLevel', 'connected', 'deleted', 'fault',
  'lastUpdated', 'prevLastUpdated', 'connectedTimestamp', 'rssi', 'chgReason',
  'otaStatus', 'anomalyStatus', 'statusLED',
  // Device type and firmware
  'model', 'manufacturer', 'version', 'loadType', 'controllerType',
  // WebSocket frames
  'type', 'status', 'modelName',
  // Sign-in and token metadata
  'ttl', 'created', 'useTwoFactor', 'emailVerified', 'loginAttempts', 'count',
])

/** Allowlisted fields whose text values are timestamps or versions; the rest take short words. */
const TIMESTAMP_FIELDS = new Set(['lastUpdated', 'prevLastUpdated', 'connectedTimestamp', 'created'])
const VERSION_FIELDS = new Set(['model', 'manufacturer', 'version'])
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/
/** A state word such as ON, ready or not ready: letters, spaces, _ and -, no digits. */
const WORD = /^[A-Za-z][A-Za-z_ -]{0,31}$/

/** Field names that hold an id: `id`, `modelId`, `residenceId`, `client_id` and so on. */
const ID_FIELD = /^id$|Id$|ID$|_id$/
/** What a field name looks like: lowerCamelCase or snake_case. */
const FIELD_NAME = /^[a-z][A-Za-z0-9_]{0,63}$/

/** Deeper structures are summarized instead of described field by field. */
const MAX_DEPTH = 8
const MAX_ITEMS = 25

/** @type {Set<string>} */
const secrets = new Set()
/** Matches any registered secret, longest first; null until one is registered. */
/** @type {RegExp | null} */
let secretPattern = null
/** @type {Map<string, string>} */
const aliases = new Map()
/** @type {Map<string, string>} */
const keyAliases = new Map()

/**
 * Registers values that must never appear in output. A value is also registered in its
 * JSON-escaped form, so it is caught inside records too.
 * @param {...(string | null | undefined)} values
 */
export function addSecret(...values) {
  for (const value of values) {
    if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH) {
      continue
    }
    secrets.add(value)
    secrets.add(JSON.stringify(value).slice(1, -1))
    secrets.add(encodeURIComponent(value))
  }
  // Longest first, so a secret that contains another is replaced whole. Leviton does not care
  // about the case of the email, so neither does the match.
  const alternatives = [...secrets].sort((a, b) => b.length - a.length).map(secret => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  secretPattern = alternatives.length > 0 ? new RegExp(alternatives.join('|'), 'gi') : null
}

/**
 * Replaces every registered secret in `text`.
 * @param {string} text
 * @returns {string}
 */
export function scrub(text) {
  return secretPattern ? text.replace(secretPattern, REDACTED) : text
}

/**
 * A stable alias for an id: the first id seen becomes id-1, the next id-2, and so on.
 * @param {string | number} id
 * @returns {string}
 */
export function alias(id) {
  const key = String(id)
  let name = aliases.get(key)
  if (name === undefined) {
    name = `id-${aliases.size + 1}`
    aliases.set(key, name)
  }
  return name
}

/**
 * Describes a value from Leviton without personal data. Fields on the allowlist keep their value,
 * id fields get an alias, and every other field keeps only its type.
 * @param {unknown} value
 * @param {string} [key]  the field name that holds `value`
 * @param {number} [depth]
 * @returns {unknown}
 */
export function describe(value, key = '', depth = 0) {
  if (value === null || value === undefined) {
    return value
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) {
      return `<array of ${value.length}>`
    }
    const items = value.slice(0, MAX_ITEMS).map(item => describe(item, key, depth + 1))
    return value.length > MAX_ITEMS ? [...items, `<${value.length - MAX_ITEMS} more>`] : items
  }
  if (isRecord(value)) {
    if (depth >= MAX_DEPTH) {
      return '<object>'
    }
    return Object.fromEntries(Object.entries(value).map(([field, inner]) => [safeKey(field), describe(inner, field, depth + 1)]))
  }
  if (ID_FIELD.test(key) && (typeof value === 'string' || typeof value === 'number')) {
    return alias(value)
  }
  if (SAFE_FIELDS.has(key) && (typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && looksSafe(key, value)))) {
    return value
  }
  return `<${typeof value}>`
}

/**
 * A field name as it is, or an alias when it does not look like a field name.
 * @param {string} key
 * @returns {string}
 */
function safeKey(key) {
  if (FIELD_NAME.test(key)) {
    return key
  }
  let name = keyAliases.get(key)
  if (name === undefined) {
    name = `key-${keyAliases.size + 1}`
    keyAliases.set(key, name)
  }
  return name
}

/**
 * True when a text value of an allowlisted field has the shape that field's values have.
 * @param {string} field
 * @param {string} value
 * @returns {boolean}
 */
function looksSafe(field, value) {
  if (TIMESTAMP_FIELDS.has(field)) {
    return TIMESTAMP.test(value)
  }
  if (VERSION_FIELDS.has(field)) {
    return VERSION.test(value)
  }
  return WORD.test(value)
}

/**
 * The value of one allowlisted field of a record, or undefined when the field is not allowlisted.
 * @param {Record<string, unknown>} record
 * @param {string} field
 * @returns {unknown}
 */
export function safeField(record, field) {
  return SAFE_FIELDS.has(field) ? describe(record[field], field) : undefined
}
