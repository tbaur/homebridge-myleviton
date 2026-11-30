#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * API shape probe: what do the sign-in, the device list and the single-device read return, and
 * how does Leviton answer a device id or a token it does not know?
 *
 * It signs in once, reads every device list, reads each device on its own, and reads the lists
 * again. Then it compares the state fields of the list with the single read, tries ids the
 * account cannot see, and sends a bad token over REST and the WebSocket.
 *
 * Read-only. The records hold field names, state values and aliases. Device names, serials,
 * addresses and the real ids are never recorded.
 */

import { parseArgs } from 'node:util'
import { COMMON_OPTIONS, parseCommandLine, parseDuration, run, sleep } from './lib/cli.mjs'
import { readCredentials } from './lib/credentials.mjs'
import { errorSummary, isSuccess, request, summarize } from './lib/http.mjs'
import { isRecord, keysOf, numberOf } from './lib/json.mjs'
import { apiGet, discover, serviceFor, signIn } from './lib/leviton.mjs'
import { openRecorder, say } from './lib/output.mjs'
import { alias, describe, safeField } from './lib/redact.mjs'
import { table } from './lib/report.mjs'
import { openSocket } from './lib/socket.mjs'

const USAGE = `
API shape probe: what the sign-in, the device list and the single-device read return, and how
Leviton answers an unknown id or a bad token. Read-only.

Usage:
  node probes/api-shape.mjs [--pause 150ms] [--socket-wait 15s]

Options:
  --pause <time>        Pause between single-device reads (default 150ms), to stay gentle.
  --socket-wait <time>  How long to wait for the WebSocket to get ready (default 15s). The
                        bad-token check waits this long if the server does not answer.`

/** Fields that tell state, freshness or reachability. Values are recorded only for these. */
const STATE_FIELDS = ['power', 'brightness', 'minLevel', 'maxLevel', 'canSetLevel', 'connected', 'deleted', 'fault', 'lastUpdated', 'prevLastUpdated', 'connectedTimestamp', 'rssi', 'otaStatus', 'anomalyStatus', 'statusLED']
/** A token Leviton cannot know. */
const BAD_TOKEN = 'probe-invalid-token'
/** Ids no account can see. */
const UNKNOWN_PATHS = ['/IotSwitches/0', '/IotSwitches/999999999999', '/Residences/999999999999/iotSwitches']

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: { ...COMMON_OPTIONS, pause: { type: 'string', default: '150ms' }, 'socket-wait': { type: 'string', default: '15s' } },
  }))
  const pauseMs = parseDuration(values.pause, 'pause')
  const socketWaitMs = parseDuration(values['socket-wait'], 'socket-wait')
  const service = serviceFor(values['base-url'])
  const { email, password } = await readCredentials()
  const out = openRecorder('api-shape', values.out)
  const lines = ['# My Leviton API shape', '', `Run at ${new Date().toISOString()} against ${service.base}. Read-only; no device was changed.`, '']

  // The plugin trims and lowercases the email; so does this probe.
  const { res: loginRes, session } = await signIn(service, email.toLowerCase(), password)
  out.record({ check: 'login', ok: session !== null, ...summarize(loginRes) })
  if (!session) {
    say(`Sign-in failed: ${loginRes.status ? `HTTP ${loginRes.status}` : loginRes.error ?? 'no answer'}. Nothing else was tried.`)
    out.report([...lines, `Sign-in failed: HTTP ${loginRes.status} ${loginRes.error ?? ''}. Nothing else was tried.`])
    return 1
  }
  const ttl = numberOf(session.login.ttl)
  const user = isRecord(session.login.user) ? session.login.user : {}
  out.record({
    check: 'token',
    ttl,
    created: safeField(session.login, 'created'),
    tokenLength: session.token.length,
    keys: keysOf(session.login),
    userKeys: keysOf(user),
    user: { useTwoFactor: safeField(user, 'useTwoFactor'), emailVerified: safeField(user, 'emailVerified'), loginAttempts: safeField(user, 'loginAttempts') },
  })
  lines.push('## Sign-in', '')
  lines.push(`- Token lifetime (ttl): ${ttl === undefined ? 'missing' : `${ttl} s, ${(ttl / 86_400).toFixed(1)} days`}`)
  lines.push(`- Response fields: ${(keysOf(session.login) ?? []).join(', ')}`)
  lines.push(`- \`user\` fields: ${(keysOf(user) ?? []).join(', ') || 'none'}`, '')

  say('Signed in. Reading residences and device lists...')
  const found = await discover(service, session)
  for (const step of found.steps) {
    out.record({ check: step.step, ok: step.ok, ...summarize(step.res), ...(step.count === undefined ? {} : { count: step.count }) })
  }
  if (found.failed.length > 0) {
    const failed = found.failed.map(step => `${step.step} (${step.res.status ? `HTTP ${step.res.status}` : step.res.error ?? 'no answer'})`).join(', ')
    say(`Some of the account could not be read, even after a retry: ${failed}. Try again later.`)
    out.report([...lines, `Some of the account could not be read, even after a retry: ${failed}. Nothing else was tried.`])
    return 1
  }
  const listKeys = unionKeys(found.residences.flatMap(residence => residence.devices))

  say(`Reading ${found.devices.size} devices one at a time...`)
  /** @type {Map<string, import('./lib/http.mjs').HttpResult>} */
  const singles = new Map()
  let singleMs = 0
  for (const [id] of found.devices) {
    await sleep(pauseMs)
    const one = await apiGet(service, session.token, `/IotSwitches/${encodeURIComponent(id)}`)
    singles.set(id, one)
    singleMs += one.ms
  }
  // Read every list again, so a change between the two reads of a device is not counted as a difference.
  /** @type {Map<string, Record<string, unknown>>} */
  const listAgain = new Map()
  for (const residence of found.residences) {
    const again = await apiGet(service, session.token, `/Residences/${encodeURIComponent(residence.id)}/iotSwitches`)
    for (const device of Array.isArray(again.json) ? again.json.filter(isRecord) : []) {
      listAgain.set(String(device.id), device)
    }
  }

  const singleKeys = unionKeys([...singles.values()].map(res => res.json))
  const tallies = Object.fromEntries(STATE_FIELDS.map(field => [field, { inList: 0, inSingle: 0, agree: 0, differ: 0 }]))
  let compared = 0
  for (const [id, { device }] of found.devices) {
    const one = singles.get(id)
    if (!one || !isSuccess(one) || !isRecord(one.json)) {
      // A failed read says nothing about the record, so it is left out of the comparison.
      out.record({ check: 'device', id: alias(id), model: safeField(device, 'model'), ok: false, ...(one ? summarize(one) : {}) })
      continue
    }
    compared++
    const single = one.json
    /** @type {Record<string, unknown>} */
    const state = {}
    for (const field of STATE_FIELDS) {
      const counts = tallies[field]
      if (!counts) {
        continue
      }
      const fromList = device[field]
      const fromSingle = single[field]
      const fromListAgain = listAgain.get(id)?.[field]
      if (fromList !== undefined) {
        counts.inList++
      }
      if (fromSingle !== undefined) {
        counts.inSingle++
      }
      if (fromList !== undefined || fromSingle !== undefined) {
        if (same(fromList, fromSingle) || same(fromListAgain, fromSingle)) {
          counts.agree++
        } else {
          counts.differ++
        }
        state[field] = { list: describe(fromList, field), single: describe(fromSingle, field), listAgain: describe(fromListAgain, field) }
      }
    }
    out.record({ check: 'device', id: alias(id), model: safeField(device, 'model'), ok: true, status: one.status, ms: one.ms, state })
  }

  lines.push('## Device list and single-device read', '')
  for (const residence of found.residences) {
    lines.push(`- Residence ${alias(residence.id)}: device list HTTP ${residence.list.status}, ${residence.devices.length} devices, ${residence.list.bytes} bytes, ${residence.list.ms} ms`)
  }
  lines.push(`- ${singles.size} single-device reads took ${singleMs} ms in total. ${singles.size - compared === 0 ? 'All of them succeeded.' : `${singles.size - compared} failed and are left out of the table below.`}`)
  lines.push(`- Fields only in the list: ${listKeys.filter(key => !singleKeys.includes(key)).join(', ') || 'none'}`)
  lines.push(`- Fields only in the single read: ${singleKeys.filter(key => !listKeys.includes(key)).join(', ') || 'none'}`)
  lines.push(`- All device fields: ${listKeys.join(', ') || 'none'}`, '')
  /** @type {unknown[][]} */
  const fieldRows = []
  for (const field of STATE_FIELDS) {
    const counts = tallies[field]
    if (counts && (counts.inList > 0 || counts.inSingle > 0)) {
      fieldRows.push([field, `${counts.inList}/${compared}`, `${counts.inSingle}/${compared}`, counts.agree, counts.differ])
    }
  }
  lines.push(...table(['Field', 'In list', 'In single read', 'Agree', 'Differ'], fieldRows), '')
  lines.push('A field counts as agreeing when the single read matches either list read, so a change between reads is not counted as a difference.', '')

  lines.push('## Ids the account cannot see', '')
  for (const unknownPath of UNKNOWN_PATHS) {
    const res = await apiGet(service, session.token, unknownPath)
    out.record({ check: 'unknown-id', path: unknownPath, ...summarize(res) })
    lines.push(`- \`GET ${unknownPath}\`: ${answerText(res)}`)
  }
  lines.push('')

  lines.push('## A token Leviton does not know', '')
  const badRest = await request(`${service.api}/Person/${encodeURIComponent(session.userId)}/residentialPermissions`, { headers: { Authorization: BAD_TOKEN } })
  out.record({ check: 'rest-bad-token', ...summarize(badRest) })
  lines.push(`- REST: ${answerText(badRest)}`)

  say('Checking the WebSocket with the real token, then with a bad one...')
  for (const [check, login] of /** @type {const} */ ([['ws-good-token', session.login], ['ws-bad-token', { ...session.login, id: BAD_TOKEN }]])) {
    /** @type {unknown[]} */
    const frames = []
    const socket = openSocket({ url: service.socket, origin: service.origin, login, timeoutMs: socketWaitMs, onFrame: frame => frames.push(describe(frame)) })
    const opened = await socket.opened
    socket.close()
    out.record({ check, ...opened, frames })
    const outcome = opened.ok ? `ready after ${opened.timing.ready} ms` : opened.error ?? 'failed'
    lines.push(`- WebSocket with ${check === 'ws-good-token' ? 'the real token' : 'a bad token'}: ${outcome}. Frames: ${frames.map(frame => JSON.stringify(frame)).join(' ') || 'none'}`)
  }
  lines.push('')

  out.report(lines)
  say(`\nRecords: ${out.file}\nReport:  ${out.reportFile}`)
  return 0
})

/**
 * HTTP 404 (statusCode 404, name Error, code MODEL_NOT_FOUND), or the network error.
 * @param {import('./lib/http.mjs').HttpResult} res
 * @returns {string}
 */
function answerText(res) {
  if (res.status === 0) {
    return res.error ?? 'no answer'
  }
  const summary = isSuccess(res) ? '' : errorSummary(res.text)
  return `HTTP ${res.status}${summary ? ` (${summary})` : ''}`
}

/**
 * The union of the field names of several records, sorted.
 * @param {unknown[]} items
 * @returns {string[]}
 */
function unionKeys(items) {
  /** @type {Set<string>} */
  const keys = new Set()
  for (const item of items) {
    for (const key of keysOf(item) ?? []) {
      keys.add(key)
    }
  }
  return [...keys].sort()
}

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

