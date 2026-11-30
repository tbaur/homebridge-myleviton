// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Command-line handling shared by the probes: options, durations, help text, stopping on Ctrl-C,
 * and the exit codes.
 *
 * Exit codes: 0 done, 1 the probe failed or found a problem, 2 the command line was wrong,
 * 130 stopped with Ctrl-C at a prompt or a second Ctrl-C.
 */

import { setTimeout as delay } from 'node:timers/promises'
import { scrub } from './redact.mjs'

/** Options every probe accepts. */
export const COMMON_OPTIONS = /** @type {const} */ ({
  'base-url': { type: 'string' },
  out: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
})

const COMMON_USAGE = `Common options:
  --base-url <url>  The service to probe: https://my.leviton.com (the default, or LEVITON_BASE_URL),
                    or a local test server such as http://127.0.0.1:8080. No other host is accepted.
  --out <dir>       Folder for the output files (default probes/output, or PROBES_OUTPUT_DIR).
  -h, --help        Show this help.`

/** A mistake in how the probe was started. It is printed with a hint, and the exit code is 2. */
export class UsageError extends Error {}

/**
 * Parses the command line. Prints the usage for --help, and turns a bad option into a UsageError.
 * @template T
 * @param {string} usage  the probe's own usage text
 * @param {() => T} parse  calls util.parseArgs with the probe's options
 * @param {boolean} [common]  add the common options to the usage text (default true)
 * @returns {T}
 */
export function parseCommandLine(usage, parse, common = true) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${usage.trim()}\n${common ? `\n${COMMON_USAGE}\n` : ''}`)
    process.exit(0)
  }
  try {
    return parse()
  } catch (error) {
    if (error instanceof TypeError && 'code' in error && typeof error.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS')) {
      throw new UsageError(error.message)
    }
    throw error
  }
}

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/
const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }

/**
 * Parses a duration such as 500ms, 90s, 15m or 6h into milliseconds.
 * @param {string} text
 * @param {string} option  the option name, for the error message
 * @returns {number}
 */
export function parseDuration(text, option) {
  const match = DURATION.exec(text.trim())
  const unit = /** @type {keyof typeof UNIT_MS | undefined} */ (match?.[2])
  const ms = match && unit ? Math.round(Number(match[1]) * UNIT_MS[unit]) : 0
  if (!(ms >= 1)) {
    throw new UsageError(`--${option} must be a duration of at least 1ms, such as 500ms, 90s, 15m or 6h, not "${text}".`)
  }
  return ms
}

/**
 * A duration for people to read: 6h, 15m, 90s or 500ms.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (ms >= 3_600_000 && ms % 360_000 === 0) {
    return `${ms / 3_600_000}h`
  }
  if (ms >= 60_000 && ms % 6000 === 0) {
    return `${ms / 60_000}m`
  }
  if (ms >= 1000) {
    return `${Math.round(ms / 100) / 10}s`
  }
  return `${ms}ms`
}

/**
 * Waits for `ms`, or less if `signal` aborts first. Never rejects.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export async function sleep(ms, signal) {
  if (signal?.aborted) {
    return
  }
  try {
    await delay(Math.max(0, ms), undefined, { signal })
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) {
      throw error
    }
  }
}

/**
 * An AbortSignal that aborts on the first Ctrl-C, SIGTERM or SIGHUP (a closed terminal), so a
 * long probe can stop and still write its report. A second Ctrl-C quits at once; cleanup that
 * must happen even then belongs in a process 'exit' handler, which still runs.
 * @returns {AbortSignal}
 */
export function stopSignal() {
  const controller = new AbortController()
  const onSignal = () => {
    if (controller.signal.aborted) {
      process.stderr.write('Quitting now, without the report.\n')
      process.exit(130)
    }
    process.stderr.write('\nStopping once the checks in progress finish, which can take up to 45 seconds. The report is written next. Press Ctrl-C again to quit at once, without the report.\n')
    controller.abort()
  }
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    process.on(signal, onSignal)
  }
  return controller.signal
}

/**
 * Runs a probe's main function and exits with its code. A UsageError exits with 2 and any other
 * error with 1. Messages pass through the redactor first.
 * @param {() => Promise<number>} main  resolves to the exit code
 */
export function run(main) {
  main().then(
    code => process.exit(code),
    error => {
      if (error instanceof UsageError) {
        process.stderr.write(`${scrub(error.message)}\nRun with --help for the options.\n`)
        process.exit(2)
      }
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
      process.stderr.write(`Failed: ${scrub(text)}\n`)
      process.exit(1)
    },
  )
}
