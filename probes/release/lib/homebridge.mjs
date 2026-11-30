// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Runs a throwaway Homebridge with one copy of the plugin, bound to the loopback interface so it
 * can never be paired with a Home, and talks to it over the HAP HTTP API in insecure mode.
 */

import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRecord, numberOf, stringOf } from '../../lib/json.mjs'
import { REPO_ROOT } from './fake.mjs'

const REDIRECT = fileURLToPath(new URL('./redirect.cjs', import.meta.url))
const STOP_WAIT_MS = 30_000
const HAP_TIMEOUT_MS = 15_000
const CONFIG_LOADED = 'Loaded config.json'
const CONFIG_LOAD_WAIT_MS = 60_000

/**
 * A random setup code for a throwaway bridge, so that no one else on this machine can pair with
 * it. HomeKit refuses codes with one repeated digit and the two runs of 1 to 8.
 * @returns {string}
 */
export function randomPin() {
  for (;;) {
    const digits = Array.from({ length: 8 }, () => randomInt(10)).join('')
    if (!/^(\d)\1{7}$/.test(digits) && digits !== '12345678' && digits !== '87654321') {
      return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`
    }
  }
}

/** @returns {string} the Homebridge entry point installed in the repo */
function homebridgeBin() {
  const bin = path.join(REPO_ROOT, 'node_modules', 'homebridge', 'bin', 'homebridge.js')
  if (!fs.existsSync(bin)) {
    throw new Error(`Homebridge is not installed at ${bin}. Run npm ci in the repo first.`)
  }
  return bin
}

/**
 * The name of the loopback interface: lo0 on macOS, lo on Linux.
 * @returns {string}
 */
function loopbackInterface() {
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (addresses?.some(address => address.internal && address.family === 'IPv4')) {
      return name
    }
  }
  throw new Error('No loopback interface was found.')
}

/**
 * A TCP port that is free right now.
 * @returns {Promise<number>}
 */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/**
 * A placeholder bridge id (MAC form) that differs per port, so two runs never share one.
 * @param {number} port
 * @returns {string}
 */
function bridgeId(port) {
  const hex = (/** @type {number} */ n) => n.toString(16).padStart(2, '0').toUpperCase()
  return `02:00:00:00:${hex((port >> 8) & 0xff)}:${hex(port & 0xff)}`
}

/**
 * Writes a Homebridge config.json, readable by the current user only.
 * @param {string} storage
 * @param {{ port: number, pin: string, name: string, platform: Record<string, unknown> }} options
 * @returns {string} the config file
 */
export function writeConfig(storage, { port, pin, name, platform }) {
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 })
  const config = {
    bridge: { name, username: bridgeId(port), port, pin, bind: [loopbackInterface()] },
    platforms: [{ platform: 'MyLevitonDecoraSmart', name: 'My Leviton', ...platform }],
  }
  const file = path.join(storage, 'config.json')
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  return file
}

/**
 * Deletes a config file as soon as Homebridge has read it, which it does once at startup, so
 * that credentials in it stay on disk for seconds only. Gives up waiting after a minute, or when
 * Homebridge exits, and deletes the file then.
 * @param {string} configFile
 * @param {string} logFile  Homebridge's log
 * @param {RunningHomebridge} homebridge
 * @returns {Promise<void>}
 */
export async function deleteConfigOnceLoaded(configFile, logFile, homebridge) {
  const giveUpAt = Date.now() + CONFIG_LOAD_WAIT_MS
  while (Date.now() < giveUpAt && !homebridge.exited()) {
    if (fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes(CONFIG_LOADED)) {
      break
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  fs.rmSync(configFile, { force: true })
}

/**
 * @typedef {object} RunningHomebridge
 * @property {number | undefined} pid
 * @property {() => boolean} exited
 * @property {Promise<{ code: number | null, signal: string | null }>} done
 * @property {() => Promise<{ code: number | null, signal: string | null, killed: boolean }>} stop
 *   SIGINT, as a restart does, so Homebridge saves its accessory cache; SIGKILL after 30 s
 * @property {() => void} kill  SIGKILL at once, for a process 'exit' handler
 */

/**
 * Starts Homebridge.
 * @param {object} options
 * @param {string} options.storage  the -U folder, with config.json
 * @param {string} options.plugin  the plugin folder
 * @param {string} options.logFile
 * @param {{ api: string, ws: string } | null} options.fake  point the plugin at this fake server
 * @param {boolean} [options.insecure]  allow the HAP HTTP API with the PIN (-I)
 * @returns {RunningHomebridge}
 */
export function startHomebridge({ storage, plugin, logFile, fake, insecure = false }) {
  const args = [
    ...(fake ? ['--require', REDIRECT] : []),
    homebridgeBin(), '-U', storage, '-P', plugin, '--strict-plugin-resolution', '-D', '-Q',
    ...(insecure ? ['-I'] : []),
  ]
  const log = fs.openSync(logFile, 'a', 0o600)
  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...(fake ? { PROBE_FAKE_API: fake.api, PROBE_FAKE_WS: fake.ws, PROBE_PLUGIN_DIR: plugin } : {}) },
    stdio: ['ignore', log, log],
  })
  fs.closeSync(log)
  let hasExited = false
  /** @type {Promise<{ code: number | null, signal: string | null }>} */
  const done = new Promise(resolve => {
    child.once('exit', (code, signal) => {
      hasExited = true
      resolve({ code, signal })
    })
  })
  return {
    pid: child.pid,
    exited: () => hasExited,
    done,
    kill() {
      if (!hasExited) {
        child.kill('SIGKILL')
      }
    },
    async stop() {
      if (hasExited) {
        return { ...(await done), killed: false }
      }
      child.kill('SIGINT')
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer
      /** @type {Promise<'timeout'>} */
      const timedOut = new Promise(resolve => {
        timer = setTimeout(() => resolve('timeout'), STOP_WAIT_MS)
      })
      const first = await Promise.race([done, timedOut])
      clearTimeout(timer)
      if (first === 'timeout') {
        child.kill('SIGKILL')
        return { ...(await done), killed: true }
      }
      return { ...(await done), killed: false }
    },
  }
}

/**
 * One HAP request to the bridge's HTTP API (insecure mode).
 * @param {number} port
 * @param {string} pin  the bridge's setup code
 * @param {string} method
 * @param {string} urlPath
 * @param {unknown} [body]
 * @returns {Promise<{ status: number, body: unknown }>}
 */
export function hap(port, pin, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body)
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      timeout: HAP_TIMEOUT_MS,
      headers: { Authorization: pin, 'Content-Type': 'application/hap+json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (/** @type {string} */ chunk) => {
        text += chunk
      })
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode ?? 0, body: text ? /** @type {unknown} */ (JSON.parse(text)) : null })
        } catch (error) {
          reject(new Error(`HAP ${method} ${urlPath} answered ${res.statusCode ?? 0} with a body that is not JSON`, { cause: error }))
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`HAP ${method} ${urlPath} timed out`)))
    req.on('error', reject)
    if (data) {
      req.write(data)
    }
    req.end()
  })
}

/**
 * @typedef {object} HomeKitLight  one accessory, as HomeKit sees it
 * @property {number} aid
 * @property {{ iid: number, value: unknown }} on
 * @property {{ iid: number, value: unknown } | undefined} brightness
 */

/** HAP characteristic and service types, short form. */
const TYPE = { accessoryInformation: '3E', name: '23', on: '25', brightness: '8' }

/**
 * Reads every accessory with an On characteristic, by name.
 * @param {number} port
 * @param {string} pin
 * @returns {Promise<Map<string, HomeKitLight>>}
 */
export async function readLights(port, pin) {
  const { body } = await hap(port, pin, 'GET', '/accessories')
  /** @type {Map<string, HomeKitLight>} */
  const lights = new Map()
  const accessories = isRecord(body) && Array.isArray(body.accessories) ? body.accessories.filter(isRecord) : []
  for (const accessory of accessories) {
    /** @type {string | undefined} */
    let name
    /** @type {HomeKitLight['on'] | undefined} */
    let on
    /** @type {HomeKitLight['brightness']} */
    let brightness
    const services = Array.isArray(accessory.services) ? accessory.services.filter(isRecord) : []
    for (const service of services) {
      const characteristics = Array.isArray(service.characteristics) ? service.characteristics.filter(isRecord) : []
      for (const characteristic of characteristics) {
        const type = shortType(characteristic.type)
        const iid = numberOf(characteristic.iid)
        if (shortType(service.type) === TYPE.accessoryInformation && type === TYPE.name) {
          name = stringOf(characteristic.value)
        } else if (type === TYPE.on && iid !== undefined) {
          on = { iid, value: characteristic.value }
        } else if (type === TYPE.brightness && iid !== undefined) {
          brightness = { iid, value: characteristic.value }
        }
      }
    }
    const aid = numberOf(accessory.aid)
    if (name !== undefined && on && aid !== undefined) {
      lights.set(name, { aid, on, brightness })
    }
  }
  return lights
}

/**
 * 00000025-0000-1000-8000-0026BB765291 becomes 25.
 * @param {unknown} type
 * @returns {string}
 */
function shortType(type) {
  return String(type).split('-')[0]?.replace(/^0+/, '').toUpperCase() ?? ''
}
