// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Loads the fake Leviton server from tests/support/fake-leviton.ts, the same one the integration
 * tests use. It is compiled with the repo's TypeScript into probes/output/.build, which git
 * ignores, so that its `ws` import resolves from the repo's node_modules.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRecord } from '../../lib/json.mjs'

/** The repository root. */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))

const SOURCE = path.join(REPO_ROOT, 'tests', 'support', 'fake-leviton.ts')
const BUILD_DIR = path.join(REPO_ROOT, 'probes', 'output', '.build')
const COMPILED = path.join(BUILD_DIR, 'tests', 'support', 'fake-leviton.js')

/**
 * The parts of a fake device the release tools use. See FakeDevice in tests/support/fake-leviton.ts.
 * @typedef {object} FakeDevice
 * @property {number} id
 * @property {string} name
 * @property {string} model
 * @property {'ON' | 'OFF'} power
 * @property {number} brightness
 */

/**
 * The parts of the fake server the release tools use. See FakeLeviton in tests/support/fake-leviton.ts.
 * @typedef {object} FakeLeviton
 * @property {string} apiUrl
 * @property {string} wsUrl
 * @property {Map<number, FakeDevice>} devices
 * @property {{ until: number, rate: number, status?: number } | null} burst
 * @property {(times?: number, status?: number) => void} rejectUpgrades
 * @property {() => void} revokeTokens
 * @property {() => void} dropSockets
 * @property {(deviceId: number, data: Record<string, unknown>) => void} push
 * @property {(deviceId: number, change: { power?: 'ON' | 'OFF', brightness?: number }) => void} setDeviceState
 * @property {() => Promise<void>} close
 */

/**
 * @typedef {object} FakeModule
 * @property {(devices?: FakeDevice[]) => Promise<FakeLeviton>} startFakeLeviton
 * @property {(n: number, overrides?: Partial<FakeDevice>) => FakeDevice} placeholderDevice
 * @property {string} FAKE_EMAIL
 * @property {string} FAKE_PASSWORD
 */

/**
 * Compiles the fake and loads it. It is compiled every time, because it also imports code
 * from src/, and a few seconds are nothing next to a run of minutes.
 * @returns {FakeModule}
 */
export function loadFake() {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true })
  const tsc = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  execFileSync(process.execPath, [
    tsc, SOURCE, '--ignoreConfig',
    '--outDir', BUILD_DIR, '--rootDir', REPO_ROOT,
    '--module', 'nodenext', '--moduleResolution', 'nodenext', '--target', 'ES2022',
    '--resolveJsonModule', '--skipLibCheck', '--types', 'node',
  ], { cwd: REPO_ROOT, stdio: 'inherit', timeout: 120_000 })
  const loaded = /** @type {unknown} */ (createRequire(import.meta.url)(COMPILED))
  if (!isRecord(loaded) || typeof loaded.startFakeLeviton !== 'function' || typeof loaded.placeholderDevice !== 'function'
    || typeof loaded.FAKE_EMAIL !== 'string' || typeof loaded.FAKE_PASSWORD !== 'string') {
    throw new Error(`${COMPILED} does not export the fake Leviton server.`)
  }
  // The checks above cover the exports; the method signatures come from the TypeScript source.
  return /** @type {FakeModule} */ (loaded)
}
