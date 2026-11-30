// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * One timed HTTP request, made with Node's http and https modules rather than fetch, so that a
 * probe can choose a new connection or a kept-alive one, send the request to one chosen server
 * address, and see the DNS, connect, TLS and first-byte times.
 */

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { display, isRecord, parseJson } from './json.mjs'
import { scrub } from './redact.mjs'

/** Sent with every request, so the traffic is easy to recognize. */
export const USER_AGENT = 'homebridge-myleviton-probes'

const DEFAULT_TIMEOUT_MS = 15_000
/** A device list for a large home is about 150 KB. */
const MAX_BODY_BYTES = 4 * 1024 * 1024
/** The longest error summary a record keeps. */
const ERROR_SUMMARY_CHARS = 120

/** Response headers worth recording, because they show which layer answered. Cookies never are. */
const RECORDED_HEADERS = /^(server|via|date|content-type|content-length|connection|location|x-amzn-[a-z-]+|x-cache|x-request-id|x-powered-by)$/i

/**
 * @typedef {object} RequestOptions
 * @property {string} [method]  GET by default
 * @property {Record<string, string>} [headers]
 * @property {string} [body]  sent as JSON
 * @property {http.Agent | false} [agent]  false (the default) opens a new connection for this request
 * @property {string} [address]  send the request to this IP address instead of looking the host up
 * @property {number} [timeoutMs]  for the whole request, 15 s by default
 */

/**
 * @typedef {object} Timing  milliseconds from the start of the request
 * @property {number} [dns]
 * @property {number} [connect]
 * @property {number} [tls]
 * @property {number} [firstByte]
 */

/**
 * @typedef {object} HttpResult
 * @property {number} status  the HTTP status, or 0 when no response arrived
 * @property {string} [error]  the network error code, or TIMEOUT
 * @property {number} ms  for the whole request
 * @property {Timing} timing
 * @property {string} ip  the server address
 * @property {number} localPort
 * @property {boolean} reused  true when a kept-alive connection carried the request
 * @property {Record<string, string>} headers  only the RECORDED_HEADERS
 * @property {string} text  the body, cut off at MAX_BODY_BYTES
 * @property {number} bytes  the full body size
 * @property {unknown} json  the parsed body when it is JSON
 */

/**
 * A DNS lookup that always answers `address`, so that a request goes to that one server while
 * TLS and the Host header still use the real host name.
 * @param {string} address
 * @returns {import('node:net').LookupFunction}
 */
export function pinnedLookup(address) {
  const family = net.isIPv6(address) ? 6 : 4
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address, family }])
    } else {
      callback(null, address, family)
    }
  }
}

/**
 * Makes one request. Never rejects: a network failure comes back as status 0 with `error` set.
 * @param {string} url
 * @param {RequestOptions} [options]
 * @returns {Promise<HttpResult>}
 */
export function request(url, options = {}) {
  const target = new URL(url)
  const transport = target.protocol === 'http:' ? http : https
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  /** @type {Timing} */
  const timing = {}
  let ip = options.address ?? ''
  let localPort = 0

  return new Promise(resolve => {
    let settled = false
    let reused = false
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let deadline = undefined
    /**
     * @param {Partial<HttpResult>} result
     */
    const finish = result => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadline)
      resolve({
        status: 0,
        ms: elapsed(),
        timing,
        ip,
        localPort,
        reused,
        headers: {},
        text: '',
        bytes: 0,
        json: undefined,
        ...result,
      })
    }

    /** @type {Record<string, string | number>} */
    const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8'
      headers['Content-Length'] = Buffer.byteLength(options.body)
    }
    Object.assign(headers, options.headers)

    /** @type {http.ClientRequest} */
    let req
    try {
      req = transport.request(target, {
        method: options.method ?? 'GET',
        agent: options.agent ?? false,
        headers,
        ...(options.address ? { lookup: pinnedLookup(options.address) } : {}),
      }, onResponse)
    } catch (error) {
      // A URL or option that Node refuses outright, such as an unsupported protocol.
      finish({ error: error instanceof Error ? errorCode(error) : display(error) })
      return
    }
    deadline = setTimeout(() => {
      finish({ error: 'TIMEOUT' })
      req.destroy()
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)

    /** @param {http.IncomingMessage} res */
    function onResponse(res) {
      reused = req.reusedSocket
      timing.firstByte = elapsed()
      /** @type {Buffer[]} */
      const chunks = []
      let bytes = 0
      res.on('data', (/** @type {Buffer} */ chunk) => {
        bytes += chunk.length
        if (bytes <= MAX_BODY_BYTES) {
          chunks.push(chunk)
        }
      })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        const contentType = String(res.headers['content-type'] ?? '')
        finish({
          status: res.statusCode ?? 0,
          headers: pickHeaders(res.headers),
          text,
          bytes,
          json: contentType.includes('json') ? parseJson(text) : undefined,
        })
      })
      res.on('error', error => finish({ status: res.statusCode ?? 0, error: errorCode(error) }))
    }
    req.on('socket', socket => {
      const markConnected = () => {
        timing.connect ??= elapsed()
        ip = socket.remoteAddress ?? ip
        localPort = socket.localPort ?? 0
      }
      if (socket.connecting) {
        socket.once('lookup', (_error, address) => {
          timing.dns = elapsed()
          ip = typeof address === 'string' ? address : ip
        })
        socket.once('connect', markConnected)
        socket.once('secureConnect', () => {
          timing.tls = elapsed()
        })
      } else {
        markConnected()
      }
    })
    req.on('error', error => finish({ error: errorCode(error) }))
    if (options.body !== undefined) {
      req.write(options.body)
    }
    req.end()
  })
}

/**
 * True for a 2xx status.
 * @param {HttpResult} result
 * @returns {boolean}
 */
export function isSuccess(result) {
  return result.status >= 200 && result.status < 300
}

/**
 * The fields of a result that are safe to record for any request. The body is never included;
 * for an error, `errorBody` says what kind of error it was.
 * @param {HttpResult} result
 * @returns {Record<string, unknown>}
 */
export function summarize(result) {
  return {
    status: result.status,
    ...(result.error ? { error: result.error } : {}),
    ms: result.ms,
    ip: result.ip,
    timing: result.timing,
    headers: result.headers,
    ...(isSuccess(result) || result.status === 0 ? {} : { errorBody: errorSummary(result.text) }),
  }
}

/**
 * What an error body says, without anything it repeats from the request. Leviton's JSON errors
 * can repeat the request path, which holds the user or residence id, so only their status code,
 * name and code are kept. Of an HTML page, such as the load balancer's, only the title is kept.
 * @param {string} text
 * @returns {string}
 */
export function errorSummary(text) {
  const json = parseJson(text)
  if (isRecord(json)) {
    const error = isRecord(json.error) ? json.error : json
    const parts = ['statusCode', 'name', 'code']
      .filter(field => typeof error[field] === 'string' || typeof error[field] === 'number')
      .map(field => `${field} ${display(error[field])}`)
    return parts.length > 0 ? scrub(parts.join(', ')).slice(0, ERROR_SUMMARY_CHARS) : '<JSON without an error code>'
  }
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1]
  if (title !== undefined) {
    return scrub(title).replace(/\s+/g, ' ').trim().slice(0, ERROR_SUMMARY_CHARS)
  }
  return text.trim() === '' ? '' : `<${Buffer.byteLength(text)} bytes of text>`
}

/**
 * @param {http.IncomingHttpHeaders} headers
 * @returns {Record<string, string>}
 */
function pickHeaders(headers) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && RECORDED_HEADERS.test(name)) {
      out[name] = Array.isArray(value) ? value.join(', ') : value
    }
  }
  return out
}

/**
 * @param {Error} error
 * @returns {string}
 */
function errorCode(error) {
  return 'code' in error && typeof error.code === 'string' ? error.code : error.message
}
