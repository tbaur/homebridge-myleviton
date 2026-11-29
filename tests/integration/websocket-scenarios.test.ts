/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview The real WebSocket client against the fake Leviton server.
 *
 * Timings are shortened so reconnects happen in milliseconds. The behaviors
 * (not-ready frame, challenge, silent rejection of a bad token, 502 on the
 * upgrade, drops without a close frame) copy what My Leviton was measured doing.
 */

import { LevitonApiClient } from '../../src/api/client'
import { LevitonWebSocket } from '../../src/api/websocket'
import type { LoginResponse, WebSocketPayload } from '../../src/types'
import { FAKE_EMAIL, FAKE_PASSWORD, FakeLeviton, startFakeLeviton } from '../support/fake-leviton'
import { waitFor } from '../support/wait-for'

const DEVICES = [
  { id: '1001', name: 'Zone One', serial: 'SERIAL-0001', model: 'DW6HD' },
  { id: '1002', name: 'Zone Two', serial: 'SERIAL-0002', model: 'DW15S' },
]

describe('WebSocket client against the fake Leviton server', () => {
  let fake: FakeLeviton
  let socket: LevitonWebSocket | null
  let session: LoginResponse
  let pushes: WebSocketPayload[]
  let changes: boolean[]
  let messages: string[]
  let tokenRejections: number

  beforeEach(async () => {
    fake = await startFakeLeviton()
    session = await new LevitonApiClient({ baseUrl: fake.apiUrl, timeout: 1000 }).login(FAKE_EMAIL, FAKE_PASSWORD)
    pushes = []
    changes = []
    messages = []
    tokenRejections = 0
    socket = null
  })

  afterEach(async () => {
    socket?.close()
    await fake.close()
  })

  // A short handshake timeout only for the test that waits for one; elsewhere a
  // slow CI runner must not turn a normal handshake into a timeout.
  function open(login: LoginResponse = session, connectionTimeout = 2000): LevitonWebSocket {
    const log = (message: string) => {
      messages.push(message)
    }
    socket = new LevitonWebSocket(
      login,
      DEVICES,
      payload => pushes.push(payload),
      { debug: log, info: log, warn: log, error: log },
      {
        socketUrl: fake.wsUrl,
        connectionTimeout,
        initialReconnectDelay: 20,
        maxReconnectDelay: 200,
        maxReconnectAttempts: 3,
        onConnectionChange: connected => changes.push(connected),
        onTokenRejected: () => {
          tokenRejections++
        },
      },
    )
    socket.connect()
    return socket
  }

  it('answers the challenge, becomes ready and subscribes to every device', async () => {
    open()

    await waitFor(() => fake.subscriptions.size === 2, 'both subscriptions')
    expect(changes).toEqual([true])
    expect([...fake.subscriptions].sort()).toEqual(['1001', '1002'])
  })

  it('delivers a device push to the callback', async () => {
    open()
    await waitFor(() => fake.subscriptions.size === 2, 'both subscriptions')

    fake.push(1001, { power: 'OFF', brightness: 25, rssi: -60, chgReason: 1 })

    await waitFor(() => pushes.length === 1, 'the push')
    expect(pushes[0]).toMatchObject({ id: '1001', power: 'OFF', brightness: 25, sender: 'switch', changeReason: 1 })
  })

  it('reconnects and signs in again after the server drops the socket (1006)', async () => {
    open()
    await waitFor(() => changes.includes(true), 'first ready')

    fake.dropSockets()

    await waitFor(
      () => changes.length >= 3 && changes.includes(false) && changes[changes.length - 1] === true,
      'drop then ready again',
    )
    expect(changes[0]).toBe(true)
    expect(fake.upgradeAttempts).toBeGreaterThanOrEqual(2)
    expect(messages.some(message => message.includes('1006'))).toBe(true)
  })

  it('keeps retrying after the load balancer answers the upgrade with 502', async () => {
    fake.rejectUpgrades(2)
    open()

    await waitFor(() => changes.includes(true), 'ready after two 502s')
    expect(fake.upgradeAttempts).toBe(3)
    expect(messages.some(message => message.includes('502'))).toBe(true)
  })

  it('times out and reconnects when Leviton goes silent on a bad token', async () => {
    open({ ...session, id: 'test-token-invalid' }, 300)

    await waitFor(() => fake.upgradeAttempts >= 2, 'a second attempt after the handshake timeout')
    expect(changes).not.toContain(true)
    expect(messages.some(message => message.includes('not ready in time'))).toBe(true)
  })

  it('reports a token Leviton is silent on at the 2nd and 4th silent connection', async () => {
    open({ ...session, id: 'test-token-invalid' }, 300)

    await waitFor(() => tokenRejections === 1, 'the first report', 5000)
    expect(fake.upgradeAttempts).toBeGreaterThanOrEqual(2)
    await waitFor(() => fake.upgradeAttempts >= 3, 'a third silent connection', 5000)
    expect(tokenRejections).toBe(1)

    await waitFor(() => tokenRejections === 2, 'the second report, at the 4th', 8000)
    expect(fake.upgradeAttempts).toBeGreaterThanOrEqual(4)
  })

  it('stays disconnected while paused, and reconnects when forced', async () => {
    const ws = open()
    await waitFor(() => changes.includes(true), 'ready')

    ws.pause()

    expect(changes[changes.length - 1]).toBe(false)
    expect(ws.getStatus().isConnected).toBe(false)
    // Internal state: no reconnect or handshake timer is pending while paused.
    const internals = ws as unknown as { timers: unknown[]; reconnectTimer: unknown; isConnecting: boolean }
    expect(internals.timers).toHaveLength(0)
    expect(internals.reconnectTimer).toBeNull()
    expect(internals.isConnecting).toBe(false)
    ws.connect()
    expect(internals.isConnecting).toBe(false)

    ws.forceReconnect()
    await waitFor(() => changes[changes.length - 1] === true, 'ready again')
  })
})
