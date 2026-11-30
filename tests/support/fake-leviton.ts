/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview A local stand-in for the My Leviton REST API and WebSocket.
 *
 * It listens on 127.0.0.1 only and copies the behavior measured against the
 * real service:
 * - `GET /Residences/{id}/iotSwitches` and `GET /IotSwitches/{id}` return the same record
 * - an unknown device id answers 404 MODEL_NOT_FOUND; an unknown residence or a bad token answers 401
 * - the socket sends `status: not ready`, then a challenge, then `status: ready` for a valid token
 * - for a bad token the socket goes silent: no close and no ready
 * - load balancer failures are HTML with `server: awselb/2.0`
 * - without a token, `GET /api/` answers the app's 404 JSON and `GET /` a redirect, which the probes use as a health check
 * - a device write is echoed on the socket in the shapes Leviton uses (see {@link commandEchoes})
 *
 * Tests script failures with {@link FakeLeviton.failNext}, {@link FakeLeviton.rejectUpgrades}
 * and {@link FakeLeviton.dropSockets}. All data is placeholder data.
 */

import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import WebSocket, { WebSocketServer } from 'ws'
import { rawDataToText } from '../../src/api/websocket'

export const FAKE_EMAIL = 'user@example.com'
export const FAKE_PASSWORD = 'test-password'
export const FAKE_USER_ID = 1
export const FAKE_ACCOUNT_ID = 10
export const FAKE_RESIDENCE_ID = 100

export interface FakeAccount {
  id: number
  primaryResidenceId: number | null
  /** Residences in the order the account's residence list returns them. */
  residenceIds: number[]
}

export interface FakeDevice {
  id: number
  name: string
  serial: string
  model: string
  manufacturer: string
  version: string
  power: 'ON' | 'OFF'
  brightness: number
  minLevel: number
  maxLevel: number
  connected: boolean
  deleted: boolean
  lastUpdated: string
  /** Fields the real record also carries that must never reach the accessory cache. */
  residenceId: number
  localIP: string
  mac: string
  lat: number
  long: number
  matterManualCode: string
}

/** Requests the fake can be told to fail, matched by what the plugin calls. */
export type FakeRoute =
  | 'login'
  | 'permissions'
  | 'account'
  | 'residences'
  | 'devices'
  | 'deviceStatus'
  | 'setDevice'
  | 'apiRoot'
  | 'siteRoot'
  | 'logout'

export interface FakeFault {
  /** HTTP status to answer with. Default 502. */
  status?: number
  /** Wait this long before answering, to exceed a client timeout. */
  delayMs?: number
  /** Replace the body. Default: the load balancer's HTML page for 5xx, JSON for anything else. */
  body?: string
  /** Only a request to exactly this path takes the fault, e.g. `/api/Residences/101/iotSwitches`. */
  path?: string
  /** Answer normally once `delayMs` has passed, instead of with an error. */
  passThrough?: boolean
  /** For a device write: Leviton applies it and echoes it on the socket, but the answer is this fault. */
  applied?: boolean
}

export interface FakeRequest {
  route: FakeRoute | 'unknown'
  method: string
  path: string
  authorization: string | undefined
  body: unknown
}

const STATUS_TEXT: Record<number, string> = {
  502: 'Bad Gateway',
  503: 'Service Temporarily Unavailable',
  504: 'Gateway Time-out',
}

/** The client_id that Leviton adds to the echo of a command from an API client. */
const FAKE_CLIENT_ID = 'test-client'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The socket updates Leviton sends when it takes a device write, as recorded from the real
 * service. Each is marked with the API client's client_id and shows part of the command:
 * - power alone: one update with the power
 * - level alone: one update with the level
 * - ON with a level, to a light that was off: one update with both, and one with the power
 * - ON with a level, to a light that was on: one update with the level, and one with the power
 */
export function commandEchoes(write: { power?: 'ON' | 'OFF'; brightness?: number }, wasOn: boolean): Array<Record<string, unknown>> {
  const { power, brightness } = write
  if (brightness === undefined) {
    return power === undefined ? [] : [{ power }]
  }
  if (power === undefined) {
    return [{ brightness }]
  }
  return wasOn ? [{ brightness }, { power }] : [{ power, brightness }, { power }]
}

/** The HTML page the load balancer sends with a 5xx. */
function loadBalancerPage(status: number): { reason: string; html: string } {
  const reason = STATUS_TEXT[status] ?? 'Error'
  const title = `${status} ${reason}`
  return { reason, html: `<html> <head><title>${title}</title></head> <body> <center><h1>${title}</h1></center> </body> </html>` }
}

/** A placeholder dimmer numbered `n`: id 1000 + n, "Zone N", SERIAL-000N. */
export function placeholderDevice(n: number, overrides: Partial<FakeDevice> = {}): FakeDevice {
  return {
    id: 1000 + n,
    name: `Zone ${n}`,
    serial: `SERIAL-${String(n).padStart(4, '0')}`,
    model: 'DW6HD',
    manufacturer: 'Leviton',
    version: '1.0.0',
    power: 'OFF',
    brightness: 50,
    minLevel: 1,
    maxLevel: 100,
    connected: true,
    deleted: false,
    lastUpdated: new Date().toISOString(),
    residenceId: FAKE_RESIDENCE_ID,
    localIP: '192.0.2.10',
    mac: '02:00:00:00:00:01',
    lat: 0,
    long: 0,
    matterManualCode: '00000000000',
    ...overrides,
  }
}

/** Placeholder devices: a dimmer and a switch. */
export function defaultDevices(): FakeDevice[] {
  const now = new Date().toISOString()
  return [
    {
      id: 1001,
      name: 'Zone One',
      serial: 'SERIAL-0001',
      model: 'DW6HD',
      manufacturer: 'Leviton',
      version: '1.0.0',
      power: 'ON',
      brightness: 40,
      minLevel: 1,
      maxLevel: 100,
      connected: true,
      deleted: false,
      lastUpdated: now,
      residenceId: FAKE_RESIDENCE_ID,
      localIP: '192.0.2.10',
      mac: '02:00:00:00:00:01',
      lat: 0,
      long: 0,
      matterManualCode: '00000000000',
    },
    {
      id: 1002,
      name: 'Zone Two',
      serial: 'SERIAL-0002',
      model: 'DW15S',
      manufacturer: 'Leviton',
      version: '1.0.0',
      power: 'OFF',
      brightness: 0,
      minLevel: 1,
      maxLevel: 100,
      connected: true,
      deleted: false,
      lastUpdated: now,
      residenceId: FAKE_RESIDENCE_ID,
      localIP: '192.0.2.11',
      mac: '02:00:00:00:00:02',
      lat: 0,
      long: 0,
      matterManualCode: '00000000000',
    },
  ]
}

export class FakeLeviton {
  readonly devices = new Map<number, FakeDevice>()
  /** Residential accounts the person has, each with its residences. Devices belong to a residence by `residenceId`. */
  accounts: FakeAccount[] = [{ id: FAKE_ACCOUNT_ID, primaryResidenceId: FAKE_RESIDENCE_ID, residenceIds: [FAKE_RESIDENCE_ID] }]
  /** Residences shared with the person directly, through a permission with `residenceId` and no account. */
  sharedResidenceIds: number[] = []
  /** Every REST request, in arrival order. */
  readonly requests: FakeRequest[] = []
  /** Socket upgrade attempts, including rejected ones. */
  upgradeAttempts = 0
  /** When true, a device write is echoed to subscribed sockets the way Leviton does it (see {@link commandEchoes}). */
  echoWrites = true
  /** The account password Leviton accepts. Change it to simulate a password change. */
  password = FAKE_PASSWORD
  /** Tokens the socket goes silent on (REST still accepts them). */
  readonly silentSocketTokens = new Set<string>()
  /** The most recently issued token. */
  latestToken = ''
  /** The person's id in the sign-in answer. */
  userId = FAKE_USER_ID
  /**
   * While `Date.now()` is before `until`, this share of REST requests fail with `status` (502 by
   * default), at random, as during a load balancer burst. Faults queued with {@link failNext} come first.
   */
  burst: { until: number; rate: number; status?: number } | null = null

  private readonly server: http.Server
  private readonly wss = new WebSocketServer({ noServer: true })
  private readonly tokens = new Set<string>()
  /** Sockets that signed in, with the device ids each subscribed to. */
  private readonly socketSubscriptions = new Map<WebSocket, Set<string>>()
  private readonly faults = new Map<FakeRoute, FakeFault[]>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private readonly rawSockets = new Set<Socket>()
  private upgradeRejections: number[] = []
  private tokenCount = 0
  private port = 0

  constructor(devices: FakeDevice[] = defaultDevices()) {
    for (const device of devices) {
      this.devices.set(device.id, device)
    }
    this.server = http.createServer((req, res) => this.handle(req, res))
    this.server.on('connection', socket => {
      this.rawSockets.add(socket)
      socket.on('close', () => this.rawSockets.delete(socket))
    })
    this.server.on('upgrade', (req, socket, head) => this.upgrade(req, socket as Socket, head))
    this.wss.on('connection', ws => this.onSocket(ws))
  }

  /** Starts listening on a free local port. */
  async start(): Promise<this> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve))
    this.port = (this.server.address() as AddressInfo).port
    return this
  }

  get apiUrl(): string {
    return `http://127.0.0.1:${this.port}/api`
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.port}/socket/websocket`
  }

  /** Device ids subscribed on sockets that are still open and signed in. */
  get subscriptions(): Set<string> {
    const ids = new Set<string>()
    for (const subscribed of this.socketSubscriptions.values()) {
      for (const id of subscribed) {
        ids.add(id)
      }
    }
    return ids
  }

  /** Number of REST requests that matched `route`. */
  count(route: FakeRoute): number {
    return this.requests.filter(request => request.route === route).length
  }

  /** The next `times` requests to `route` answer with `fault` instead of normally. */
  failNext(route: FakeRoute, fault: FakeFault, times = 1): void {
    const queue = this.faults.get(route) ?? []
    for (let i = 0; i < times; i++) {
      queue.push(fault)
    }
    this.faults.set(route, queue)
  }

  /** The next `times` socket upgrades answer with an HTTP error, as the load balancer does. */
  rejectUpgrades(times = 1, status = 502): void {
    for (let i = 0; i < times; i++) {
      this.upgradeRejections.push(status)
    }
  }

  /** Every issued token stops working on REST and on the socket. */
  revokeTokens(): void {
    this.tokens.clear()
  }

  /** Ends every socket without a close frame, which the client sees as 1006. */
  dropSockets(): void {
    for (const client of this.wss.clients) {
      client.terminate()
    }
    this.socketSubscriptions.clear()
  }

  /** Sends a device notification to every socket subscribed to the device, like a change at the switch. */
  push(deviceId: number, data: Record<string, unknown>): void {
    const frame = JSON.stringify({
      type: 'notification',
      notification: {
        modelName: 'IotSwitch',
        modelId: deviceId,
        data: { lastUpdated: new Date().toISOString(), ...data },
      },
    })
    for (const [socket, subscribed] of this.socketSubscriptions) {
      if (subscribed.has(String(deviceId))) {
        socket.send(frame)
      }
    }
  }

  /** Moves a device to another residence on the account. */
  setResidence(deviceId: number, residenceId: number): void {
    const device = this.devices.get(deviceId)
    if (!device) {
      throw new Error(`No fake device ${deviceId}`)
    }
    device.residenceId = residenceId
  }

  /** Changes a device as the switch would, without notifying anyone. */
  setDeviceState(deviceId: number, change: Partial<Pick<FakeDevice, 'power' | 'brightness' | 'connected' | 'deleted'>>): void {
    const device = this.devices.get(deviceId)
    if (!device) {
      throw new Error(`No fake device ${deviceId}`)
    }
    Object.assign(device, change, { lastUpdated: new Date().toISOString() })
  }

  async close(): Promise<void> {
    for (const timer of this.timers) {
      clearTimeout(timer)
    }
    this.timers.clear()
    for (const client of this.wss.clients) {
      client.terminate()
    }
    this.socketSubscriptions.clear()
    this.wss.close()
    for (const socket of this.rawSockets) {
      socket.destroy()
    }
    await new Promise<void>(resolve => this.server.close(() => resolve()))
  }

  private later(ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, ms)
    this.timers.add(timer)
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const text = Buffer.concat(chunks).toString('utf8')
      let body: unknown
      try {
        body = text ? JSON.parse(text) : undefined
      } catch {
        body = text
      }
      const route = this.routeOf(req.method ?? 'GET', url.pathname)
      this.requests.push({ route, method: req.method ?? 'GET', path: url.pathname, authorization: req.headers.authorization, body })

      const fault = route === 'unknown' ? undefined : this.takeFault(route, url.pathname)
      if (fault?.passThrough) {
        this.later(fault.delayMs ?? 0, () => {
          if (!res.destroyed) {
            this.answer(route, req.method ?? 'GET', url.pathname, req.headers.authorization, body, res)
          }
        })
        return
      }
      if (fault?.applied && route === 'setDevice') {
        const device = this.devices.get(Number(url.pathname.split('/').pop()))
        if (device) {
          this.applyWrite(device, body)
        }
      }
      if (fault) {
        this.later(fault.delayMs ?? 0, () => this.sendFault(res, fault))
        return
      }
      this.answer(route, req.method ?? 'GET', url.pathname, req.headers.authorization, body, res)
    })
  }

  private takeFault(route: FakeRoute, pathname: string): FakeFault | undefined {
    const queue = this.faults.get(route)
    const index = queue?.findIndex(fault => fault.path === undefined || fault.path === pathname) ?? -1
    if (index !== -1) {
      return queue?.splice(index, 1)[0]
    }
    if (this.burst && Date.now() < this.burst.until && Math.random() < this.burst.rate) {
      return { status: this.burst.status ?? 502 }
    }
    return undefined
  }

  private routeOf(method: string, pathname: string): FakeRoute | 'unknown' {
    if (method === 'GET' && (pathname === '/api/' || pathname === '/api')) {
      return 'apiRoot'
    }
    if (method === 'GET' && pathname === '/') {
      return 'siteRoot'
    }
    if (method === 'POST' && pathname === '/api/Person/logout') {
      return 'logout'
    }
    if (method === 'POST' && pathname === '/api/Person/login') {
      return 'login'
    }
    if (/^\/api\/Person\/[^/]+\/residentialPermissions$/.test(pathname)) {
      return 'permissions'
    }
    if (/^\/api\/ResidentialAccounts\/[^/]+$/.test(pathname)) {
      return 'account'
    }
    if (/^\/api\/ResidentialAccounts\/[^/]+\/residences$/.test(pathname)) {
      return 'residences'
    }
    if (/^\/api\/Residences\/[^/]+\/iotSwitches$/.test(pathname)) {
      return 'devices'
    }
    if (/^\/api\/IotSwitches\/[^/]+$/.test(pathname)) {
      return method === 'PUT' ? 'setDevice' : 'deviceStatus'
    }
    return 'unknown'
  }

  private answer(
    route: FakeRoute | 'unknown',
    method: string,
    pathname: string,
    authorization: string | undefined,
    body: unknown,
    res: http.ServerResponse,
  ): void {
    if (route === 'login') {
      const credentials = (body ?? {}) as { email?: unknown; password?: unknown }
      // Leviton's sign-in is not case-sensitive for the email.
      const emailMatches = typeof credentials.email === 'string' && credentials.email.toLowerCase() === FAKE_EMAIL
      if (!emailMatches || credentials.password !== this.password) {
        this.sendJson(res, 401, { error: { statusCode: 401, name: 'Error', message: 'login failed', code: 'LOGIN_FAILED' } })
        return
      }
      const id = `test-token-${++this.tokenCount}-0000000000000000000000000000`
      this.tokens.add(id)
      this.latestToken = id
      this.sendJson(res, 200, {
        id,
        ttl: 5184000,
        created: new Date().toISOString(),
        userId: this.userId,
        user: { id: this.userId, email: FAKE_EMAIL, firstName: 'Example' },
      })
      return
    }

    if (route === 'apiRoot') {
      // The app has no method at /api/, so a healthy app answers 404 there, with or without a token.
      this.sendJson(res, 404, { error: { statusCode: 404, name: 'Error', message: `There is no method to handle ${method} /`, code: 'NOT_FOUND' } })
      return
    }
    if (route === 'siteRoot') {
      // The load balancer answers / itself with a redirect.
      res.writeHead(301, { location: '/home', 'content-length': 0 })
      res.end()
      return
    }

    if (!authorization || !this.tokens.has(authorization)) {
      this.sendUnauthorized(res)
      return
    }

    if (route === 'logout') {
      // Signing out deletes the token.
      this.tokens.delete(authorization)
      res.writeHead(204, { 'content-length': 0 })
      res.end()
      return
    }

    const lastSegment = pathname.split('/').pop() ?? ''
    switch (route) {
      case 'permissions':
        this.sendJson(res, 200, [
          ...this.accounts.map((account, index) => ({ id: 5 + index, residentialAccountId: account.id, access: 'owner' })),
          ...this.sharedResidenceIds.map((residenceId, index) => ({ id: 50 + index, residenceId, access: 'guest' })),
        ])
        return
      case 'account': {
        const account = this.accounts.find(candidate => String(candidate.id) === lastSegment)
        if (!account) {
          this.sendUnauthorized(res)
          return
        }
        this.sendJson(res, 200, { id: account.id, name: 'Home', primaryResidenceId: account.primaryResidenceId })
        return
      }
      case 'residences': {
        const account = this.accounts.find(candidate => String(candidate.id) === pathname.split('/')[3])
        if (!account) {
          this.sendUnauthorized(res)
          return
        }
        this.sendJson(res, 200, account.residenceIds.map(id => ({ id, name: 'Home' })))
        return
      }
      case 'devices': {
        const residenceId = Number(pathname.split('/')[3])
        const known = this.sharedResidenceIds.includes(residenceId)
          || this.accounts.some(account => account.residenceIds.includes(residenceId) || account.primaryResidenceId === residenceId)
        if (!known) {
          this.sendUnauthorized(res)
          return
        }
        this.sendJson(res, 200, [...this.devices.values()].filter(device => device.residenceId === residenceId))
        return
      }
      case 'deviceStatus': {
        const device = this.devices.get(Number(lastSegment))
        if (!device) {
          this.sendNotFound(res, lastSegment)
          return
        }
        this.sendJson(res, 200, device)
        return
      }
      case 'setDevice': {
        const device = this.devices.get(Number(lastSegment))
        if (!device) {
          this.sendNotFound(res, lastSegment)
          return
        }
        this.applyWrite(device, body)
        this.sendJson(res, 200, device)
        return
      }
      default:
        this.sendJson(res, 404, { error: { statusCode: 404, name: 'Error', message: `There is no method to handle ${method} ${pathname}` } })
    }
  }

  /**
   * Applies a device write and, with {@link echoWrites}, echoes it the way Leviton does: the
   * command's echoes shortly after, then the switch's own report about a second later.
   */
  private applyWrite(device: FakeDevice, body: unknown): void {
    const change = isRecord(body) ? body : {}
    const wasOn = device.power === 'ON'
    const write: { power?: 'ON' | 'OFF'; brightness?: number } = {}
    if (change.power === 'ON' || change.power === 'OFF') {
      write.power = change.power
      device.power = change.power
    }
    if (typeof change.brightness === 'number') {
      write.brightness = change.brightness
      device.brightness = change.brightness
    }
    device.lastUpdated = new Date().toISOString()
    if (!this.echoWrites) {
      return
    }
    for (const echo of commandEchoes(write, wasOn)) {
      this.later(20, () => this.push(device.id, { ...echo, client_id: FAKE_CLIENT_ID, dstStart: 0 }))
    }
    // The switch's report after a command usually carries no state.
    this.later(1000, () => this.push(device.id, { chgReason: 3, rssi: -50 }))
  }

  private sendJson(res: http.ServerResponse, status: number, value: unknown): void {
    const text = JSON.stringify(value)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }

  private sendUnauthorized(res: http.ServerResponse): void {
    this.sendJson(res, 401, { error: { statusCode: 401, name: 'Error', message: 'Authorization Required', code: 'AUTHORIZATION_REQUIRED' } })
  }

  private sendNotFound(res: http.ServerResponse, id: string): void {
    this.sendJson(res, 404, { error: { statusCode: 404, name: 'Error', message: `Unknown "IotSwitch" id "${id}".`, code: 'MODEL_NOT_FOUND' } })
  }

  private sendFault(res: http.ServerResponse, fault: FakeFault): void {
    if (res.destroyed) {
      return
    }
    const status = fault.status ?? 502
    if (status >= 500 && fault.body === undefined) {
      const { html } = loadBalancerPage(status)
      res.writeHead(status, { server: 'awselb/2.0', 'content-type': 'text/html', 'content-length': Buffer.byteLength(html) })
      res.end(html)
      return
    }
    const text = fault.body ?? JSON.stringify({ error: { statusCode: status, name: 'Error', message: 'fault' } })
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }

  private upgrade(req: http.IncomingMessage, socket: Socket, head: Buffer): void {
    this.upgradeAttempts++
    const rejection = this.upgradeRejections.shift()
    if (rejection !== undefined) {
      const { reason, html } = loadBalancerPage(rejection)
      // As ws's own abortHandshake does: end the response, then destroy once it is flushed.
      socket.once('finish', () => socket.destroy())
      socket.end(
        `HTTP/1.1 ${rejection} ${reason}\r\nServer: awselb/2.0\r\nContent-Type: text/html\r\n`
        + `Content-Length: ${Buffer.byteLength(html)}\r\nConnection: close\r\n\r\n${html}`,
      )
      return
    }
    this.wss.handleUpgrade(req, socket, head, ws => this.wss.emit('connection', ws, req))
  }

  private onSocket(ws: WebSocket): void {
    ws.on('error', () => undefined)
    ws.on('close', () => {
      this.socketSubscriptions.delete(ws)
    })
    ws.send(JSON.stringify({ type: 'status', status: 'not ready' }))
    ws.send(JSON.stringify({ type: 'challenge', nonce: 'test-nonce' }))
    ws.on('message', raw => {
      let message: { token?: { id?: unknown }; type?: unknown; subscription?: { modelId?: unknown } }
      try {
        message = JSON.parse(rawDataToText(raw))
      } catch {
        return
      }
      if (message.token !== undefined) {
        // Measured behavior: a bad token gets no answer at all.
        if (typeof message.token?.id === 'string' && this.tokens.has(message.token.id) && !this.silentSocketTokens.has(message.token.id)) {
          this.socketSubscriptions.set(ws, new Set())
          ws.send(JSON.stringify({ type: 'status', status: 'ready' }))
        }
        return
      }
      // Only a socket that signed in can subscribe.
      const subscribed = this.socketSubscriptions.get(ws)
      const modelId = message.subscription?.modelId
      if (subscribed && message.type === 'subscribe' && (typeof modelId === 'string' || typeof modelId === 'number')) {
        subscribed.add(String(modelId))
      }
    })
  }
}

/** Starts a fake with the given devices (placeholder devices by default). */
export function startFakeLeviton(devices?: FakeDevice[]): Promise<FakeLeviton> {
  return new FakeLeviton(devices).start()
}
