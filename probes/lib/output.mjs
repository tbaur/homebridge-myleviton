// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Where a probe's results go: one JSON Lines file with a record per check, and at the end a
 * Markdown report next to it. Everything passes through the redactor on the way out, and the
 * files are readable by the current user only.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRecord, parseJson } from './json.mjs'
import { scrub } from './redact.mjs'

/** probes/output, which git ignores. */
const DEFAULT_DIR = fileURLToPath(new URL('../output/', import.meta.url))

/**
 * Prints a line on stdout, without secrets.
 * @param {string} line
 */
export function say(line) {
  process.stdout.write(`${scrub(line)}\n`)
}

/**
 * The output folder: --out, else PROBES_OUTPUT_DIR, else probes/output.
 * @param {string | undefined} flag
 * @returns {string}
 */
export function outputDir(flag) {
  return path.resolve(flag ?? (process.env.PROBES_OUTPUT_DIR || DEFAULT_DIR))
}

/**
 * A timestamp that is safe in a file name.
 * @param {Date} [date]
 * @returns {string}
 */
export function fileStamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-')
}

/**
 * @typedef {object} Recorder
 * @property {string} file  the JSON Lines file
 * @property {string} reportFile  the Markdown report, written by `report`
 * @property {(row: Record<string, unknown>) => void} record  appends one record with a timestamp
 * @property {(lines: string[]) => void} report  writes the report
 */

/**
 * Creates the output files for one run of `probe`.
 * @param {string} probe
 * @param {string | undefined} dirFlag  --out
 * @returns {Recorder}
 */
export function openRecorder(probe, dirFlag) {
  const dir = outputDir(dirFlag)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const base = path.join(dir, `${probe}-${fileStamp()}`)
  const file = `${base}.jsonl`
  const reportFile = `${base}-report.md`
  fs.writeFileSync(file, '', { mode: 0o600 })
  return {
    file,
    reportFile,
    record(row) {
      fs.appendFileSync(file, `${scrub(JSON.stringify({ ts: new Date().toISOString(), ...row }))}\n`)
    },
    report(lines) {
      writeReport(reportFile, lines)
    },
  }
}

/**
 * Writes a Markdown report, without secrets.
 * @param {string} file
 * @param {string[]} lines
 */
export function writeReport(file, lines) {
  fs.writeFileSync(file, `${scrub(lines.join('\n')).trimEnd()}\n`, { mode: 0o600 })
}

/**
 * The report file that belongs to a records file.
 * @param {string} recordsFile
 * @returns {string}
 */
export function reportFileFor(recordsFile) {
  return recordsFile.replace(/\.jsonl$/, '') + '-report.md'
}

/**
 * Reads the records of a JSON Lines file. Lines that are not JSON objects are skipped.
 * @param {string} file
 * @returns {Record<string, unknown>[]}
 */
export function readRecords(file) {
  /** @type {Record<string, unknown>[]} */
  const rows = []
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const row = line ? parseJson(line) : undefined
    if (isRecord(row)) {
      rows.push(row)
    }
  }
  return rows
}
