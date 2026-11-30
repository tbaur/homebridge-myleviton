// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * One My Leviton WebSocket session, timed from the upgrade to "ready".
 *
 * The server sends `{"type":"status","status":"not ready"}`, then a challenge. The client answers
 * with the whole sign-in response as `{"token": ...}`, and the server sends
 * `{"type":"status","status":"ready"}`. A session that never gets "ready" fails after `timeoutMs`.
 */

import WebSocket from 'ws'
import { USER_AGENT, errorSummary, pinnedLookup } from './http.mjs'
import { isRecord, parseJson } from './json.mjs'
import { scrub } from './redact.mjs'

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_PING_MS = 30_000

/**
 * @typedef {object} SocketOptions
 * @property {string} url
 * @property {string} origin  the Origin header the server expects
 * @property {unknown} [login]  the sign-in response, to answer the challenge with. Without it the
 *   session ends at the challenge, which checks the upgrade without signing in.
 * @property {boolean} [stayOpen]  keep the socket open after it is ready (default: close it)
 * @property {number} [pingEveryMs]  how often to ping while it stays open (default 30 s)
 * @property {string} [address]  connect to this IP address instead of looking the host up
 * @property {number} [timeoutMs]  for reaching ready or the challenge (default 30 s)
 * @property {(frame: unknown, text: string) => void} [onFrame]  every frame the server sends
 * @property {(info: CloseInfo) => void} [onClose]  when a session that got ready closes later
 */

/**
 * @typedef {object} OpenResult
 * @property {boolean} ok  ready, or the challenge arrived when there is no login
 * @property {number} status  101 after the upgrade, the HTTP status of a refused upgrade, or 0
 * @property {string} [error]
 * @property {number} ms  until ready, the challenge or the failure
 * @property {string} ip  the server address
 * @property {{ upgrade?: number, challenge?: number, ready?: number }} timing  milliseconds from the start
 * @property {Record<string, string>} [headers]  of a refused upgrade
 * @property {string} [errorBody]  what the refused upgrade's body says
 */

/**
 * @typedef {object} CloseInfo
 * @property {number} code  1006 means the connection ended without a close frame
 * @property {string} reason
 * @property {boolean} closedByUs
 * @property {number} aliveSec  from ready to the close
 * @property {number} pingsSent
 * @property {number} pongs
 * @property {number} frames  frames received, all session long
 * @property {number | null} lastPingSecAgo
 * @property {number | null} lastPongSecAgo
 * @property {number | null} lastFrameSecAgo
 * @property {string} [error]  the last socket error, if there was one
 */

/**
 * @typedef {object} SocketSession
 * @property {Promise<OpenResult>} opened  never rejects
 * @property {(message: unknown) => void} send  sends JSON if the socket is open
 * @property {() => void} close
 */

/**
 * Opens one session.
 * @param {SocketOptions} options
 * @returns {SocketSession}
 */
export function openSocket(options) {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  /** @type {OpenResult['timing']} */
  const timing = {}
  const link = { pingsSent: 0, pongs: 0, frames: 0, lastPingAt: 0, lastPongAt: 0, lastFrameAt: 0, readyAt: 0, lastError: '' }
  let ip = options.address ?? ''
  let settled = false
  let closedByUs = false
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let pinger

  const ws = new WebSocket(options.url, {
    headers: { Origin: options.origin, 'User-Agent': USER_AGENT },
    handshakeTimeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(options.address ? { lookup: pinnedLookup(options.address) } : {}),
  })

  /** @type {(result: OpenResult) => void} */
  let resolveOpened = () => undefined
  /** @type {Promise<OpenResult>} */
  const opened = new Promise(resolve => {
    resolveOpened = resolve
  })
  /**
   * @param {Omit<OpenResult, 'ms' | 'ip' | 'timing'>} result
   */
  const settle = result => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    resolveOpened({ ...result, ms: elapsed(), ip, timing })
  }
  const timer = setTimeout(() => {
    settle({ ok: false, status: timing.upgrade === undefined ? 0 : 101, error: `no ${options.login === undefined ? 'challenge' : 'ready'} within ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms` })
    ws.terminate()
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  ws.on('unexpected-response', (_req, res) => {
    ip = res.socket?.remoteAddress ?? ip
    /** @type {Buffer[]} */
    const chunks = []
    res.on('data', (/** @type {Buffer} */ chunk) => {
      if (chunks.length < 16) {
        chunks.push(chunk)
      }
    })
    res.on('end', () => {
      /** @type {Record<string, string>} */
      const headers = {}
      for (const name of ['server', 'content-type', 'date']) {
        const value = res.headers[name]
        if (typeof value === 'string') {
          headers[name] = value
        }
      }
      settle({ ok: false, status: res.statusCode ?? 0, error: 'upgrade refused', headers, errorBody: errorSummary(Buffer.concat(chunks).toString('utf8')) })
      ws.terminate()
    })
  })
  ws.on('upgrade', res => {
    ip = res.socket?.remoteAddress ?? ip
    timing.upgrade = elapsed()
  })
  ws.on('message', raw => {
    link.frames++
    link.lastFrameAt = Date.now()
    const text = rawText(raw)
    const frame = parseJson(text)
    options.onFrame?.(frame, text)
    if (!isRecord(frame)) {
      return
    }
    if (frame.type === 'challenge' && timing.challenge === undefined) {
      timing.challenge = elapsed()
      if (options.login === undefined) {
        settle({ ok: true, status: 101 })
        ws.close(1000)
        return
      }
      ws.send(JSON.stringify({ token: options.login }))
      return
    }
    if (frame.type === 'status' && frame.status === 'ready' && timing.ready === undefined) {
      timing.ready = elapsed()
      link.readyAt = Date.now()
      settle({ ok: true, status: 101 })
      if (options.stayOpen) {
        pinger = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.ping()
            link.pingsSent++
            link.lastPingAt = Date.now()
          }
        }, options.pingEveryMs ?? DEFAULT_PING_MS)
      } else {
        closedByUs = true
        ws.close(1000)
      }
    }
  })
  ws.on('pong', () => {
    link.pongs++
    link.lastPongAt = Date.now()
  })
  ws.on('error', error => {
    link.lastError = scrub(error.message)
    settle({ ok: false, status: timing.upgrade === undefined ? 0 : 101, error: link.lastError })
  })
  ws.on('close', (code, reason) => {
    clearInterval(pinger)
    settle({ ok: false, status: timing.upgrade === undefined ? 0 : 101, error: `closed before ${options.login === undefined ? 'the challenge' : 'ready'} (code ${code})` })
    if (link.readyAt && options.onClose) {
      const now = Date.now()
      /** @param {number} at */
      const secAgo = at => (at ? Math.round((now - at) / 1000) : null)
      options.onClose({
        code,
        reason: scrub(reason.toString()),
        closedByUs,
        aliveSec: Math.round((now - link.readyAt) / 1000),
        pingsSent: link.pingsSent,
        pongs: link.pongs,
        frames: link.frames,
        lastPingSecAgo: secAgo(link.lastPingAt),
        lastPongSecAgo: secAgo(link.lastPongAt),
        lastFrameSecAgo: secAgo(link.lastFrameAt),
        ...(link.lastError ? { error: link.lastError } : {}),
      })
    }
  })

  return {
    opened,
    send(message) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message))
      }
    },
    close() {
      closedByUs = true
      clearInterval(pinger)
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1000)
      } else {
        ws.terminate()
      }
    },
  }
}

/**
 * The text of a received frame.
 * @param {WebSocket.RawData} raw
 * @returns {string}
 */
function rawText(raw) {
  if (Array.isArray(raw)) {
    return Buffer.concat(raw).toString('utf8')
  }
  if (raw instanceof ArrayBuffer) {
    return Buffer.from(raw).toString('utf8')
  }
  return raw.toString('utf8')
}
