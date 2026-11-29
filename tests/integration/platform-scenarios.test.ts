/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview The real platform, API client and WebSocket against the fake Leviton server.
 *
 * Only the network endpoints are swapped: the client and socket are the real
 * classes, pointed at 127.0.0.1. Homebridge and HAP are the double in
 * tests/support/homebridge-double.ts.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

jest.mock('../../src/api/client', () => {
  const actual = jest.requireActual<typeof import('../../src/api/client')>('../../src/api/client')
  class LocalClient extends actual.LevitonApiClient {
    constructor(config: ConstructorParameters<typeof actual.LevitonApiClient>[0] = {}) {
      const baseUrl = process.env.TEST_LEVITON_API ?? ''
      // Never let a scenario test reach the real service.
      if (!baseUrl.startsWith('http://127.0.0.1:')) {
        throw new Error('TEST_LEVITON_API must point at the local fake server')
      }
      super({ ...config, baseUrl })
    }
  }
  return { ...actual, LevitonApiClient: LocalClient }
})

jest.mock('../../src/api/websocket', () => {
  const actual = jest.requireActual<typeof import('../../src/api/websocket')>('../../src/api/websocket')
  return {
    ...actual,
    createWebSocket: (...args: Parameters<typeof actual.createWebSocket>) => {
      const [login, devices, callback, logger, config] = args
      const socketUrl = process.env.TEST_LEVITON_WS ?? ''
      if (!socketUrl.startsWith('ws://127.0.0.1:')) {
        throw new Error('TEST_LEVITON_WS must point at the local fake server')
      }
      return actual.createWebSocket(login, devices, callback, logger, {
        ...config,
        socketUrl,
        initialReconnectDelay: 20,
        maxReconnectDelay: 200,
      })
    },
  }
})

import { LevitonDecoraSmartPlatform, registerPlatform } from '../../src/platform'
import type { LevitonConfig } from '../../src/types'
import { FAKE_EMAIL, FAKE_PASSWORD, FakeLeviton, startFakeLeviton } from '../support/fake-leviton'
import { HAP_STATUS, createHomebridgeDouble, fakeHap, homekitWrite, serviceOf } from '../support/homebridge-double'
import type { HomebridgeDouble } from '../support/homebridge-double'
import { waitFor } from '../support/wait-for'

const CONFIG: LevitonConfig = {
  platform: 'MyLevitonDecoraSmart',
  name: 'My Leviton',
  email: FAKE_EMAIL,
  password: FAKE_PASSWORD,
}

describe('platform against the fake Leviton server', () => {
  let fake: FakeLeviton
  let homebridge: HomebridgeDouble
  let storagePath: string

  beforeEach(async () => {
    fake = await startFakeLeviton()
    process.env.TEST_LEVITON_API = fake.apiUrl
    process.env.TEST_LEVITON_WS = fake.wsUrl
    storagePath = fs.mkdtempSync(path.join(os.tmpdir(), 'myleviton-scenario-'))
    homebridge = createHomebridgeDouble(storagePath)
    registerPlatform(homebridge.api)
  })

  afterEach(async () => {
    homebridge.shutdown()
    await fake.close()
    fs.rmSync(storagePath, { recursive: true, force: true })
    delete process.env.TEST_LEVITON_API
    delete process.env.TEST_LEVITON_WS
  })

  async function startPlatform(): Promise<LevitonDecoraSmartPlatform> {
    const platform = new LevitonDecoraSmartPlatform(homebridge.log, CONFIG, homebridge.api)
    await homebridge.launch()
    await waitFor(() => fake.subscriptions.size === 2, 'WebSocket subscriptions')
    return platform
  }

  it('discovers devices and shows the state Leviton reports', async () => {
    await startPlatform()

    expect(homebridge.accessories.map(accessory => accessory.displayName).sort()).toEqual(['Zone One', 'Zone Two'])
    const light = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb')
    expect(light.getCharacteristic(fakeHap.Characteristic.On).value).toBe(true)
    expect(light.getCharacteristic(fakeHap.Characteristic.Brightness).value).toBe(40)
    expect(serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On).value).toBe(false)
  })

  it('saves only the device fields it needs in the accessory cache', async () => {
    await startPlatform()

    expect(homebridge.accessories).toHaveLength(2)
    for (const accessory of homebridge.accessories) {
      expect(Object.keys(accessory.context.device as object).sort())
        .toEqual(['id', 'manufacturer', 'model', 'name', 'serial', 'version'])
    }
  })

  it('trims a cache saved by an older version and keeps it trimmed after discovery', async () => {
    await startPlatform()
    const cached = [...homebridge.accessories]
    homebridge.shutdown()
    // What an older version left in the cache: the whole Leviton record.
    for (const accessory of cached) {
      Object.assign(accessory.context.device as object, { lat: 0, long: 0, localIP: '192.0.2.99', matterManualCode: '00000000000' })
    }

    homebridge = createHomebridgeDouble(storagePath)
    registerPlatform(homebridge.api)
    const platform = new LevitonDecoraSmartPlatform(homebridge.log, CONFIG, homebridge.api)
    for (const accessory of cached) {
      homebridge.accessories.push(accessory)
      platform.configureAccessory(accessory as unknown as Parameters<typeof platform.configureAccessory>[0])
    }
    await homebridge.launch()

    expect(homebridge.accessories).toHaveLength(2)
    for (const accessory of homebridge.accessories) {
      const device = accessory.context.device as Record<string, unknown>
      expect(Object.keys(device).sort()).toEqual(['id', 'manufacturer', 'model', 'name', 'serial', 'version'])
      expect(typeof device.id).toBe('number')
    }
  })

  it('shows a change pushed over the WebSocket', async () => {
    await startPlatform()
    const on = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(fakeHap.Characteristic.On)

    fake.push(1001, { power: 'OFF', rssi: -60, chgReason: 1 })

    await waitFor(() => on.value === false, 'Zone One to turn off in HomeKit')
  })

  it('sends one HomeKit action to Leviton as one request', async () => {
    await startPlatform()
    const light = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb')
    fake.setDeviceState(1001, { power: 'OFF' })

    await Promise.all([
      homekitWrite(light.getCharacteristic(fakeHap.Characteristic.On), true),
      homekitWrite(light.getCharacteristic(fakeHap.Characteristic.Brightness), 60),
    ])

    const writes = fake.requests.filter(request => request.route === 'setDevice')
    expect(writes).toHaveLength(1)
    expect(writes[0].body).toEqual({ power: 'ON', brightness: 60 })
  })

  it('tells HomeKit when Leviton refuses a write', async () => {
    await startPlatform()
    const on = serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)
    fake.failNext('setDevice', { status: 400 })

    await expect(homekitWrite(on, true)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
    expect(homebridge.lines.some(line => line.level === 'warn' && line.message.includes('400'))).toBe(true)
  })

  it('keeps working after the WebSocket drops and reconnects', async () => {
    await startPlatform()
    const on = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(fakeHap.Characteristic.On)

    fake.dropSockets()
    await waitFor(() => fake.subscriptions.size === 2, 'resubscribe after the drop')
    fake.push(1001, { power: 'OFF', rssi: -60, chgReason: 1 })

    await waitFor(() => on.value === false, 'the push after reconnecting')
  })

  it('re-reads every device from Leviton after the WebSocket reconnects', async () => {
    await startPlatform()
    const one = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(fakeHap.Characteristic.On)
    const two = serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)
    // Applying a push clears the client's short status cache for that device,
    // so the resync below has to reach the server.
    fake.push(1001, { power: 'OFF', rssi: -60, chgReason: 1 })
    fake.push(1002, { power: 'ON', rssi: -60, chgReason: 1 })
    await waitFor(() => one.value === false && two.value === true, 'both pushes applied')
    const readsBefore = fake.count('deviceStatus')

    fake.dropSockets()

    await waitFor(() => fake.count('deviceStatus') >= readsBefore + 2, 'a status read of each device')
  })
})
