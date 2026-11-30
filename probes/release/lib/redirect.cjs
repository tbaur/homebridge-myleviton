// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Loaded with `node --require` before Homebridge by the fault run and by `shadow-upgrade --fake`.
 * It points the plugin's REST client and WebSocket at the local fake Leviton server, and refuses
 * any fetch to another host, so a test run can never reach the real service.
 *
 * Environment:
 *   PROBE_FAKE_API     the fake's REST URL, http://127.0.0.1:<port>/api
 *   PROBE_FAKE_WS      the fake's WebSocket URL, ws://127.0.0.1:<port>/socket/websocket
 *   PROBE_PLUGIN_DIR   the plugin under test
 *
 * The plugin's compiled code reads `client_1.LevitonApiClient` and `websocket_1.createWebSocket`
 * from the module exports each time it uses them, so replacing those exports before the plugin
 * loads is enough.
 */
'use strict'

const path = require('node:path')

const api = process.env.PROBE_FAKE_API ?? ''
const socketUrl = process.env.PROBE_FAKE_WS ?? ''
const pluginDir = process.env.PROBE_PLUGIN_DIR ?? ''
const LOCAL = 'http://127.0.0.1:'

if (!api.startsWith(LOCAL) || !socketUrl.startsWith('ws://127.0.0.1:') || pluginDir === '') {
  throw new Error('redirect.cjs: PROBE_FAKE_API, PROBE_FAKE_WS and PROBE_PLUGIN_DIR must point at the local fake server and the plugin.')
}

const realFetch = globalThis.fetch.bind(globalThis)
/**
 * @param {string | URL | Request} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
function localOnlyFetch(input, init) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(LOCAL)) {
    return Promise.reject(new Error(`redirect.cjs refused a request outside the fake server: ${url}`))
  }
  return realFetch(input, init)
}
Object.defineProperty(globalThis, 'fetch', { value: localOnlyFetch, writable: true, configurable: true })

/**
 * Loads one of the plugin's compiled modules and checks that it exports `name` as a function.
 * @param {string} file  relative to the plugin's dist folder
 * @param {string} name
 * @returns {Record<string, unknown>}
 */
function exportsOf(file, name) {
  const loaded = /** @type {unknown} */ (require(path.join(pluginDir, 'dist', file)))
  if (typeof loaded !== 'object' || loaded === null || typeof (/** @type {Record<string, unknown>} */ (loaded))[name] !== 'function') {
    throw new Error(`redirect.cjs: ${file} in ${pluginDir} does not export ${name}.`)
  }
  return /** @type {Record<string, unknown>} */ (loaded)
}

const client = exportsOf(path.join('api', 'client.js'), 'LevitonApiClient')
// Checked above to be a function; the plugin's client takes one config object.
const BaseClient = /** @type {new (config?: Record<string, unknown>) => object} */ (client.LevitonApiClient)
client.LevitonApiClient = class FakeServerClient extends BaseClient {
  /** @param {Record<string, unknown>} [config] */
  constructor(config = {}) {
    super({ ...config, baseUrl: api })
  }
}

const websocket = exportsOf(path.join('api', 'websocket.js'), 'createWebSocket')
// Checked above to be a function; the config object is its fifth argument.
const createWebSocket = /** @type {(...args: unknown[]) => unknown} */ (websocket.createWebSocket)
websocket.createWebSocket = (/** @type {unknown[]} */ ...args) => {
  const config = typeof args[4] === 'object' && args[4] !== null ? args[4] : {}
  return createWebSocket(args[0], args[1], args[2], args[3], { ...config, socketUrl })
}
