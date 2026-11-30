#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Freshness probe: after the WebSocket pushes a change, how long until REST shows it?
 *
 * It signs in, subscribes to every device over the WebSocket, and waits. Each time a light is
 * changed (at the paddle or in the My Leviton app), the push starts a sampler that reads the
 * device on its own and the device list every 1.5 s, until both show the pushed state or 45 s
 * pass. Every read is kept, so a stale answer can be compared with the push's `lastUpdated`.
 *
 * Read-only. Someone has to change some lights while it runs.
 */

import { parseArgs } from 'node:util'
import { COMMON_OPTIONS, formatDuration, parseCommandLine, parseDuration, run, sleep, stopSignal } from './lib/cli.mjs'
import { readCredentials } from './lib/credentials.mjs'
import { display, idOf, isRecord, numberOf, stringOf } from './lib/json.mjs'
import { isSuccess, summarize } from './lib/http.mjs'
import { apiGet, discover, serviceFor, signIn } from './lib/leviton.mjs'
import { openRecorder, say } from './lib/output.mjs'
import { alias, safeField } from './lib/redact.mjs'
import { percentile, table } from './lib/report.mjs'
import { openSocket } from './lib/socket.mjs'

const USAGE = `
Freshness probe: after the WebSocket pushes a change, how long until REST shows it? Read-only.

Usage:
  node probes/freshness.mjs [--duration 15m]

While it runs, change some lights at the paddle or in the My Leviton app, one at a time, and
wait for a light's line to print before changing that light again.

Options:
  --duration <time>  How long to listen for changes (default 15m).`

const TICK_MS = 1500
const LIMIT_MS = 45_000
const MAX_SAMPLERS = 2
/** The WebSocket reconnects after 2 s, doubling up to 1 minute while it keeps failing. */
const RECONNECT_MIN_MS = 2000
const RECONNECT_MAX_MS = 60_000

/**
 * @typedef {object} Pushed  the state a push reported
 * @property {'ON' | 'OFF'} [power]
 * @property {number} [brightness]
 */

/**
 * @typedef {object} StaleCounts  reads that did not show the push yet, by their lastUpdated
 * @property {number} older  older than the push, so a timestamp check would catch them
 * @property {number} sameOrNewer  same second or newer, so a timestamp check would miss them
 * @property {number} noTimestamp
 */

/**
 * @typedef {object} Sample
 * @property {string} id  alias
 * @property {unknown} model
 * @property {Pushed} pushed
 * @property {number | null} chgReason
 * @property {string | null} pushLastUpdated
 * @property {number | null} singleLagMs
 * @property {number | null} listLagMs
 * @property {number} reads
 * @property {{ single: StaleCounts, list: StaleCounts }} stale
 * @property {{ single: number, list: number }} failedReads  reads that got no usable answer, left out of the rest
 */

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: { ...COMMON_OPTIONS, duration: { type: 'string', default: '15m' } },
  }))
  const service = serviceFor(values['base-url'])
  const durationMs = parseDuration(values.duration, 'duration')
  const { email, password } = await readCredentials()
  const out = openRecorder('freshness', values.out)
  const stop = stopSignal()

  /** @param {string} text */
  const giveUp = text => {
    say(text)
    out.report(['# My Leviton REST freshness', '', text])
    return 1
  }
  const { res: loginRes, session } = await signIn(service, email.toLowerCase(), password)
  out.record({ check: 'login', ok: session !== null, ...summarize(loginRes) })
  if (!session) {
    return giveUp(`Sign-in failed: ${loginRes.status ? `HTTP ${loginRes.status}` : loginRes.error ?? 'no answer'}. Nothing else was tried.`)
  }
  const { token } = session
  const found = await discover(service, session)
  if (found.failed.length > 0) {
    return giveUp(`Some of the account could not be read, even after a retry: ${found.failed.map(step => step.step).join(', ')}. Try again later.`)
  }
  say(`Found ${found.devices.size} devices. Opening the WebSocket...`)

  /**
   * @typedef {object} Read  one REST answer and when it arrived
   * @property {import('./lib/http.mjs').HttpResult} res
   * @property {number} at
   */
  // One list read per residence per tick, shared by the samplers that run at the same time.
  /** @type {Map<string, { requestedAt: number, read: Promise<Read> }>} */
  const listCache = new Map()
  /**
   * The residence's device list, from a read that was requested after `since`.
   * @param {string} residenceId
   * @param {number} since
   * @returns {Promise<Read>}
   */
  const listOf = (residenceId, since) => {
    const cached = listCache.get(residenceId)
    if (cached && cached.requestedAt >= since && Date.now() - cached.requestedAt < TICK_MS - 100) {
      return cached.read
    }
    const read = timedGet(`/Residences/${encodeURIComponent(residenceId)}/iotSwitches`)
    listCache.set(residenceId, { requestedAt: Date.now(), read })
    return read
  }
  /**
   * @param {string} path
   * @returns {Promise<Read>}
   */
  const timedGet = path => apiGet(service, token, path).then(res => ({ res, at: Date.now() }))

  /** @type {Sample[]} */
  const samples = []
  /** @type {Set<string>} device ids being sampled */
  const sampling = new Set()
  let skipped = 0
  let closes = 0

  /**
   * @param {string} id
   * @param {Pushed} pushed
   * @param {{ chgReason: number | null, pushLastUpdated: string | null }} context
   */
  const sample = async (id, pushed, context) => {
    const entry = found.devices.get(id)
    const pushedAt = Date.now()
    /** @param {unknown} record */
    const matches = record => isRecord(record)
      && (pushed.power === undefined || record.power === pushed.power)
      && (pushed.brightness === undefined || record.brightness === pushed.brightness)
    /** @param {unknown} record */
    const snapshot = record => (isRecord(record) ? { power: safeField(record, 'power'), brightness: safeField(record, 'brightness'), lastUpdated: safeField(record, 'lastUpdated') } : null)
    /** @type {number | null} */
    let singleLagMs = null
    /** @type {number | null} */
    let listLagMs = null
    let reads = 0
    /** @type {Record<string, unknown>[]} */
    const trace = []
    const stale = { single: { older: 0, sameOrNewer: 0, noTimestamp: 0 }, list: { older: 0, sameOrNewer: 0, noTimestamp: 0 } }
    const failedReads = { single: 0, list: 0 }
    // REST timestamps have whole seconds, so compare with the push's second.
    const pushMs = Date.parse(context.pushLastUpdated ?? '')
    const pushSecond = Number.isFinite(pushMs) ? Math.floor(pushMs / 1000) * 1000 : null
    /**
     * @param {'single' | 'list'} source
     * @param {unknown} record
     */
    const countStale = (source, record) => {
      const restMs = Date.parse(isRecord(record) ? stringOf(record.lastUpdated) ?? '' : '')
      if (pushSecond === null || !Number.isFinite(restMs)) {
        stale[source].noTimestamp++
      } else if (restMs < pushSecond) {
        stale[source].older++
      } else {
        stale[source].sameOrNewer++
      }
    }

    while (Date.now() - pushedAt < LIMIT_MS && (singleLagMs === null || listLagMs === null) && !stop.aborted) {
      // Each lag is taken when that answer arrived, so a slow list read does not inflate the single read's lag.
      /** @type {[Read | null, Read | null]} */
      const [one, list] = await Promise.all([
        singleLagMs === null ? timedGet(`/IotSwitches/${encodeURIComponent(id)}`) : null,
        listLagMs === null && entry ? listOf(entry.residenceId, pushedAt) : null,
      ])
      reads++
      /** @type {Record<string, unknown>} */
      const step = { atMs: Date.now() - pushedAt }
      if (one) {
        step.single = isSuccess(one.res) ? snapshot(one.res.json) : { failed: one.res.status || one.res.error }
        if (!isSuccess(one.res) || !isRecord(one.res.json)) {
          failedReads.single++
        } else if (matches(one.res.json)) {
          singleLagMs = one.at - pushedAt
        } else {
          countStale('single', one.res.json)
        }
      }
      if (list) {
        const items = isSuccess(list.res) && Array.isArray(list.res.json) ? list.res.json.filter(isRecord) : null
        const listItem = items?.find(item => idOf(item.id) === id)
        step.list = items ? snapshot(listItem) : { failed: list.res.status || list.res.error }
        if (!items) {
          failedReads.list++
        } else if (matches(listItem)) {
          listLagMs = list.at - pushedAt
        } else {
          countStale('list', listItem)
        }
      }
      trace.push(step)
      if (singleLagMs === null || listLagMs === null) {
        await sleep(TICK_MS, stop)
      }
    }
    /** @type {Sample} */
    const result = { id: alias(id), model: entry ? safeField(entry.device, 'model') : undefined, pushed, ...context, singleLagMs, listLagMs, reads, stale, failedReads }
    samples.push(result)
    out.record({ check: 'fresh', ...result, trace })
    /** @param {number | null} ms */
    const show = ms => (ms === null ? `not within ${LIMIT_MS / 1000} s` : `${ms} ms`)
    say(`${display(result.model) || 'device'} ${result.id} -> ${describePush(pushed)}: single read ${show(singleLagMs)}, list ${show(listLagMs)}`)
  }

  /** @param {unknown} frame */
  const onFrame = frame => {
    if (!isRecord(frame) || frame.type !== 'notification' || !isRecord(frame.notification)) {
      return
    }
    const id = idOf(frame.notification.modelId) ?? ''
    const data = isRecord(frame.notification.data) ? frame.notification.data : {}
    /** @type {Pushed} */
    const pushed = {}
    if (data.power === 'ON' || data.power === 'OFF') {
      pushed.power = data.power
    }
    if (typeof data.brightness === 'number') {
      pushed.brightness = data.brightness
    }
    if (!found.devices.has(id) || (pushed.power === undefined && pushed.brightness === undefined)) {
      return
    }
    if (sampling.size >= MAX_SAMPLERS || sampling.has(id)) {
      skipped++
      return
    }
    sampling.add(id)
    const context = { chgReason: numberOf(data.chgReason) ?? null, pushLastUpdated: stringOf(data.lastUpdated) ?? null }
    void sample(id, pushed, context).finally(() => sampling.delete(id))
  }

  const endAt = Date.now() + durationMs
  /** @type {import('./lib/socket.mjs').SocketSession | null} */
  let socket = null
  let announced = false
  const connect = () => {
    if (stop.aborted || Date.now() >= endAt) {
      return
    }
    const current = openSocket({
      url: service.socket,
      origin: service.origin,
      login: session.login,
      stayOpen: true,
      onFrame,
      onClose: info => {
        if (info.closedByUs || stop.aborted || Date.now() >= endAt) {
          return
        }
        closes++
        out.record({ check: 'ws-close', code: info.code, aliveSec: info.aliveSec })
        say(`${new Date().toISOString()} WebSocket closed (${info.code}) after ${info.aliveSec} s. Reconnecting in ${formatDuration(reconnectMs)}.`)
        reconnectLater()
      },
    })
    socket = current
    void current.opened.then(opened => {
      if (!opened.ok) {
        out.record({ check: 'ws-open', ...opened })
        say(`WebSocket did not get ready: ${opened.error ?? opened.status}. Retrying in ${formatDuration(reconnectMs)}.`)
        reconnectLater()
        return
      }
      reconnectMs = RECONNECT_MIN_MS
      for (const id of found.devices.keys()) {
        current.send({ type: 'subscribe', subscription: { modelName: 'IotSwitch', modelId: id } })
      }
      if (!announced) {
        announced = true
        say(`Ready. For the next ${formatDuration(durationMs)}, change some lights at the paddle or in the My Leviton app.`)
        say("Wait for a light's line to print before changing that light again.")
      }
    })
  }

  let reconnectMs = RECONNECT_MIN_MS
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let reconnectTimer
  const reconnectLater = () => {
    if (!stop.aborted && Date.now() < endAt) {
      reconnectTimer = setTimeout(connect, reconnectMs)
      reconnectMs = Math.min(reconnectMs * 2, RECONNECT_MAX_MS)
    }
  }
  const closeSocket = () => {
    clearTimeout(reconnectTimer)
    socket?.close()
  }

  connect()
  await sleep(durationMs, stop)
  closeSocket()
  while (sampling.size > 0) {
    await sleep(250)
  }

  const lags = (/** @type {'singleLagMs' | 'listLagMs'} */ key) => samples.map(s => s[key]).filter(ms => ms !== null)
  const single = lags('singleLagMs')
  const list = lags('listLagMs')
  /** @param {number[]} values */
  const summary = values => (values.length === 0 ? 'none caught up' : `median ${percentile(values, 50)} ms, slowest ${Math.max(...values)} ms`)
  const lines = ['# My Leviton REST freshness', '']
  lines.push(`Run at ${new Date().toISOString()} for ${formatDuration(durationMs)} against ${service.base}. Read-only; the probe changed no device.`, '')
  lines.push(`- Changes measured: ${samples.length}. Skipped while two were already being measured: ${skipped}.`)
  lines.push(`- Single-device read: ${summary(single)}. Not caught up within ${LIMIT_MS / 1000} s: ${samples.length - single.length}.`)
  lines.push(`- Device list: ${summary(list)}. Not caught up within ${LIMIT_MS / 1000} s: ${samples.length - list.length}.`)
  for (const [source, label] of /** @type {const} */ ([['single', 'Single-device'], ['list', 'Device list']])) {
    const t = samples.reduce((sum, s) => ({ older: sum.older + s.stale[source].older, sameOrNewer: sum.sameOrNewer + s.stale[source].sameOrNewer, noTimestamp: sum.noTimestamp + s.stale[source].noTimestamp }), { older: 0, sameOrNewer: 0, noTimestamp: 0 })
    lines.push(`- ${label} reads that did not show the change yet: ${t.older + t.sameOrNewer + t.noTimestamp}. With an older lastUpdated than the push, which a timestamp check would catch: ${t.older}. Same second or newer, which it would miss: ${t.sameOrNewer}. No timestamp: ${t.noTimestamp}.`)
  }
  const failedSingle = samples.reduce((sum, s) => sum + s.failedReads.single, 0)
  const failedList = samples.reduce((sum, s) => sum + s.failedReads.list, 0)
  lines.push(`- Reads that got an error instead of an answer, left out above: ${failedSingle} single-device, ${failedList} device list.`)
  lines.push(`- WebSocket closes during the run: ${closes}.`, '')
  lines.push(...table(['Device', 'Model', 'Pushed', 'chgReason', 'Single read lag ms', 'List lag ms'], samples.map(s => [s.id, s.model, describePush(s.pushed), s.chgReason, s.singleLagMs ?? 'none', s.listLagMs ?? 'none'])), '')
  out.report(lines)
  say(`\nRecords: ${out.file}\nReport:  ${out.reportFile}`)
  return 0
})

/**
 * ON 40%, OFF, or 40%.
 * @param {Pushed} pushed
 * @returns {string}
 */
function describePush(pushed) {
  return [pushed.power, pushed.brightness === undefined ? undefined : `${pushed.brightness}%`].filter(Boolean).join(' ')
}
