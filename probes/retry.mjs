#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Retry probe: after a request to My Leviton fails, does a retry do better on the same kept-alive
 * connection or on a new one, right away or after a short wait?
 *
 * No sign-in. Every interval it sends `GET /api/` on one kept-alive connection. A healthy app
 * answers 404 there. When the answer is a 5xx or a network error, it retries four times: on the
 * same connection and on a new one, right away and again after 500 ms. The order of "same" and
 * "new" is random for each failure, so neither one always goes first.
 */

import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { COMMON_OPTIONS, formatDuration, parseCommandLine, parseDuration, run, sleep, stopSignal } from './lib/cli.mjs'
import { request } from './lib/http.mjs'
import { display, isRecord, merged, numberOf, stringOf } from './lib/json.mjs'
import { serviceFor } from './lib/leviton.mjs'
import { openRecorder, readRecords, say } from './lib/output.mjs'
import { rate, table } from './lib/report.mjs'

const USAGE = `
Retry probe: after a failed request, does a retry do better on the same connection or on a new
one, right away or after 500 ms? No sign-in.

Usage:
  node probes/retry.mjs [--duration 6h] [--interval 2s]

It learns something only when a request fails, so run it long enough to catch some failures.

Options:
  --duration <time>  How long to run (default 6h). Ctrl-C stops early and still writes the report.
  --interval <time>  Time between checks (default 2s).`

const RETRY_DELAYS_MS = [0, 500]
const SAMPLE_EVERY = 300
const STATUS_LINE_MS = 300_000
/** The four kinds of retry, as `same0`, `new0`, `same500` and `new500`. */
const KINDS = RETRY_DELAYS_MS.flatMap(delayMs => [`same${delayMs}`, `new${delayMs}`])

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: {
      ...COMMON_OPTIONS,
      duration: { type: 'string', default: '6h' },
      interval: { type: 'string', default: '2s' },
    },
  }))
  const service = serviceFor(values['base-url'])
  const durationMs = parseDuration(values.duration, 'duration')
  const intervalMs = parseDuration(values.interval, 'interval')
  const out = openRecorder('retry', values.out)
  const stop = stopSignal()
  const target = `${service.base}/api/`
  const keepAlive = new (service.base.startsWith('http:') ? http.Agent : https.Agent)({ keepAlive: true, maxSockets: 1 })
  /** @param {import('./lib/http.mjs').HttpResult} res */
  const failed = res => Boolean(res.error) || res.status >= 500

  out.record({ check: 'meta', startedAt: new Date().toISOString(), plannedSec: Math.round(durationMs / 1000), intervalMs, service: service.base, node: process.version, os: process.platform })
  say(`Checking ${target} every ${formatDuration(intervalMs)} for ${formatDuration(durationMs)}. A healthy app answers 404. Ctrl-C stops early and still writes the report.`)

  let checks = 0
  let failures = 0
  let lastStatus = Date.now()
  const endAt = Date.now() + durationMs
  try {
    while (!stop.aborted && Date.now() < endAt) {
      const started = Date.now()
      const first = await request(target, { agent: keepAlive })
      checks++
      if (failed(first)) {
        failures++
        const order = Math.random() < 0.5 ? ['same', 'new'] : ['new', 'same']
        /** @type {Record<string, Record<string, unknown>>} */
        const retries = {}
        for (const delayMs of RETRY_DELAYS_MS) {
          await sleep(delayMs)
          for (const kind of order) {
            const res = await request(target, { agent: kind === 'same' ? keepAlive : false })
            retries[`${kind}${delayMs}`] = {
              ok: !failed(res),
              status: res.status,
              ...(res.error ? { error: res.error } : {}),
              server: res.headers.server ?? '',
              ms: res.ms,
              ...(kind === 'same' ? { sameSocket: res.reused && res.localPort === first.localPort } : {}),
            }
          }
        }
        out.record({ check: 'failure', first: { status: first.status, ...(first.error ? { error: first.error } : {}), server: first.headers.server ?? '', ms: first.ms }, order, retries })
        say(`${new Date().toISOString()} ${first.status || first.error}: ${KINDS.map(kind => `${kind}=${display(retries[kind]?.status || retries[kind]?.error)}`).join(' ')}`)
      } else if (checks % SAMPLE_EVERY === 0) {
        out.record({ check: 'sample', status: first.status, ms: first.ms, reused: first.reused })
      }
      if (Date.now() - lastStatus >= STATUS_LINE_MS) {
        lastStatus = Date.now()
        say(`${new Date().toISOString()} ${checks} checks, ${failures} failures`)
      }
      await sleep(Math.min(intervalMs - (Date.now() - started), endAt - Date.now()), stop)
    }
  } finally {
    keepAlive.destroy()
    out.record({ check: 'meta', endedAt: new Date().toISOString(), checks, failures })
    out.report(buildReport(readRecords(out.file), path.basename(out.file)))
    say(`\nRecords: ${out.file}\nReport:  ${out.reportFile}`)
  }
  return 0
})

/**
 * @param {Record<string, unknown>[]} rows
 * @param {string} recordsName
 * @returns {string[]}
 */
function buildReport(rows, recordsName) {
  const meta = merged(rows.filter(row => row.check === 'meta'))
  const failures = rows.filter(row => row.check === 'failure')
  const checks = numberOf(meta.checks) ?? 0
  /** @type {Record<string, { ok: number, total: number }>} */
  const tallies = Object.fromEntries(KINDS.map(kind => [kind, { ok: 0, total: 0 }]))
  let sameAttempts = 0
  let sameConfirmed = 0
  for (const row of failures) {
    const retries = isRecord(row.retries) ? row.retries : {}
    for (const kind of KINDS) {
      const result = retries[kind]
      const tallyFor = tallies[kind]
      if (!isRecord(result) || !tallyFor) {
        continue
      }
      tallyFor.total++
      if (result.ok === true) {
        tallyFor.ok++
      }
      if (kind.startsWith('same')) {
        sameAttempts++
        if (result.sameSocket === true) {
          sameConfirmed++
        }
      }
    }
  }
  const recovered = failures.filter(row => isRecord(row.retries) && Object.values(row.retries).some(result => isRecord(result) && result.ok === true)).length
  const label = (/** @type {string} */ kind) => `${kind.startsWith('same') ? 'Same connection' : 'New connection'}, ${kind.endsWith('500') ? 'after 500 ms' : 'right away'}`
  const lines = ['# My Leviton retry report', '']
  lines.push(`Period: ${stringOf(meta.startedAt) ?? ''} to ${stringOf(meta.endedAt) ?? ''}. All times are UTC.`, '')
  lines.push(`Method: every ${numberOf(meta.intervalMs) ?? 2000} ms, one \`GET /api/\` without signing in, on one kept-alive connection to ${stringOf(meta.service) ?? 'the service'}. A healthy app answers 404. After a 5xx or a network error, four retries: on the same connection and on a new one, right away and after 500 ms, in random order.`, '')
  lines.push(`- Checks: ${checks}. Failures that started retries: ${failures.length}.`)
  lines.push(`- Failures that at least one of the four retries recovered: ${recovered} of ${failures.length}.`)
  lines.push(`- Retries on the same connection that really reused the failed connection: ${sameConfirmed} of ${sameAttempts}.`, '')
  lines.push(...table(['Retry', 'Succeeded', 'Rate'], KINDS.map(kind => {
    const counts = tallies[kind] ?? { ok: 0, total: 0 }
    return [label(kind), `${counts.ok}/${counts.total}`, rate(counts.ok, counts.total)]
  })), '')
  if (failures.length === 0) {
    lines.push('No request failed during the run, so it says nothing about retries. Run it again for longer.', '')
  }
  lines.push(`Records: ${recordsName}.`)
  return lines
}
