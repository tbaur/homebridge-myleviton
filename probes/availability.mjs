#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Availability probe: can this network reach the My Leviton cloud, minute by minute, over hours?
 *
 * Every interval it makes one REST read, opens and closes one WebSocket session, and requests a
 * control URL that has nothing to do with Leviton, so that a failure of this network can be told
 * apart from a failure at Leviton. It also keeps one WebSocket session open all the time and records each time the
 * server drops it. Each HTTPS request uses a new connection and nothing is retried.
 *
 * Read-only. It signs in once. If Leviton stops accepting the token, it signs in again at most
 * every 15 minutes and at most 10 times in a run. A refused sign-in stops it at once, so that
 * repeated attempts cannot lock the account. A sign-in that fails for any other reason is tried
 * again after 1 minute, then less often, up to every 15 minutes.
 */

import path from 'node:path'
import { parseArgs } from 'node:util'
import { COMMON_OPTIONS, UsageError, formatDuration, parseCommandLine, parseDuration, run, sleep, stopSignal } from './lib/cli.mjs'
import { readCredentials } from './lib/credentials.mjs'
import { isSuccess, request, summarize } from './lib/http.mjs'
import { display, merged, numberOf, stringOf } from './lib/json.mjs'
import { apiGet, isRefusedSignIn, serviceFor, signIn } from './lib/leviton.mjs'
import { openRecorder, readRecords, reportFileFor, say, writeReport } from './lib/output.mjs'
import { cell, failureWindows, minuteOf, percentile, rate, table, tally } from './lib/report.mjs'
import { openSocket } from './lib/socket.mjs'

const DEFAULT_CONTROL_URL = 'https://www.google.com/generate_204'
const LONG_SESSION_RETRY_MS = 30_000
/** After Leviton refuses the token, the next sign-in waits until this long after the last one. */
const SIGN_IN_GAP_MS = 15 * 60_000
/** Each sign-in creates a token on the account, so a run stops after this many. */
const MAX_SIGN_INS = 10
/** After a sign-in fails with a 5xx or a network error: 1 minute, doubling up to 15 minutes. */
const SIGN_IN_RETRY_MIN_MS = 60_000
const SIGN_IN_RETRY_MAX_MS = 15 * 60_000
/** The checks against Leviton, in report order. */
const LEVITON_CHECKS = ['rest', 'ws-handshake', 'login', 'ws-long-open']

const USAGE = `
Availability probe: can this network reach the My Leviton cloud, minute by minute?

Usage:
  node probes/availability.mjs [--duration 24h] [--interval 60s] [--control-url <url>|none]
  node probes/availability.mjs --report <records.jsonl>

Every interval: one REST read, one WebSocket session opened and closed, and one request to a
control URL that is not Leviton's. One more WebSocket session stays open all the time. Read-only.

Options:
  --duration <time>     How long to run (default 24h). Ctrl-C stops early and still writes the report.
  --interval <time>     Time between rounds (default 60s).
  --control-url <url>   An http or https URL on another service, to tell a local network failure
                        apart (default ${DEFAULT_CONTROL_URL}). "none" skips it. The
                        records name a custom URL only as "custom".
  --report <file>       Rebuild the report from an earlier run's .jsonl file, then exit.`

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: {
      ...COMMON_OPTIONS,
      duration: { type: 'string', default: '24h' },
      interval: { type: 'string', default: '60s' },
      'control-url': { type: 'string', default: DEFAULT_CONTROL_URL },
      report: { type: 'string' },
    },
  }))

  if (values.report !== undefined) {
    const file = path.resolve(values.report)
    const reportFile = reportFileFor(file)
    writeReport(reportFile, buildReport(readRecords(file), path.basename(file)))
    say(`Report: ${reportFile}`)
    return 0
  }

  const service = serviceFor(values['base-url'])
  const durationMs = parseDuration(values.duration, 'duration')
  const intervalMs = parseDuration(values.interval, 'interval')
  const controlUrl = values['control-url'] === 'none' ? null : values['control-url']
  if (controlUrl !== null && !/^https?:$/.test(URL.parse(controlUrl)?.protocol ?? '')) {
    throw new UsageError(`--control-url must be an http or https URL, or "none", not "${controlUrl}".`)
  }

  const { email, password } = await readCredentials()
  const out = openRecorder('availability', values.out)
  const stop = stopSignal()

  /**
   * Records a row and prints one line about it.
   * @param {Record<string, unknown> & { check: string }} row
   */
  const note = row => {
    out.record(row)
    if (row.check === 'meta') {
      return
    }
    const tag = row.ok === true ? 'ok  ' : row.ok === false ? 'FAIL' : 'info'
    const status = row.status ? ` ${display(row.status)}` : ''
    const ms = row.ms === undefined ? '' : ` ${display(row.ms)} ms`
    const error = typeof row.error === 'string' ? ` ${row.error}` : ''
    const drop = row.check === 'ws-long-drop' ? ` closed ${display(row.code)} after ${display(row.aliveSec)} s` : ''
    say(`${new Date().toISOString()} ${tag} ${row.check.padEnd(13)}${status}${ms}${error}${drop}`)
  }

  note({
    check: 'meta',
    startedAt: new Date().toISOString(),
    plannedSec: Math.round(durationMs / 1000),
    intervalSec: Math.round(intervalMs / 1000),
    service: service.base,
    // A custom control URL can be a device on the local network, so it is not recorded.
    controlUrl: controlUrl === null || controlUrl === DEFAULT_CONTROL_URL ? controlUrl : 'custom',
    node: process.version,
    os: process.platform,
  })

  /** @type {import('./lib/leviton.mjs').Session | null} */
  let session = null
  /** Why the run had to stop early, if it did. */
  let stopReason = ''
  /** True once Leviton stopped accepting the current token. */
  let tokenRefused = false
  let signIns = 0
  let lastSignInAt = 0
  let nextSignInAt = 0
  let signInRetryMs = SIGN_IN_RETRY_MIN_MS
  /** @type {import('./lib/socket.mjs').SocketSession | null} */
  let longSession = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let longRetry = null

  const signInNow = async () => {
    if (signIns >= MAX_SIGN_INS) {
      stopReason = `Leviton stopped accepting ${MAX_SIGN_INS} tokens in a row. Stopping, so that the account does not collect more tokens.`
      return
    }
    const { res, session: next } = await signIn(service, email, password)
    note({ check: 'login', ok: next !== null, ...summarize(res) })
    if (next) {
      session = next
      tokenRefused = false
      signIns++
      lastSignInAt = Date.now()
      signInRetryMs = SIGN_IN_RETRY_MIN_MS
      return
    }
    if (isRefusedSignIn(res)) {
      stopReason = `Leviton refused the sign-in (HTTP ${res.status}). Stopping, so that repeated attempts cannot lock the account.`
    } else if (res.status >= 200 && res.status < 300) {
      stopReason = "Leviton's sign-in answer had no token. Stopping, because signing in again would not help."
    } else {
      nextSignInAt = Date.now() + signInRetryMs
      say(`Sign-in failed (${res.status ? `HTTP ${res.status}` : res.error ?? 'no answer'}). Trying again in ${formatDuration(signInRetryMs)}.`)
      signInRetryMs = Math.min(signInRetryMs * 2, SIGN_IN_RETRY_MAX_MS)
    }
  }

  const retryLongSessionLater = () => {
    if (!stop.aborted) {
      longRetry = setTimeout(() => {
        longRetry = null
        void openLongSession()
      }, LONG_SESSION_RETRY_MS)
    }
  }

  const openLongSession = async () => {
    if (!session || longSession || longRetry || stop.aborted) {
      return
    }
    const current = openSocket({
      url: service.socket,
      origin: service.origin,
      login: session.login,
      stayOpen: true,
      onClose: info => {
        longSession = null
        if (!info.closedByUs) {
          note({ check: 'ws-long-drop', ok: false, ...info })
          retryLongSessionLater()
        }
      },
    })
    longSession = current
    const opened = await current.opened
    note({ check: 'ws-long-open', ...opened })
    if (!opened.ok) {
      longSession = null
      retryLongSessionLater()
    }
  }

  const closeLongSession = () => {
    if (longRetry) {
      clearTimeout(longRetry)
      longRetry = null
    }
    longSession?.close()
  }

  const round = async () => {
    const control = controlUrl === null
      ? Promise.resolve()
      : request(controlUrl).then(res => note({ check: 'control', ok: res.status >= 200 && res.status < 400, ...summarize(res) }))
    const now = Date.now()
    const due = now >= nextSignInAt && (!tokenRefused || now >= lastSignInAt + SIGN_IN_GAP_MS)
    if ((!session || tokenRefused) && due) {
      await signInNow()
    }
    // A refused token keeps being used until the next sign-in is due: its failures are data too.
    const current = session
    if (current && !stopReason) {
      const rest = apiGet(service, current.token, `/Person/${encodeURIComponent(current.userId)}/residentialPermissions`).then(res => {
        note({ check: 'rest', ok: isSuccess(res), ...summarize(res) })
        if (res.status === 401 && session === current && !tokenRefused) {
          tokenRefused = true
          const at = new Date(Math.max(Date.now(), lastSignInAt + SIGN_IN_GAP_MS))
          say(`Leviton stopped accepting the token. Signing in again at ${at.toISOString()} at the earliest.`)
        }
      })
      const handshake = openSocket({ url: service.socket, origin: service.origin, login: current.login }).opened
        .then(opened => note({ check: 'ws-handshake', ...opened }))
      await Promise.all([rest, handshake])
      void openLongSession()
    }
    await control
  }

  say(`Probing ${service.base} every ${formatDuration(intervalMs)} for ${formatDuration(durationMs)}. Ctrl-C stops early and still writes the report.`)
  const endAt = Date.now() + durationMs
  try {
    while (!stop.aborted && !stopReason && Date.now() < endAt) {
      const started = Date.now()
      await round()
      await sleep(Math.min(intervalMs - (Date.now() - started), endAt - Date.now()), stop)
    }
  } finally {
    closeLongSession()
    if (stopReason) {
      say(stopReason)
    }
    note({ check: 'meta', endedAt: new Date().toISOString(), ...(stopReason ? { stopReason } : {}) })
    out.report(buildReport(readRecords(out.file), path.basename(out.file)))
    say(`\nRecords: ${out.file}\nReport:  ${out.reportFile}`)
  }
  return stopReason ? 1 : 0
})

/**
 * @typedef {Record<string, unknown>} Row
 */

/**
 * Builds the Markdown report from a run's records.
 * @param {Row[]} rows
 * @param {string} recordsName  the records file name, for the last line
 * @returns {string[]}
 */
function buildReport(rows, recordsName) {
  const check = (/** @type {Row} */ row) => stringOf(row.check) ?? ''
  const ts = (/** @type {Row} */ row) => stringOf(row.ts) ?? ''
  const meta = merged(rows.filter(row => check(row) === 'meta'))
  const attempts = rows.filter(row => [...LEVITON_CHECKS, 'control'].includes(check(row)))
  const first = ts(rows[0] ?? {})
  const last = ts(rows[rows.length - 1] ?? {})
  const hours = first && last ? ((Date.parse(last) - Date.parse(first)) / 3_600_000).toFixed(1) : '0'
  const intervalSec = numberOf(meta.intervalSec) ?? 60
  const control = stringOf(meta.controlUrl)
  const lines = ['# My Leviton cloud availability report', '']

  lines.push(`Period: ${first} to ${last}, ${hours} hours. All times are UTC.`, '')
  lines.push(`Method: every ${intervalSec === 1 ? 'second' : `${intervalSec} seconds`}, a script made one read-only REST request (\`GET /api/Person/{id}/residentialPermissions\`) and opened one new WebSocket session (upgrade, challenge, ready, close) to ${stringOf(meta.service) ?? 'My Leviton'}.${control ? ` As a control for the local internet connection, it also requested ${control === 'custom' ? 'a URL on another service' : control}.` : ''} One more WebSocket session stayed open, and each time the server dropped it was recorded. Each request used a new connection. Nothing was retried, and no device was changed.`, '')

  lines.push('## Summary', '')
  /** @type {unknown[][]} */
  const summaryRows = []
  for (const name of [...LEVITON_CHECKS, 'control']) {
    const these = attempts.filter(row => check(row) === name)
    if (these.length === 0) {
      continue
    }
    const failed = these.filter(row => row.ok !== true)
    const ms = these.filter(row => row.ok === true).map(row => numberOf(row.ms) ?? 0)
    summaryRows.push([name, these.length, failed.length, rate(these.length - failed.length, these.length), percentile(ms, 50), percentile(ms, 95), ms.length ? Math.max(...ms) : undefined, tally(failed.map(failureLabel)) || 'none'])
  }
  lines.push(...table(['Check', 'Attempts', 'Failed', 'Success rate', 'p50 ms', 'p95 ms', 'Max ms', 'Failures'], summaryRows), '')

  const drops = rows.filter(row => check(row) === 'ws-long-drop')
  if (drops.length > 0) {
    const alive = drops.map(row => numberOf(row.aliveSec) ?? 0)
    lines.push('## Long WebSocket session', '')
    lines.push(`The open session was dropped ${drops.length} times without the script closing it. Median session length ${percentile(alive, 50)} s, shortest ${Math.min(...alive)} s. Close codes: ${tally(drops.map(row => display(row.code)))}. Code 1006 means the connection ended without a WebSocket close frame from the server.`, '')
    const answered = drops.filter(row => (numberOf(row.pingsSent) ?? 0) > 0 && row.pongs === row.pingsSent).length
    const early = drops.filter(row => row.pingsSent === 0).length
    lines.push(`The script pings every 30 seconds. In ${answered} of ${drops.length} drops, the server had answered every ping until the drop, so the connection was alive and responsive just before it ended. ${early} drops came before the first ping.`, '')
    lines.push(...table(
      ['Dropped at', 'Server IP', 'Session s', 'Pings', 'Pongs', 'Last pong s before', 'Last frame s before'],
      drops.map(row => [ts(row), row.ip, row.aliveSec, row.pingsSent, row.pongs, row.lastPongSecAgo, row.lastFrameSecAgo]),
    ), '')
  }

  const levitonFailures = attempts.filter(row => check(row) !== 'control' && row.ok !== true)
  const failMinutes = new Set(levitonFailures.map(row => minuteOf(ts(row))))
  if (control) {
    const controlMinutes = new Set(attempts.filter(row => check(row) === 'control' && row.ok !== true).map(row => minuteOf(ts(row))))
    const both = [...failMinutes].filter(minute => controlMinutes.has(minute)).length
    lines.push('## Control', '')
    lines.push(`The control request failed in ${controlMinutes.size} minutes. Leviton checks failed in ${failMinutes.size} minutes, and ${both} of those also had a control failure. In the other ${failMinutes.size - both} minutes, the local internet connection was working when Leviton failed.`, '')
  }

  lines.push('## Hourly results', '')
  /** @type {Map<string, Record<string, [number, number]>>} */
  const byHour = new Map()
  for (const row of attempts) {
    const name = check(row)
    if (!['rest', 'ws-handshake', 'control'].includes(name)) {
      continue
    }
    const hour = `${ts(row).slice(0, 13)}:00`
    const counts = byHour.get(hour) ?? { rest: [0, 0], 'ws-handshake': [0, 0], control: [0, 0] }
    const pair = counts[name] ?? [0, 0]
    pair[1]++
    if (row.ok === true) {
      pair[0]++
    }
    counts[name] = pair
    byHour.set(hour, counts)
  }
  const fraction = (/** @type {[number, number] | undefined} */ pair) => {
    const [ok, total] = pair ?? [0, 0]
    return ok < total ? `**${ok}/${total}**` : `${ok}/${total}`
  }
  lines.push(...table(
    ['Hour', 'REST ok/total', 'WebSocket ok/total', ...(control ? ['Control ok/total'] : [])],
    [...byHour].map(([hour, counts]) => [hour, fraction(counts.rest), fraction(counts['ws-handshake']), ...(control ? [fraction(counts.control)] : [])]),
  ), '')

  lines.push('## Failure windows', '', 'Runs of minutes in which at least one Leviton check failed. Minutes up to two apart count as one window.', '')
  const windows = failureWindows(failMinutes)
  if (windows.length === 0) {
    lines.push('None.', '')
  } else {
    lines.push(...table(['Start', 'End', 'Minutes with failures'], windows.map(w => [w.start, w.end, w.minutes])), '')
  }

  lines.push('## Every Leviton failure', '', 'Server IP is the address that the host name resolved to for that attempt. The headers and the error body come from the error response, when one arrived. Of the body, only its error code or page title is kept.', '')
  if (levitonFailures.length === 0) {
    lines.push('None.', '')
  } else {
    lines.push(...table(
      ['Time', 'Check', 'Result', 'ms', 'Server IP', 'Headers', 'Error body'],
      levitonFailures.map(row => [ts(row), check(row), failureLabel(row), row.ms, row.ip, headerText(row.headers), cell(row.errorBody)]),
    ), '')
  }
  lines.push(`Records: ${recordsName}, one JSON object per attempt.`)
  return lines
}

/**
 * HTTP 502, or the network error.
 * @param {Record<string, unknown>} row
 * @returns {string}
 */
function failureLabel(row) {
  const status = numberOf(row.status)
  if (status && status !== 101 && status !== 200) {
    return `HTTP ${status}`
  }
  return stringOf(row.error) ?? 'failed'
}

/**
 * The headers that show which layer answered.
 * @param {unknown} headers
 * @returns {string}
 */
function headerText(headers) {
  if (typeof headers !== 'object' || headers === null) {
    return ''
  }
  return Object.entries(headers)
    .filter(([name]) => /^(server|via|date|x-amzn)/i.test(name))
    .map(([name, value]) => `${name}: ${display(value)}`)
    .join('; ')
}
