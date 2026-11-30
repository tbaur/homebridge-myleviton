// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Small helpers for the Markdown reports: percentiles, rates, tables and failure windows.
 */

import { display } from './json.mjs'

/**
 * The nearest-rank percentile of `values`, or undefined for an empty list.
 * @param {number[]} values
 * @param {number} p  0 to 100
 * @returns {number | undefined}
 */
export function percentile(values, p) {
  if (values.length === 0) {
    return undefined
  }
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[rank]
}

/**
 * A success rate such as 99.03%, or n/a when nothing was tried.
 * @param {number} ok
 * @param {number} total
 * @returns {string}
 */
export function rate(ok, total) {
  return total === 0 ? 'n/a' : `${((100 * ok) / total).toFixed(2)}%`
}

/**
 * Counts items by key, most common first, as "key xN" text.
 * @param {string[]} keys
 * @returns {string}
 */
export function tally(keys) {
  /** @type {Map<string, number>} */
  const counts = new Map()
  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([key, n]) => `${key} x${n}`).join(', ')
}

/**
 * A value made safe for one Markdown table cell: on one line, cut to `max` characters, with
 * backslashes and pipes escaped. It is cut before escaping, so a cut cannot split an escape.
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function cell(value, max = 200) {
  return display(value).replace(/\s+/g, ' ').trim().slice(0, max).replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
}

/**
 * A Markdown table.
 * @param {string[]} header
 * @param {unknown[][]} rows
 * @returns {string[]}
 */
export function table(header, rows) {
  return [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
    ...rows.map(row => `| ${row.map(value => cell(value)).join(' | ')} |`),
  ]
}

/**
 * @typedef {object} Window
 * @property {string} start  YYYY-MM-DDTHH:MM, UTC
 * @property {string} end
 * @property {number} minutes  minutes in the window that had a failure
 */

/**
 * Groups minutes (YYYY-MM-DDTHH:MM, UTC) into windows. Minutes up to `gapMinutes` apart join the
 * same window.
 * @param {Iterable<string>} minutes
 * @param {number} [gapMinutes]
 * @returns {Window[]}
 */
export function failureWindows(minutes, gapMinutes = 2) {
  /** @type {Window[]} */
  const windows = []
  for (const minute of [...new Set(minutes)].sort()) {
    const last = windows[windows.length - 1]
    if (last && Date.parse(`${minute}:00Z`) - Date.parse(`${last.end}:00Z`) <= gapMinutes * 60_000) {
      last.end = minute
      last.minutes++
    } else {
      windows.push({ start: minute, end: minute, minutes: 1 })
    }
  }
  return windows
}

/**
 * The minute of an ISO timestamp: YYYY-MM-DDTHH:MM.
 * @param {string} ts
 * @returns {string}
 */
export function minuteOf(ts) {
  return ts.slice(0, 16)
}
