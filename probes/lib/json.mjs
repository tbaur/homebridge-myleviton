// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Helpers for JSON that comes from outside the probe: Leviton's answers and earlier output files.
 * Such data starts as `unknown` and is narrowed with these checks before use.
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parses JSON text. Returns undefined when the text is not JSON.
 * @param {string} text
 * @returns {unknown}
 */
export function parseJson(text) {
  try {
    return /** @type {unknown} */ (JSON.parse(text))
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }
    throw error
  }
}

/**
 * The sorted keys of an object, or null for anything else.
 * @param {unknown} value
 * @returns {string[] | null}
 */
export function keysOf(value) {
  return isRecord(value) ? Object.keys(value).sort() : null
}

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
export function numberOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function stringOf(value) {
  return typeof value === 'string' ? value : undefined
}

/**
 * An id as a string, for ids Leviton sends as numbers or strings.
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function idOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * A value as text for a person to read: strings as they are, other primitives with String(),
 * objects as JSON, and nothing for null or undefined.
 * @param {unknown} value
 * @returns {string}
 */
export function display(value) {
  if (value === null || value === undefined) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  return JSON.stringify(value) ?? ''
}

/**
 * All records merged into one, later fields winning. Used for the meta records of a run.
 * @param {Record<string, unknown>[]} rows
 * @returns {Record<string, unknown>}
 */
export function merged(rows) {
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const row of rows) {
    Object.assign(out, row)
  }
  return out
}

/**
 * The message of an error, or the value itself as text.
 * @param {unknown} error
 * @returns {string}
 */
export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
