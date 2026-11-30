/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Runs each cloud probe in probes/ briefly against the fake Leviton server.
 *
 * Each probe must finish, write its records and report, and keep personal data out of both:
 * no email, password, token, device name, serial, address or Matter code.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { FAKE_EMAIL, FAKE_PASSWORD, FakeLeviton, placeholderDevice, startFakeLeviton } from '../support/fake-leviton'
import { waitFor } from '../support/wait-for'

const PROBES = path.join(__dirname, '..', '..', 'probes')
const RUN_TIMEOUT_MS = 30_000

// Ids distinctive enough that finding one in the output can only mean it leaked.
const USER_ID = 81234567
const ACCOUNT_ID = 72345678
const RESIDENCE_ID = 63456789
const DEVICE_IDS = [54567890, 54567891] as const

/** Values in the fake's data that no probe output may contain. */
const PRIVATE_VALUES = [
  String(USER_ID),
  String(ACCOUNT_ID),
  String(RESIDENCE_ID),
  ...DEVICE_IDS.map(String),
  FAKE_PASSWORD,
  FAKE_EMAIL,
  FAKE_EMAIL.toUpperCase(),
  'User@example.com',
  'test-token-',
  'Zone One',
  'Zone Two',
  'SERIAL-0001',
  'SERIAL-0002',
  '192.0.2.10',
  '02:00:00:00:00:01',
  '00000000000',
]

interface ProbeRun {
  code: number | null
  stdout: string
  stderr: string
}

let fake: FakeLeviton
let outDir: string

/**
 * Runs a probe against the fake. `onOutput` sees stdout as it arrives, to act at the right moment.
 */
function runProbe(script: string, args: string[], options: { password?: string; onOutput?: (text: string) => void } = {}): Promise<ProbeRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(PROBES, script), ...args, '--base-url', fake.apiUrl.replace(/\/api$/, ''), '--out', outDir], {
      env: { ...process.env, LEVITON_EMAIL: FAKE_EMAIL, LEVITON_PASSWORD: options.password ?? FAKE_PASSWORD, LEVITON_BASE_URL: '', PROBES_OUTPUT_DIR: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${script} did not finish within ${RUN_TIMEOUT_MS} ms. Output so far:\n${stdout}\n${stderr}`))
    }, RUN_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      options.onOutput?.(stdout)
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('exit', code => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

/** The records of the one run of `probe` in the output folder. */
function recordsOf(probe: string): Record<string, unknown>[] {
  const file = fs.readdirSync(outDir).find(name => name.startsWith(`${probe}-`) && name.endsWith('.jsonl'))
  if (!file) {
    throw new Error(`No records from ${probe} in ${outDir}`)
  }
  return fs.readFileSync(path.join(outDir, file), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
}

/** The report of the one run of `probe`. */
function reportOf(probe: string): string {
  const file = fs.readdirSync(outDir).find(name => name.startsWith(`${probe}-`) && name.endsWith('-report.md'))
  if (!file) {
    throw new Error(`No report from ${probe} in ${outDir}`)
  }
  return fs.readFileSync(path.join(outDir, file), 'utf8')
}

/** Every output file must be free of the fake's private values; so must the console. */
function expectNoPrivateValues(run: ProbeRun): void {
  const texts = [run.stdout, run.stderr, ...fs.readdirSync(outDir).map(name => fs.readFileSync(path.join(outDir, name), 'utf8'))]
  for (const text of texts) {
    for (const value of PRIVATE_VALUES) {
      expect(text).not.toContain(value)
    }
  }
}

/**
 * Pushes a change to a device once the probe's subscription to it has reached the fake. The
 * probe prints that it is ready right after sending its subscriptions, and the fake may not have
 * read them yet; a push before that reaches no one.
 */
function pushWhenSubscribed(deviceId: number, data: Record<string, unknown>, beforePush?: () => void): Promise<void> {
  return waitFor(() => fake.subscriptions.has(String(deviceId)), `the probe to subscribe to ${deviceId}`).then(() => {
    beforePush?.()
    fake.push(deviceId, data)
  })
}

/** Calls `action` once, the first time `marker` shows up in the output. */
function once(marker: string, action: () => void): (text: string) => void {
  let done = false
  return text => {
    if (!done && text.includes(marker)) {
      done = true
      action()
    }
  }
}

beforeEach(async () => {
  fake = await startFakeLeviton([
    placeholderDevice(1, { id: DEVICE_IDS[0], residenceId: RESIDENCE_ID, power: 'ON', brightness: 40 }),
    placeholderDevice(2, { id: DEVICE_IDS[1], residenceId: RESIDENCE_ID, model: 'DW15S' }),
  ])
  fake.userId = USER_ID
  fake.accounts = [{ id: ACCOUNT_ID, primaryResidenceId: RESIDENCE_ID, residenceIds: [RESIDENCE_ID] }]
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'probes-test-'))
})

afterEach(async () => {
  await fake.close()
  fs.rmSync(outDir, { recursive: true, force: true })
})

describe('availability probe', () => {
  it('records REST, WebSocket and control checks, and a dropped long session', async () => {
    const control = http.createServer((_req, res) => {
      res.writeHead(204)
      res.end()
    })
    await new Promise<void>(resolve => control.listen(0, '127.0.0.1', resolve))
    const controlUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}/generate_204`
    try {
      const run = await runProbe('availability.mjs', ['--duration', '2500ms', '--interval', '500ms', '--control-url', controlUrl], {
        onOutput: once('ws-long-open', () => fake.dropSockets()),
      })
      expect(run.code).toBe(0)
      const checks = recordsOf('availability').map(row => `${String(row.check)}:${String(row.ok)}`)
      expect(checks).toEqual(expect.arrayContaining(['login:true', 'rest:true', 'ws-handshake:true', 'ws-long-open:true', 'control:true', 'ws-long-drop:false']))
      const report = reportOf('availability')
      expect(report).toContain('## Summary')
      expect(report).toContain('## Long WebSocket session')
      expectNoPrivateValues(run)
    } finally {
      await new Promise(resolve => control.close(resolve))
    }
  }, RUN_TIMEOUT_MS)

  it('stops after one refused sign-in, so the account cannot be locked', async () => {
    const run = await runProbe('availability.mjs', ['--duration', '5s', '--interval', '500ms', '--control-url', 'none'], { password: 'wrong-password' })
    expect(run.code).toBe(1)
    expect(fake.count('login')).toBe(1)
    expect(run.stdout).toContain('Leviton refused the sign-in (HTTP 401)')
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)

  it('treats any 4xx sign-in answer as a refusal', async () => {
    fake.failNext('login', { status: 403 })
    const run = await runProbe('availability.mjs', ['--duration', '5s', '--interval', '200ms', '--control-url', 'none'])
    expect(run.code).toBe(1)
    expect(fake.count('login')).toBe(1)
    expect(run.stdout).toContain('Leviton refused the sign-in (HTTP 403)')
  }, RUN_TIMEOUT_MS)

  it('does not sign in again every round when Leviton refuses a fresh token', async () => {
    fake.failNext('permissions', { status: 401 }, 100)
    const run = await runProbe('availability.mjs', ['--duration', '2s', '--interval', '200ms', '--control-url', 'none'])
    expect(run.code).toBe(0)
    expect(fake.count('login')).toBe(1)
    expect(run.stdout).toContain('Leviton stopped accepting the token')
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)

  it('refuses a control URL that is not http or https', async () => {
    const run = await runProbe('availability.mjs', ['--control-url', 'ftp://example.com/x'])
    expect(run.code).toBe(2)
    expect(run.stderr).toContain('--control-url must be an http or https URL')
    expect(fake.requests).toHaveLength(0)
  }, RUN_TIMEOUT_MS)
})

describe('load balancer probe', () => {
  it('tells load balancer 502s apart from healthy answers', async () => {
    fake.failNext('apiRoot', { status: 502 }, 2)
    const run = await runProbe('load-balancer.mjs', ['--duration', '1500ms', '--interval', '200ms'])
    expect(run.code).toBe(0)
    const failures = recordsOf('load-balancer').filter(row => row.check === 'api' && row.ok === false)
    expect(failures.map(row => row.outcome)).toEqual(['lb-502', 'lb-502'])
    expect(reportOf('load-balancer')).toMatch(/\| 127\.0\.0\.1 \| \d+ \| 2 \|/)
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)
})

describe('retry probe', () => {
  it('retries a failed request four ways', async () => {
    fake.failNext('apiRoot', { status: 502 })
    const run = await runProbe('retry.mjs', ['--duration', '1s', '--interval', '200ms'])
    expect(run.code).toBe(0)
    const [failure] = recordsOf('retry').filter(row => row.check === 'failure')
    expect(Object.keys(failure?.retries as object).sort()).toEqual(['new0', 'new500', 'same0', 'same500'])
    expect(reportOf('retry')).toContain('recovered: 1 of 1')
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)
})

describe('API shape probe', () => {
  it('reports the token lifetime, the device fields and how unknown ids and bad tokens are answered', async () => {
    const run = await runProbe('api-shape.mjs', ['--pause', '10ms', '--socket-wait', '1s'])
    expect(run.code).toBe(0)
    const report = reportOf('api-shape')
    expect(report).toContain('Token lifetime (ttl): 5184000 s')
    expect(report).toContain('| power | 2/2 | 2/2 | 2 | 0 |')
    expect(report).toContain('`GET /IotSwitches/0`: HTTP 404')
    expect(report).toContain('WebSocket with the real token: ready')
    expect(report).toContain('WebSocket with a bad token: no ready')
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)
})

describe('freshness probe', () => {
  it('measures how long REST takes to show a pushed change', async () => {
    let pushed: Promise<void> | undefined
    const run = await runProbe('freshness.mjs', ['--duration', '1500ms'], {
      onOutput: once('Ready.', () => {
        pushed = pushWhenSubscribed(DEVICE_IDS[0], { power: 'OFF' }, () => fake.setDeviceState(DEVICE_IDS[0], { power: 'OFF' }))
      }),
    })
    await pushed
    expect(run.code).toBe(0)
    const [sample] = recordsOf('freshness').filter(row => row.check === 'fresh')
    expect(sample).toMatchObject({ id: expect.stringMatching(/^id-\d+$/), pushed: { power: 'OFF' }, singleLagMs: expect.any(Number), listLagMs: expect.any(Number) })
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)
})

describe('sign-in probe', () => {
  it('checks the email case and the token, and asks for longer tokens only when told to', async () => {
    const run = await runProbe('sign-in.mjs', ['--try-token-changes', '--pause', '10ms'])
    expect(run.code).toBe(0)
    const report = reportOf('sign-in')
    expect(report).toContain('so the email is not case-sensitive')
    expect(report).toContain('Sign-in asking for ttl 31536000: HTTP 200, granted 5184000 s')
    // As typed, another case, and two asking for a longer lifetime, which are signed out again.
    expect(fake.count('login')).toBe(4)
    expect(fake.count('logout')).toBe(2)
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)

  it('signs in only twice without --try-token-changes', async () => {
    const run = await runProbe('sign-in.mjs', ['--pause', '10ms'])
    expect(run.code).toBe(0)
    expect(fake.count('login')).toBe(2)
    expect(fake.requests.some(request => request.method === 'PUT' || request.method === 'PATCH')).toBe(false)
  }, RUN_TIMEOUT_MS)
})

describe('WebSocket probe', () => {
  it('records every frame with the device ids replaced by aliases', async () => {
    let pushed: Promise<void> | undefined
    const run = await runProbe('websocket.mjs', ['--duration', '1s', '--wide'], {
      onOutput: once('Ready after', () => {
        pushed = pushWhenSubscribed(DEVICE_IDS[1], { power: 'ON', rssi: -40 })
      }),
    })
    await pushed
    expect(run.code).toBe(0)
    const frames = recordsOf('websocket').filter(row => row.check === 'frame').map(row => row.frame as Record<string, unknown>)
    expect(frames.map(frame => frame.type)).toEqual(expect.arrayContaining(['status', 'challenge', 'notification']))
    const notification = frames.find(frame => frame.type === 'notification')?.notification as Record<string, unknown>
    // The fake pushes only to subscribed sockets, so the push also shows the subscription worked.
    expect(notification).toMatchObject({ modelName: 'IotSwitch', modelId: expect.stringMatching(/^id-\d+$/), data: { power: 'ON', rssi: -40 } })
    expectNoPrivateValues(run)
  }, RUN_TIMEOUT_MS)
})

/** Runs `code` as an ES module in probes/lib and returns what it prints. */
function runModule(code: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: path.join(PROBES, 'lib'), stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('exit', code => (code === 0 ? resolve(stdout) : reject(new Error(stderr))))
  })
}

describe('report tables', () => {
  it('escapes backslashes and pipes, so a value cannot break out of its cell', async () => {
    const printed = await runModule(`
      import { cell } from './report.mjs'
      console.log(JSON.stringify([cell('a\\\\|b'), cell('a|b'), cell('ends\\\\'), cell('x'.repeat(10) + '\\\\', 11)]))
    `)
    expect(JSON.parse(printed)).toEqual(['a\\\\\\|b', 'a\\|b', 'ends\\\\', 'xxxxxxxxxx\\\\'])
  }, RUN_TIMEOUT_MS)
})

describe('redaction', () => {


  it('replaces secrets, aliases ids and keeps values only for allowlisted fields', async () => {
    const printed = await runModule(`
      import { addSecret, describe, scrub } from './redact.mjs'
      addSecret('Secret"Pass', 'user@example.com')
      const record = { id: 1001, name: 'Zone One', serial: 'SERIAL-0001', localIP: '192.0.2.10', power: 'ON', brightness: 40, residenceId: 100, nested: { modelId: 1001, label: 'Zone Three' }, list: [{ id: 1002 }] }
      console.log(JSON.stringify({
        scrubbed: scrub(JSON.stringify({ password: 'Secret"Pass', email: 'USER@example.com' })),
        described: describe(record),
      }))
    `)
    const { scrubbed, described } = JSON.parse(printed) as { scrubbed: string; described: unknown }
    expect(scrubbed).toBe('{"password":"[redacted]","email":"[redacted]"}')
    expect(described).toEqual({
      id: 'id-1',
      name: '<string>',
      serial: '<string>',
      localIP: '<string>',
      power: 'ON',
      brightness: 40,
      residenceId: 'id-2',
      nested: { modelId: 'id-1', label: '<string>' },
      list: [{ id: 'id-3' }],
    })
  }, RUN_TIMEOUT_MS)
})

describe('every probe', () => {
  it('refuses a base URL that is neither my.leviton.com nor a local server', async () => {
    const child = spawn(process.execPath, [path.join(PROBES, 'websocket.mjs'), '--base-url', 'https://example.com'], {
      env: { ...process.env, LEVITON_EMAIL: FAKE_EMAIL, LEVITON_PASSWORD: FAKE_PASSWORD },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    const code = await new Promise(resolve => child.on('exit', resolve))
    expect(code).toBe(2)
    expect(stderr).toContain('--base-url must be https://my.leviton.com or a local test server')
    expect(fake.requests).toHaveLength(0)
  }, RUN_TIMEOUT_MS)
})
