#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Fault run: a real Homebridge with the plugin, against the fake Leviton server, with injected
 * failures: REST 502 bursts in which about half the requests fail, WebSocket drops with code
 * 1006, refused socket upgrades, and revoked tokens. Meanwhile switches change at the wall and
 * HomeKit sends writes.
 *
 * It checks three things:
 * - After each quiet period, HomeKit agrees with every switch.
 * - A write that HomeKit reports as done really reached the switch.
 * - Homebridge stays up, stops cleanly, and keeps every accessory in its cache.
 *
 * Nothing leaves this machine: the plugin's REST client and WebSocket are pointed at the fake,
 * and any fetch to another host is refused. Everything is placeholder data.
 */

import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { UsageError, formatDuration, parseCommandLine, parseDuration, run, sleep, stopSignal } from '../lib/cli.mjs'
import { isRecord, messageOf } from '../lib/json.mjs'
import { fileStamp, outputDir, say } from '../lib/output.mjs'
import { REPO_ROOT, loadFake } from './lib/fake.mjs'
import { freePort, hap, randomPin, readLights, startHomebridge, writeConfig } from './lib/homebridge.mjs'

const USAGE = `
Fault run: a real Homebridge with the plugin against the fake Leviton server, with injected
failures, checking that HomeKit stays right. Nothing leaves this machine.

Usage:
  node probes/release/fault-run.mjs [--plugin <dir>] [--duration 2h] [--port <port>]
  npm run fault-run -- --duration 30m

Options:
  --plugin <dir>     The plugin to test, with a built dist/ (default: this repo).
  --duration <time>  How long to drive faults (default 2h), then a final quiet check.
  --port <port>      The bridge port (default: a free port).
  --out <dir>        Where to create the run folder (default probes/output).
  -h, --help         Show this help.`

const DEVICE_COUNT = 10
/** A quiet period starts this long after the last one ended. */
const QUIET_EVERY_MS = 10 * 60_000
/** Long enough for polling to catch up with silent changes. */
const QUIET_FOR_MS = 150_000
/** HomeKit gives up on a write after about 10 s; the plugin's budget is 8 s. */
const SLOW_WRITE_MS = 9000

/**
 * @param {number} min
 * @param {number} max
 */
const between = (min, max) => min + Math.random() * (max - min)
/**
 * @template T
 * @param {T[]} items
 * @returns {T}
 */
const pick = items => {
  const item = items[Math.floor(Math.random() * items.length)]
  if (item === undefined) {
    throw new Error('pick() needs a list with items')
  }
  return item
}

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: {
      plugin: { type: 'string', default: REPO_ROOT },
      duration: { type: 'string', default: '2h' },
      port: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  }), false)
  const plugin = path.resolve(values.plugin)
  if (!fs.existsSync(path.join(plugin, 'dist', 'index.js'))) {
    throw new UsageError(`--plugin must be a plugin folder with a built dist/: ${plugin}`)
  }
  const durationMs = parseDuration(values.duration, 'duration')
  const port = values.port === undefined ? await freePort() : Number(values.port)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new UsageError(`--port must be a port number from 1024 to 65535, not "${values.port}".`)
  }

  const runDir = path.join(outputDir(values.out), `fault-run-${fileStamp()}`)
  const storage = path.join(runDir, 'storage')
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 })
  const reportLines = /** @type {string[]} */ ([])
  /** @param {string} line */
  const log = line => {
    const text = `${new Date().toISOString()} ${line}`
    reportLines.push(text)
    say(text)
  }
  /** @type {string[]} */
  const problems = []
  /** @param {string} text */
  const problem = text => {
    problems.push(text)
    log(`PROBLEM ${text}`)
  }

  const { startFakeLeviton, placeholderDevice, FAKE_EMAIL, FAKE_PASSWORD } = loadFake()
  const devices = Array.from({ length: DEVICE_COUNT }, (_, i) => placeholderDevice(i + 1, (i + 1) % 3 === 0 ? { model: 'DW15S' } : {}))
  const fake = await startFakeLeviton(devices)
  const deviceByName = new Map([...fake.devices.values()].map(device => [device.name, device]))
  /** @param {string} name */
  const deviceNamed = name => {
    const device = deviceByName.get(name)
    if (!device) {
      throw new Error(`No fake device named ${name}`)
    }
    return device
  }
  /** @param {{ model: string }} device */
  const dims = device => device.model !== 'DW15S'

  const pin = randomPin()
  writeConfig(storage, { port, pin, name: 'Fault Run Bridge', platform: { email: FAKE_EMAIL, password: FAKE_PASSWORD, connectivitySensor: true } })
  const homebridge = startHomebridge({ storage, plugin, logFile: path.join(runDir, 'homebridge.log'), fake: { api: fake.apiUrl, ws: fake.wsUrl }, insecure: true })
  void homebridge.done.then(({ code, signal }) => log(`Homebridge exited: code ${code} signal ${signal}`))
  // A second Ctrl-C exits at once; do not leave Homebridge running behind.
  process.on('exit', () => homebridge.kill())
  const stop = stopSignal()

  /** @type {Map<string, number>} device name -> time of the last change or write */
  const lastEvent = new Map()
  const stats = { switchChanges: 0, silentChanges: 0, writes: 0, writesOk: 0, writesFailed: 0, slowWrites: 0, drops: 0, bursts: 0, revokes: 0, quietChecks: 0 }
  /** @type {number[]} */
  const rssKb = []

  const quietCheck = async () => {
    stats.quietChecks++
    const lights = await readLights(port, pin)
    let mismatches = 0
    for (const [name, device] of deviceByName) {
      const light = lights.get(name)
      if (!light) {
        mismatches++
        problem(`quiet check: ${name} is missing from HomeKit`)
        continue
      }
      // HAP reports On as true/false or 1/0.
      const wantOn = device.power === 'ON'
      if (Boolean(light.on.value) !== wantOn) {
        mismatches++
        problem(`quiet check: ${name} is ${light.on.value ? 'on' : 'off'} in HomeKit and ${device.power} at the switch`)
      }
      if (light.brightness && dims(device) && wantOn && light.brightness.value !== device.brightness) {
        mismatches++
        problem(`quiet check: ${name} is at ${String(light.brightness.value)}% in HomeKit and ${device.brightness}% at the switch`)
      }
    }
    log(`quiet check ${stats.quietChecks}: ${mismatches} mismatches`)
  }

  const homekitWrite = async () => {
    const name = pick([...deviceByName.keys()])
    const device = deviceNamed(name)
    const light = (await readLights(port, pin)).get(name)
    if (!light) {
      problem(`write: ${name} is missing from HomeKit`)
      return
    }
    const useLevel = light.brightness !== undefined && dims(device) && Math.random() < 0.4
    const iid = useLevel && light.brightness ? light.brightness.iid : light.on.iid
    const value = useLevel ? Math.round(between(5, 100)) : Math.random() < 0.5
    const started = Date.now()
    lastEvent.set(name, started)
    stats.writes++
    const res = await hap(port, pin, 'PUT', '/characteristics', { characteristics: [{ aid: light.aid, iid, value }] })
    const took = Date.now() - started
    if (took > SLOW_WRITE_MS) {
      stats.slowWrites++
      problem(`write to ${name} took ${took} ms`)
    }
    const statuses = isRecord(res.body) && Array.isArray(res.body.characteristics) ? res.body.characteristics.filter(isRecord) : []
    const ok = res.status === 204 || (res.status === 207 && statuses.every(entry => !entry.status))
    if (!ok) {
      stats.writesFailed++
      return
    }
    stats.writesOk++
    // A write HomeKit reports as done must have reached the switch, unless something newer changed it.
    await sleep(300)
    if ((lastEvent.get(name) ?? 0) !== started) {
      return
    }
    const reached = useLevel ? device.brightness === value : (device.power === 'ON') === value
    if (!reached) {
      problem(`write to ${name} (${useLevel ? 'level' : 'on'}=${String(value)}) was reported done, but the switch is ${device.power} ${device.brightness}%`)
    }
  }

  const switchChange = () => {
    const name = pick([...deviceByName.keys()])
    const device = deviceNamed(name)
    const power = Math.random() < 0.5 ? 'ON' : 'OFF'
    const brightness = dims(device) ? Math.round(between(5, 100)) : undefined
    fake.setDeviceState(device.id, { power, ...(brightness === undefined ? {} : { brightness }) })
    lastEvent.set(name, Date.now())
    // Most changes are pushed; some are not, as when Leviton misses a push, and only polling finds them.
    if (Math.random() < 0.9) {
      fake.push(device.id, { power, ...(brightness === undefined ? {} : { brightness }) })
      stats.switchChanges++
    } else {
      stats.silentChanges++
    }
  }

  const sampleMemory = () => {
    try {
      rssKb.push(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(homebridge.pid)], { timeout: 5000 }).toString().trim()))
    } catch (error) {
      if (!homebridge.exited()) {
        log(`could not read memory use: ${messageOf(error)}`)
      }
    }
  }

  try {
    // Wait for Homebridge to publish every accessory.
    let published = 0
    for (let i = 0; i < 60 && !homebridge.exited() && published < DEVICE_COUNT; i++) {
      await sleep(1000)
      published = await readLights(port, pin).then(lights => lights.size, () => 0)
    }
    if (published < DEVICE_COUNT) {
      problem(`Homebridge published ${published} of ${DEVICE_COUNT} accessories within 60 s`)
      return 1
    }
    log(`Homebridge is up with ${published} lights. Driving faults for ${formatDuration(durationMs)}.`)

    const endAt = Date.now() + durationMs
    let nextBurst = Date.now() + between(1, 3) * 60_000
    let nextDrop = Date.now() + between(60, 300) * 1000
    let nextRevoke = Date.now() + between(20, 40) * 60_000
    let nextQuiet = Date.now() + QUIET_EVERY_MS
    let quietUntil = 0
    let lastMinute = -1

    while (Date.now() < endAt && !homebridge.exited() && !stop.aborted) {
      const now = Date.now()
      try {
        if (quietUntil === 0 && now >= nextQuiet) {
          quietUntil = now + QUIET_FOR_MS
          fake.burst = null
          log('quiet period starts')
        }
        if (quietUntil !== 0) {
          if (now >= quietUntil) {
            await quietCheck()
            quietUntil = 0
            nextQuiet = Date.now() + QUIET_EVERY_MS
          }
        } else {
          if (now >= nextBurst) {
            // A 502 burst: about half of REST requests fail for 20 to 90 seconds.
            fake.burst = { until: now + between(20, 90) * 1000, rate: 0.5 }
            nextBurst = now + between(6, 15) * 60_000
            stats.bursts++
            log('502 burst starts')
          }
          if (now >= nextDrop) {
            fake.dropSockets()
            stats.drops++
            if (Math.random() < 0.15) {
              fake.rejectUpgrades(2)
            }
            nextDrop = now + between(30, 400) * 1000
          }
          if (now >= nextRevoke) {
            fake.revokeTokens()
            stats.revokes++
            log('tokens revoked')
            nextRevoke = now + between(20, 40) * 60_000
          }
          if (Math.random() < 0.15) {
            switchChange()
          }
          if (Math.random() < 0.25) {
            await homekitWrite()
          }
        }
      } catch (error) {
        // After Ctrl-C, Homebridge is stopping too, so a failed check means nothing.
        if (!stop.aborted) {
          problem(`driver error: ${messageOf(error)}`)
        }
      }
      const minute = Math.floor(now / 60_000)
      if (minute !== lastMinute) {
        lastMinute = minute
        sampleMemory()
      }
      await sleep(1000, stop)
    }
    if (!homebridge.exited() && !stop.aborted) {
      fake.burst = null
      log('final quiet period')
      await sleep(QUIET_FOR_MS, stop)
      if (!stop.aborted && !homebridge.exited()) {
        await quietCheck()
      }
    }
    if (stop.aborted) {
      log('stopped with Ctrl-C before the end, so this run proves nothing')
    } else if (homebridge.exited()) {
      problem('Homebridge exited during the run')
    } else if (stats.quietChecks === 0) {
      problem('the run ended without a quiet check')
    }
  } finally {
    const stopped = await homebridge.stop()
    if (stopped.killed) {
      problem('Homebridge did not stop within 30 s of SIGINT')
    }
    await fake.close()
    const cacheFile = path.join(storage, 'accessories', 'cachedAccessories')
    const cached = fs.existsSync(cacheFile) ? /** @type {unknown} */ (JSON.parse(fs.readFileSync(cacheFile, 'utf8'))) : []
    // Every light, plus the connectivity sensor.
    if (!Array.isArray(cached) || cached.length !== DEVICE_COUNT + 1) {
      problem(`the cache holds ${Array.isArray(cached) ? cached.length : 'no'} accessories after shutdown, not ${DEVICE_COUNT + 1}`)
    }
    const text = fs.readFileSync(path.join(runDir, 'homebridge.log'), 'utf8')
    const count = (/** @type {RegExp} */ pattern) => (text.match(pattern) ?? []).length
    log(`stats ${JSON.stringify({ ...stats, rssFirstKb: rssKb[0], rssMaxKb: rssKb.length ? Math.max(...rssKb) : undefined, rssLastKb: rssKb[rssKb.length - 1] })}`)
    log(`log lines: errors ${count(/\[error\]|ERROR|Error:/g)}, removed accessories ${count(/Removing|unregister/gi)}, stopped polling ${count(/Stopped polling/g)}, sign-in failures ${count(/Could not sign in/g)}, unhandled ${count(/unhandled/gi)}, slow writes ${count(/slow to respond|didn't respond/g)}`)
    log(stop.aborted ? 'RESULT: stopped' : problems.length === 0 ? 'RESULT: no problems' : `RESULT: ${problems.length} problems`)
    fs.writeFileSync(path.join(runDir, 'report.txt'), `${reportLines.join('\n')}\n`, { mode: 0o600 })
    say(`\nRun folder: ${runDir}`)
  }
  if (stop.aborted) {
    return 130
  }
  return problems.length === 0 ? 0 : 1
})
