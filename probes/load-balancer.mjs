#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Load balancer probe: when requests to My Leviton fail, is it the load balancer, and do all of
 * its addresses fail at the same moment?
 *
 * No sign-in. Each round sends `GET /api/` on a new connection to every address the host name
 * resolves to, all at once. The app has no method at that path, so a healthy app answers with a
 * 404 JSON error. A 502 or 504 with `server: awselb/2.0` was written by the AWS load balancer.
 * Every fifth round also requests `/`, which the load balancer answers itself with a redirect: if
 * `/` keeps working while `/api/` fails, the load balancer is up and the app behind it is not.
 * Every tenth round opens a WebSocket to one address and waits for the challenge.
 */

import dns from 'node:dns/promises'
import net from 'node:net'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { COMMON_OPTIONS, formatDuration, parseCommandLine, parseDuration, run, sleep, stopSignal } from './lib/cli.mjs'
import { errorSummary, request } from './lib/http.mjs'
import { display, isRecord, merged, messageOf, numberOf, stringOf } from './lib/json.mjs'
import { serviceFor } from './lib/leviton.mjs'
import { openRecorder, readRecords, say } from './lib/output.mjs'
import { cell, failureWindows, minuteOf, percentile, rate, table } from './lib/report.mjs'
import { openSocket } from './lib/socket.mjs'

const USAGE = `
Load balancer probe: are failures coming from Leviton's load balancer, and do all of its
addresses fail together? No sign-in.

Usage:
  node probes/load-balancer.mjs [--duration 20m] [--interval 500ms]

Each round sends GET /api/ to every address of the host at once. A healthy app answers 404.
Every fifth round also requests /, which the load balancer answers itself, and every tenth
round checks a WebSocket upgrade.

Options:
  --duration <time>  How long to run (default 20m). Ctrl-C stops early and still writes the report.
  --interval <time>  Time between rounds (default 500ms).`

const DNS_REFRESH_MS = 20_000
const STATUS_LINE_MS = 30_000
const ROOT_EVERY = 5
const SOCKET_EVERY = 10
const MAX_FAILURE_ROWS = 300

/** @typedef {'ok' | 'lb-502' | 'lb-504' | 'lb-other' | 'unexpected' | 'network'} Outcome */

/**
 * @typedef {object} Counts  per address and minute
 * @property {number} api
 * @property {number} apiFailed
 * @property {number} root
 * @property {number} rootFailed
 * @property {number} ws
 * @property {number} wsFailed
 */

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: {
      ...COMMON_OPTIONS,
      duration: { type: 'string', default: '20m' },
      interval: { type: 'string', default: '500ms' },
    },
  }))
  const service = serviceFor(values['base-url'])
  const durationMs = parseDuration(values.duration, 'duration')
  const intervalMs = parseDuration(values.interval, 'interval')
  const out = openRecorder('load-balancer', values.out)
  const stop = stopSignal()

  out.record({ check: 'meta', startedAt: new Date().toISOString(), plannedSec: Math.round(durationMs / 1000), intervalMs, service: service.base, node: process.version, os: process.platform })

  /** @type {string[]} */
  let addresses = []
  let lastLookup = 0
  const refreshAddresses = async () => {
    lastLookup = Date.now()
    try {
      const next = await resolve(service.host, service.local)
      if (next.join(',') !== addresses.join(',')) {
        out.record({ check: 'dns', addresses: next })
        say(`${new Date().toISOString()} addresses ${next.join(', ')}`)
      }
      addresses = next
    } catch (error) {
      out.record({ check: 'dns', ok: false, error: messageOf(error) })
      say(`${new Date().toISOString()} DNS lookup failed: ${messageOf(error)}`)
    }
  }

  /** @type {Map<string, Counts>} by address, for the current minute */
  let minuteCounts = new Map()
  let currentMinute = minuteOf(new Date().toISOString())
  const rounds = { total: 0, allFailed: 0, someFailed: 0 }
  const flushMinute = () => {
    if (minuteCounts.size > 0) {
      out.record({ check: 'minute', minute: currentMinute, counts: Object.fromEntries(minuteCounts) })
    }
    minuteCounts = new Map()
  }
  /** @param {string} address */
  const countsFor = address => {
    const minute = minuteOf(new Date().toISOString())
    if (minute !== currentMinute) {
      flushMinute()
      currentMinute = minute
    }
    let counts = minuteCounts.get(address)
    if (!counts) {
      counts = { api: 0, apiFailed: 0, root: 0, rootFailed: 0, ws: 0, wsFailed: 0 }
      minuteCounts.set(address, counts)
    }
    return counts
  }

  /**
   * @param {'api' | 'root'} kind
   * @param {string} address
   */
  const probeHttp = async (kind, address) => {
    const res = await request(`${service.base}${kind === 'api' ? '/api/' : '/'}`, { address })
    const outcome = classify(res.status, res.error, res.headers.server, kind === 'api' ? 404 : 301)
    const counts = countsFor(address)
    counts[kind]++
    if (outcome !== 'ok') {
      counts[kind === 'api' ? 'apiFailed' : 'rootFailed']++
      out.record({ check: kind, ok: false, outcome, address, status: res.status, ms: res.ms, server: res.headers.server ?? '', ...(res.error ? { error: res.error } : {}), errorBody: errorSummary(res.text) })
      say(`${new Date().toISOString()} FAIL ${kind === 'api' ? '/api/' : '/'} ${address} ${res.status || res.error} ${res.ms} ms ${res.headers.server ?? ''}`)
    } else if (kind === 'api') {
      out.record({ check: 'api', ok: true, address, ms: res.ms })
    }
    return outcome
  }

  /** @param {string} address */
  const probeSocket = async address => {
    const opened = await openSocket({ url: service.socket, origin: service.origin, address, timeoutMs: 15_000 }).opened
    const counts = countsFor(address)
    counts.ws++
    if (!opened.ok) {
      counts.wsFailed++
      out.record({ check: 'ws', address, ...opened })
      say(`${new Date().toISOString()} FAIL ws ${address} ${opened.status || ''} ${opened.error ?? ''}`)
    }
  }

  say(`Checking ${service.base} every ${formatDuration(intervalMs)} for ${formatDuration(durationMs)}. Ctrl-C stops early and still writes the report.`)
  const startedAt = Date.now()
  const endAt = startedAt + durationMs
  let lastStatus = Date.now()
  // The WebSocket check can take up to 15 s, so it runs beside the rounds, one at a time.
  /** @type {Promise<void> | null} */
  let socketCheck = null
  try {
    while (!stop.aborted && Date.now() < endAt) {
      const started = Date.now()
      if (addresses.length === 0 || started - lastLookup > DNS_REFRESH_MS) {
        await refreshAddresses()
      }
      if (addresses.length > 0) {
        const round = rounds.total++
        /** @type {Promise<unknown>[]} */
        const extra = []
        if (round % ROOT_EVERY === 0) {
          extra.push(...addresses.map(address => probeHttp('root', address)))
        }
        if (round % SOCKET_EVERY === 0 && socketCheck === null) {
          const address = addresses[(round / SOCKET_EVERY) % addresses.length]
          if (address) {
            socketCheck = probeSocket(address).finally(() => {
              socketCheck = null
            })
          }
        }
        const [outcomes] = await Promise.all([Promise.all(addresses.map(address => probeHttp('api', address))), ...extra])
        const failed = outcomes.filter(outcome => outcome !== 'ok').length
        if (failed === outcomes.length) {
          rounds.allFailed++
        } else if (failed > 0) {
          rounds.someFailed++
        }
      }
      if (Date.now() - lastStatus >= STATUS_LINE_MS) {
        lastStatus = Date.now()
        say(`${new Date().toISOString()} rounds ${rounds.total}: all addresses failed ${rounds.allFailed}, some failed ${rounds.someFailed}`)
      }
      await sleep(Math.min(intervalMs - (Date.now() - started), endAt - Date.now()), stop)
    }
  } finally {
    await socketCheck
    flushMinute()
    out.record({ check: 'meta', endedAt: new Date().toISOString(), rounds, ranSec: Math.round((Date.now() - startedAt) / 1000) })
    out.report(buildReport(readRecords(out.file), path.basename(out.file)))
    say(`\nRecords: ${out.file}\nReport:  ${out.reportFile}`)
  }
  return 0
})

/**
 * The IPv4 addresses of `host`, sorted. Asks DNS directly for the real service, because the
 * load balancer's addresses rotate and the system cache could hide that.
 * @param {string} host
 * @param {boolean} local
 * @returns {Promise<string[]>}
 */
async function resolve(host, local) {
  if (net.isIP(host)) {
    return [host]
  }
  const found = local
    ? (await dns.lookup(host, { all: true, family: 4 })).map(entry => entry.address)
    : await dns.resolve4(host)
  return [...new Set(found)].sort()
}

/**
 * @param {number} status
 * @param {string | undefined} error
 * @param {string | undefined} server  the Server header
 * @param {number} expected  the status a healthy service answers
 * @returns {Outcome}
 */
function classify(status, error, server, expected) {
  if (error) {
    return 'network'
  }
  if (status === expected) {
    return 'ok'
  }
  const loadBalancer = /awselb/i.test(server ?? '')
  if (loadBalancer && status === 502) {
    return 'lb-502'
  }
  if (loadBalancer && status === 504) {
    return 'lb-504'
  }
  return loadBalancer ? 'lb-other' : 'unexpected'
}

/**
 * @param {Record<string, unknown>[]} rows
 * @param {string} recordsName
 * @returns {string[]}
 */
function buildReport(rows, recordsName) {
  const check = (/** @type {Record<string, unknown>} */ row) => stringOf(row.check) ?? ''
  const ts = (/** @type {Record<string, unknown>} */ row) => stringOf(row.ts) ?? ''
  const meta = merged(rows.filter(row => check(row) === 'meta'))
  const roundStats = isRecord(meta.rounds) ? meta.rounds : {}
  const first = ts(rows[0] ?? {})
  const last = ts(rows[rows.length - 1] ?? {})
  const lines = ['# My Leviton load balancer report', '']
  lines.push(`Period: ${first} to ${last}. All times are UTC.`, '')
  const ranSec = numberOf(meta.ranSec) ?? 0
  const roundCount = numberOf(isRecord(meta.rounds) ? meta.rounds.total : undefined) ?? 0
  const pace = roundCount > 0 && ranSec > 0 ? ` A round waits for its slowest answer, so ${roundCount} rounds ran in ${ranSec} s, one every ${Math.round((1000 * ranSec) / roundCount)} ms on average.` : ''
  lines.push(`Method: rounds started every ${numberOf(meta.intervalMs) ?? 500} ms. Each round sent \`GET /api/\` on a new connection to every address of ${stringOf(meta.service) ?? 'the service'}, all at once, without signing in.${pace} The app has no method at that path, so a healthy app answers 404. A 502 or 504 with \`server: awselb/2.0\` comes from the AWS load balancer. Every ${ROOT_EVERY}th round also requested \`/\`, which the load balancer answers itself with a redirect, and every ${SOCKET_EVERY}th round opened a WebSocket to one address and waited for the challenge.`, '')

  const dnsSets = rows.flatMap(row => (check(row) === 'dns' && Array.isArray(row.addresses) ? [row.addresses.map(display).join(', ')] : []))
  lines.push(`Addresses seen: ${[...new Set(dnsSets)].join(' / ') || 'none'}.`, '')

  /** @type {Map<string, { api: number, apiFailed: number, root: number, rootFailed: number, ws: number, wsFailed: number }>} */
  const totals = new Map()
  for (const row of rows.filter(row => check(row) === 'minute')) {
    const counts = isRecord(row.counts) ? Object.entries(row.counts) : []
    for (const [address, value] of counts) {
      const sum = totals.get(address) ?? { api: 0, apiFailed: 0, root: 0, rootFailed: 0, ws: 0, wsFailed: 0 }
      if (isRecord(value)) {
        for (const key of /** @type {const} */ (['api', 'apiFailed', 'root', 'rootFailed', 'ws', 'wsFailed'])) {
          sum[key] += numberOf(value[key]) ?? 0
        }
      }
      totals.set(address, sum)
    }
  }
  const apiRows = rows.filter(row => check(row) === 'api')
  const apiFailures = apiRows.filter(row => row.ok === false)
  const okMs = apiRows.filter(row => row.ok === true).map(row => numberOf(row.ms) ?? 0)

  lines.push('## Summary', '')
  lines.push(...table(
    ['Address', '/api/ requests', 'Failed', 'Success rate', 'LB 502', 'LB 504', 'Other', '/ failed', 'WebSocket failed'],
    [...totals].sort().map(([address, sum]) => {
      const mine = apiFailures.filter(row => row.address === address)
      const outcome = (/** @type {string} */ name) => mine.filter(row => row.outcome === name).length
      return [address, sum.api, sum.apiFailed, rate(sum.api - sum.apiFailed, sum.api), outcome('lb-502'), outcome('lb-504'), sum.apiFailed - outcome('lb-502') - outcome('lb-504'), `${sum.rootFailed}/${sum.root}`, `${sum.wsFailed}/${sum.ws}`]
    }),
  ), '')

  const total = numberOf(roundStats.total) ?? 0
  const allFailed = numberOf(roundStats.allFailed) ?? 0
  const someFailed = numberOf(roundStats.someFailed) ?? 0
  lines.push(`Rounds: ${total}. In ${allFailed} rounds every address failed at once; in ${someFailed} rounds some addresses failed while others answered.`, '')
  const ms502 = apiFailures.filter(row => row.outcome === 'lb-502').map(row => numberOf(row.ms) ?? 0)
  const ms504 = apiFailures.filter(row => row.outcome === 'lb-504').map(row => numberOf(row.ms) ?? 0)
  const median = (/** @type {number[]} */ values) => (values.length === 0 ? 'none seen' : `${percentile(values, 50)} ms`)
  lines.push(`Median time: healthy answer ${median(okMs)}, load balancer 502 ${median(ms502)}, load balancer 504 ${median(ms504)}.`, '')

  const failMinutes = apiFailures.map(row => minuteOf(ts(row)))
  // Per minute, from the minute counts: did / get requests, and did all of them work?
  /** @type {Map<string, { root: number, rootFailed: number }>} */
  const rootByMinute = new Map()
  for (const row of rows.filter(row => check(row) === 'minute')) {
    const minute = stringOf(row.minute) ?? ''
    const sum = rootByMinute.get(minute) ?? { root: 0, rootFailed: 0 }
    for (const value of isRecord(row.counts) ? Object.values(row.counts) : []) {
      if (isRecord(value)) {
        sum.root += numberOf(value.root) ?? 0
        sum.rootFailed += numberOf(value.rootFailed) ?? 0
      }
    }
    rootByMinute.set(minute, sum)
  }
  const apiFailMinutes = [...new Set(failMinutes)]
  const checked = apiFailMinutes.filter(minute => (rootByMinute.get(minute)?.root ?? 0) > 0)
  if (checked.length > 0) {
    const rootUp = checked.filter(minute => rootByMinute.get(minute)?.rootFailed === 0).length
    lines.push(`\`/\` answered every time in ${rootUp} of the ${checked.length} minutes in which \`/api/\` failed and \`/\` was checked. In those minutes the load balancer itself was up.`, '')
  }

  lines.push('## Failure windows', '', 'Runs of minutes in which `/api/` failed at least once. Minutes up to two apart count as one window.', '')
  const windows = failureWindows(failMinutes)
  lines.push(...(windows.length === 0 ? ['None.'] : table(['Start', 'End', 'Minutes with failures'], windows.map(w => [w.start, w.end, w.minutes]))), '')

  const failures = rows.filter(row => row.ok === false && ['api', 'root', 'ws'].includes(check(row)))
  lines.push('## Failures', '', failures.length > MAX_FAILURE_ROWS ? `The first ${MAX_FAILURE_ROWS} of ${failures.length}. The records file has all of them.` : 'Every failed request.', '')
  lines.push(...(failures.length === 0 ? ['None.'] : table(
    ['Time', 'Check', 'Address', 'Outcome', 'Status', 'ms', 'Server', 'Error body'],
    failures.slice(0, MAX_FAILURE_ROWS).map(row => [ts(row), check(row), row.address, row.outcome ?? row.error, row.status, row.ms, row.server ?? (isRecord(row.headers) ? stringOf(row.headers.server) : undefined), cell(row.errorBody, 80)]),
  )), '')
  lines.push(`Records: ${recordsName}.`)
  return lines
}
