#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * WebSocket probe: does the My Leviton WebSocket work from here, and what does it send?
 *
 * It signs in, finds the devices, opens the WebSocket, subscribes to every device, and records
 * every frame the server sends for the duration. Change a light while it runs to see the push.
 *
 * With --wide it also looks for other kinds of devices (buttons, remotes, controllers, scenes)
 * and subscribes to those, to the residence and to the account. That answers whether presses on
 * a scene controller reach the cloud at all, and in what shape.
 *
 * Read-only. The records file always holds the safe form of each frame: ids are aliased, and
 * only allowlisted fields keep their values. --show-values prints whole frames on the terminal.
 */

import { parseArgs } from 'node:util'
import { COMMON_OPTIONS, formatDuration, parseCommandLine, parseDuration, run, sleep, stopSignal } from './lib/cli.mjs'
import { readCredentials } from './lib/credentials.mjs'
import { isSuccess, summarize } from './lib/http.mjs'
import { isRecord, parseJson, stringOf } from './lib/json.mjs'
import { apiGet, discover, serviceFor, signIn } from './lib/leviton.mjs'
import { openRecorder, say } from './lib/output.mjs'
import { alias, describe, scrub } from './lib/redact.mjs'
import { table, tally } from './lib/report.mjs'
import { openSocket } from './lib/socket.mjs'

const USAGE = `
WebSocket probe: does the My Leviton WebSocket work from here, and what does it send? Read-only.

Usage:
  node probes/websocket.mjs [--duration 60s] [--wide] [--show-values]

It signs in, subscribes to every device and prints one line per frame. Change a light while it
runs to see the push arrive.

Options:
  --duration <time>  How long to listen after the socket is ready (default 60s).
  --wide             Also find buttons, remotes, controllers and scenes, and subscribe to them,
                     to the residence and to the account. Use it to see whether presses on a
                     scene controller reach the cloud.
  --show-values      Print each frame in full on the terminal. The records file keeps the safe
                     form either way.`

/**
 * Collections that may hold devices other than switches and dimmers, with the model name to
 * subscribe under. Collections an account does not have answer 404.
 * @type {[string, string][]}
 */
const WIDE_COLLECTIONS = [
  ['iotButtons', 'IotButton'],
  ['iotRemotes', 'IotRemote'],
  ['iotControllers', 'IotController'],
  ['sceneControllers', 'SceneController'],
  ['iotScenes', 'IotScene'],
  ['scenes', 'Scene'],
]

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: {
      ...COMMON_OPTIONS,
      duration: { type: 'string', default: '60s' },
      wide: { type: 'boolean', default: false },
      'show-values': { type: 'boolean', default: false },
    },
  }))
  const service = serviceFor(values['base-url'])
  const durationMs = parseDuration(values.duration, 'duration')
  const { email, password } = await readCredentials()
  const out = openRecorder('websocket', values.out)
  const stop = stopSignal()

  /** @param {string} text */
  const giveUp = text => {
    say(text)
    out.report(['# My Leviton WebSocket', '', text])
    return 1
  }
  const { res: loginRes, session } = await signIn(service, email.toLowerCase(), password)
  out.record({ check: 'login', ok: session !== null, ...summarize(loginRes) })
  if (!session) {
    return giveUp(`Sign-in failed: ${loginRes.status ? `HTTP ${loginRes.status}` : loginRes.error ?? 'no answer'}. Nothing else was tried.`)
  }
  const found = await discover(service, session)
  if (found.failed.length > 0) {
    return giveUp(`Some of the account could not be read, even after a retry: ${found.failed.map(step => step.step).join(', ')}. Try again later.`)
  }
  say(`Signed in. Found ${found.devices.size} devices in ${found.residences.length} residence${found.residences.length === 1 ? '' : 's'}.`)

  /** @type {{ modelName: string, modelId: string }[]} */
  const subscriptions = [...found.devices.keys()].map(id => ({ modelName: 'IotSwitch', modelId: id }))
  if (values.wide) {
    for (const residence of found.residences) {
      for (const [collection, modelName] of WIDE_COLLECTIONS) {
        const res = await apiGet(service, session.token, `/Residences/${encodeURIComponent(residence.id)}/${collection}`)
        const items = Array.isArray(res.json) ? res.json.filter(isRecord) : []
        out.record({ check: 'collection', residence: alias(residence.id), collection, ok: isSuccess(res), ...summarize(res), count: items.length, items: describe(items) })
        say(`  /Residences/{id}/${collection}: ${isSuccess(res) ? `${items.length} found` : `HTTP ${res.status || res.error}`}`)
        for (const item of items) {
          const id = item.id
          if (typeof id === 'string' || typeof id === 'number') {
            subscriptions.push({ modelName, modelId: String(id) })
          }
        }
      }
      subscriptions.push({ modelName: 'Residence', modelId: residence.id })
    }
    for (const accountId of found.accountIds) {
      subscriptions.push({ modelName: 'ResidentialAccount', modelId: accountId })
    }
  }

  let frames = 0
  /** @type {string[]} */
  const frameKinds = []
  /** @type {string[]} */
  const notified = []
  /**
   * @param {unknown} frame
   * @param {string} text
   */
  const onFrame = (frame, text) => {
    frames++
    const safe = describe(frame)
    const type = isRecord(frame) ? stringOf(frame.type) ?? '(no type)' : '(not JSON)'
    const notification = isRecord(frame) && isRecord(frame.notification) ? frame.notification : null
    const modelName = notification ? stringOf(notification.modelName) ?? '?' : ''
    const modelId = notification && (typeof notification.modelId === 'string' || typeof notification.modelId === 'number') ? alias(notification.modelId) : ''
    frameKinds.push(notification ? `${type} ${modelName}` : type)
    if (modelId) {
      notified.push(modelId)
    }
    out.record({ check: 'frame', n: frames, type, frame: safe })
    const data = notification && isRecord(notification.data) ? notification.data : null
    const summary = data ? `${modelName} ${modelId} ${JSON.stringify(describe(data))}` : JSON.stringify(safe)
    say(`${new Date().toISOString()} #${frames} ${type} ${summary}`)
    if (values['show-values']) {
      const parsed = parseJson(text)
      say(`  ${scrub(parsed === undefined ? text : JSON.stringify(parsed, null, 2)).replace(/\n/g, '\n  ')}`)
    }
  }

  /** @type {import('./lib/socket.mjs').CloseInfo | null} */
  let closed = null
  const socket = openSocket({
    url: service.socket,
    origin: service.origin,
    login: session.login,
    stayOpen: true,
    onFrame,
    onClose: info => {
      closed = info
      if (!info.closedByUs) {
        out.record({ check: 'close', ...info })
        say(`${new Date().toISOString()} The server closed the WebSocket: code ${info.code} after ${info.aliveSec} s.`)
      }
    },
  })
  const opened = await socket.opened
  out.record({ check: 'open', ...opened })
  if (!opened.ok) {
    say(`The WebSocket did not get ready: ${opened.status ? `HTTP ${opened.status} ` : ''}${opened.error ?? ''}`)
  } else {
    for (const subscription of subscriptions) {
      socket.send({ type: 'subscribe', subscription })
    }
    say(`Ready after ${opened.timing.ready} ms. Subscribed ${subscriptions.length} times. Listening for ${formatDuration(durationMs)}; change a light to see its push.`)
    const endAt = Date.now() + durationMs
    while (!stop.aborted && Date.now() < endAt && closed === null) {
      await sleep(Math.min(500, endAt - Date.now()), stop)
    }
  }
  socket.close()

  const lines = ['# My Leviton WebSocket', '']
  lines.push(`Run at ${new Date().toISOString()} against ${service.base}. Read-only; no device was changed.`, '')
  lines.push(`- Ready: ${opened.ok ? `yes, after ${opened.timing.ready} ms` : `no: ${opened.status ? `HTTP ${opened.status} ` : ''}${opened.error ?? ''}`}`)
  lines.push(`- Subscriptions sent: ${opened.ok ? subscriptions.length : 0}${values.wide ? ', including other device kinds, the residences and the accounts' : ''}`)
  lines.push(`- Frames received: ${frames}`)
  const serverClose = /** @type {import('./lib/socket.mjs').CloseInfo | null} */ (closed)
  lines.push(`- Closed by the server: ${serverClose && !serverClose.closedByUs ? `yes, code ${serverClose.code} after ${serverClose.aliveSec} s` : 'no'}`, '')
  if (frameKinds.length > 0) {
    lines.push('## Frames by kind', '', tally(frameKinds), '')
  }
  if (notified.length > 0) {
    lines.push('## Pushes by device', '', ...table(['Device', 'Pushes'], Object.entries(countEach(notified))), '')
  }
  if (values.wide) {
    lines.push(`Collections checked: ${WIDE_COLLECTIONS.map(([collection]) => collection).join(', ')}. The records file shows what each returned.`, '')
  }
  out.report(lines)
  say(`\nRecords: ${out.file}\nReport:  ${out.reportFile}`)
  return opened.ok ? 0 : 1
})

/**
 * @param {string[]} items
 * @returns {Record<string, number>}
 */
function countEach(items) {
  /** @type {Record<string, number>} */
  const counts = {}
  for (const item of items) {
    counts[item] = (counts[item] ?? 0) + 1
  }
  return counts
}
