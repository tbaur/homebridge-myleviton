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
        // Locally a handshake takes milliseconds; a short limit keeps silent-socket tests fast.
        connectionTimeout: 1000,
      })
    },
  }
})

import { LevitonDecoraSmartPlatform, registerPlatform } from '../../src/platform'
import type { LevitonConfig } from '../../src/types'
import { FAKE_EMAIL, FAKE_PASSWORD, FakeLeviton, placeholderDevice, startFakeLeviton } from '../support/fake-leviton'
import type { FakeAccount } from '../support/fake-leviton'
import { HAP_STATUS, createHomebridgeDouble, fakeHap, homekitRead, homekitWrite, serviceOf } from '../support/homebridge-double'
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

  /** The platform that startPlatform, restart or restartWithoutWaiting created last. */
  let latestPlatform: LevitonDecoraSmartPlatform | null = null

  async function startPlatform(config: LevitonConfig = CONFIG): Promise<LevitonDecoraSmartPlatform> {
    const platform = new LevitonDecoraSmartPlatform(homebridge.log, config, homebridge.api)
    latestPlatform = platform
    await homebridge.launch()
    await waitFor(() => fake.subscriptions.size === fake.devices.size, 'WebSocket subscriptions')
    return platform
  }

  /**
   * Shuts the running platform down and starts a new one from the cache file,
   * the way a Homebridge restart does: accessories are rebuilt from saved
   * values and context, with no listeners from the old platform.
   */
  async function restart(config: LevitonConfig = CONFIG): Promise<void> {
    const cache = homebridge.shutdown()
    homebridge = createHomebridgeDouble(storagePath, cache)
    registerPlatform(homebridge.api)
    const platform = new LevitonDecoraSmartPlatform(homebridge.log, config, homebridge.api)
    latestPlatform = platform
    for (const accessory of homebridge.accessories) {
      platform.configureAccessory(accessory as unknown as Parameters<typeof platform.configureAccessory>[0])
    }
    await homebridge.launch()
  }

  /**
   * Like restart(), but returns while startup is still running, so a test can
   * act on cached accessories before sign-in and discovery finish.
   */
  function restartWithoutWaiting(config: LevitonConfig = CONFIG): Promise<void> {
    const cache = homebridge.shutdown()
    homebridge = createHomebridgeDouble(storagePath, cache)
    registerPlatform(homebridge.api)
    const platform = new LevitonDecoraSmartPlatform(homebridge.log, config, homebridge.api)
    latestPlatform = platform
    for (const accessory of homebridge.accessories) {
      platform.configureAccessory(accessory as unknown as Parameters<typeof platform.configureAccessory>[0])
    }
    return homebridge.launch()
  }

  function setListeners(name: string): number {
    const accessory = accessoryNamed(name)
    const service = accessory.services.find(candidate => candidate.type.kind !== 'AccessoryInformation')
    return service ? service.getCharacteristic(fakeHap.Characteristic.On).listenerCount('set') : 0
  }

  function readsOf(deviceId: number): number {
    return fake.requests.filter(request => request.route === 'deviceStatus' && request.path.endsWith(`/${deviceId}`)).length
  }

  /** Requests for one residence's device list. */
  function listReadsOf(residenceId: number): number {
    return fake.requests.filter(request => request.path === `/api/Residences/${residenceId}/iotSwitches`).length
  }

  /** The next device list for the device's residence shows `change` for that device. */
  function staleList(deviceId: number, change: Record<string, unknown>): void {
    const residenceId = fake.devices.get(deviceId)?.residenceId
    const records = [...fake.devices.values()]
      .filter(device => device.residenceId === residenceId)
      .map(device => (device.id === deviceId ? { ...device, ...change } : device))
    fake.failNext('devices', { status: 200, body: JSON.stringify(records), path: `/api/Residences/${residenceId}/iotSwitches` })
  }

  function names(): string[] {
    return homebridge.accessories.map(accessory => accessory.displayName).sort()
  }

  function accessoryNamed(name: string) {
    const accessory = homebridge.accessories.find(candidate => candidate.displayName === name)
    if (!accessory) {
      throw new Error(`No accessory "${name}"`)
    }
    return accessory
  }

  /** A fake account by position, for tests that change one. */
  function accountAt(index: number): FakeAccount {
    const account = fake.accounts[index]
    if (!account) {
      throw new Error(`The fake server has no account ${index}`)
    }
    return account
  }

  function logged(level: 'info' | 'warn' | 'error', text: string): boolean {
    return homebridge.lines.some(line => line.level === level && line.message.includes(text))
  }

  const DAY_AND_AN_HOUR_MS = 25 * 60 * 60 * 1000

  it('removes the device state file that older versions wrote, and its partial copy', async () => {
    const legacy = path.join(storagePath, '.homebridge-myleviton-state.json')
    fs.writeFileSync(legacy, '{"version":1,"timestamp":0,"devices":{}}')
    fs.writeFileSync(`${legacy}.tmp`, '{"version":1')

    await startPlatform()

    expect(fs.existsSync(legacy)).toBe(false)
    expect(fs.existsSync(`${legacy}.tmp`)).toBe(false)
  })

  it('starts normally when the old state file cannot be removed', async () => {
    // A directory with the file's name cannot be removed without recursion,
    // which the plugin never uses.
    const legacy = path.join(storagePath, '.homebridge-myleviton-state.json')
    fs.mkdirSync(legacy)
    fs.writeFileSync(path.join(legacy, 'keep'), 'not the plugin\'s')
    fs.writeFileSync(`${legacy}.tmp`, '{"version":1')

    // The failure is logged at debug level only, which this config shows.
    await startPlatform({ ...CONFIG, loglevel: 'debug' })

    expect(fs.existsSync(path.join(legacy, 'keep'))).toBe(true)
    expect(fs.existsSync(`${legacy}.tmp`)).toBe(false)
    const line = homebridge.lines.find(entry => entry.message.includes('Could not remove the old device state file'))
    expect(line?.message).toContain('[debug] Could not remove the old device state file .homebridge-myleviton-state.json')
    expect(line?.message).not.toContain(storagePath)
    expect(homebridge.accessories.length).toBeGreaterThan(0)
  })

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
    // What an older version left in the cache: the whole Leviton record.
    for (const accessory of homebridge.accessories) {
      Object.assign(accessory.context.device as object, { lat: 0, long: 0, localIP: '192.0.2.99', matterManualCode: '00000000000' })
    }

    await restart()

    expect(homebridge.accessories).toHaveLength(2)
    for (const accessory of homebridge.accessories) {
      const device = accessory.context.device as Record<string, unknown>
      expect(Object.keys(device).sort()).toEqual(['id', 'manufacturer', 'model', 'name', 'serial', 'version'])
      expect(typeof device.id).toBe('number')
    }
  })

  it('writes no person, account or residence id to the log, at any level', async () => {
    fake.userId = 770001
    fake.accounts = [
      { id: 880001, primaryResidenceId: 990001, residenceIds: [990001, 990002] },
      { id: 880002, primaryResidenceId: null, residenceIds: [] },
      { id: 880003, primaryResidenceId: 990003, residenceIds: [990003] },
      { id: 880004, primaryResidenceId: 990004, residenceIds: [990004] },
    ]
    fake.setResidence(1001, 990001)
    fake.setResidence(1002, 990002)
    const refusal = { status: 404, body: JSON.stringify({ error: { statusCode: 404, message: 'No access to 880004 or 990003', code: 'NOT_FOUND' } }) }
    const DEBUG: LevitonConfig = { ...CONFIG, loglevel: 'debug' }
    await startPlatform(DEBUG)
    // A restart in which each kind of request fails for one of them, so a warning names it.
    fake.failNext('account', { ...refusal, path: '/api/ResidentialAccounts/880004' })
    fake.failNext('residences', { ...refusal, path: '/api/ResidentialAccounts/880003/residences' })
    fake.failNext('devices', { ...refusal, path: '/api/Residences/990002/iotSwitches' })

    const before = homebridge.lines
    await restart(DEBUG)
    await waitFor(() => fake.subscriptions.size === 1, 'the WebSocket')
    fake.failNext('devices', { ...refusal, path: '/api/Residences/990001/iotSwitches' })
    fake.dropSockets()
    await waitFor(() => logged('info', 'Could not read the device list for'), 'the failed poll')

    const text = [...before, ...homebridge.lines].map(line => line.message).join('\n')
    expect(text).toContain('Kept 1 cached accessory')
    expect(text).toContain('Failed to load residential account 4')
    expect(text).toContain('Failed to load devices for residence 2')
    expect(text).not.toMatch(/770001|88000\d|99000\d/)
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
    expect(writes[0]?.body).toEqual({ power: 'ON', brightness: 60 })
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
    const listsBefore = listReadsOf(100)

    fake.dropSockets()

    await waitFor(() => listReadsOf(100) > listsBefore, 'a read of the device list')
  })

  describe('reading device state in bulk', () => {
    const DEBUG: LevitonConfig = { ...CONFIG, loglevel: 'debug' }

    function zoneTwoOn() {
      return serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)
    }

    /** Waits until no poll cycle is running, so nothing it would still send is missed. */
    async function pollFinished(): Promise<void> {
      await waitFor(() => !(latestPlatform as unknown as { isPolling: boolean }).isPolling, 'the poll cycle to finish')
    }

    it('starts from the device list, without a status request for each device', async () => {
      await startPlatform()

      expect(fake.count('devices')).toBe(1)
      expect(fake.count('deviceStatus')).toBe(0)
    })

    it('reads every device in one request per residence when it re-reads after a reconnect', async () => {
      fake.setDeviceState(1002, { power: 'OFF' })
      await startPlatform()
      const listsBefore = fake.count('devices')
      // Changed on the server only; no push tells the plugin.
      fake.setDeviceState(1002, { power: 'ON' })

      fake.dropSockets()

      await waitFor(() => zoneTwoOn().value === true, 'the re-read to show the change')
      await pollFinished()
      expect(fake.count('devices')).toBe(listsBefore + 1)
      expect(fake.count('deviceStatus')).toBe(0)
    })

    it('reads each residence once', async () => {
      accountAt(0).residenceIds = [100, 101]
      fake.setResidence(1002, 101)
      await startPlatform()
      const listsBefore = fake.count('devices')
      fake.setDeviceState(1001, { power: 'OFF' })
      fake.setDeviceState(1002, { power: 'ON' })
      const zoneOneOn = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(fakeHap.Characteristic.On)

      fake.dropSockets()

      await waitFor(() => zoneOneOn.value === false && zoneTwoOn().value === true, 'both changes')
      await pollFinished()
      expect(fake.count('devices')).toBe(listsBefore + 2)
      expect(fake.count('deviceStatus')).toBe(0)
    })

    it('keeps what HomeKit shows, and reads no device on its own, when the list fails', async () => {
      fake.setDeviceState(1002, { power: 'OFF' })
      await startPlatform(DEBUG)
      fake.setDeviceState(1002, { power: 'ON' })
      // Every attempt of the next list read fails.
      fake.failNext('devices', { status: 502 }, 3)

      fake.dropSockets()

      await waitFor(() => logged('info', 'Could not read the device list for residence 1:'), 'the failed list read')
      await pollFinished()
      expect(zoneTwoOn().value).toBe(false)
      expect(fake.count('deviceStatus')).toBe(0)
    })

    it('keeps what HomeKit shows when the list answer is not a list', async () => {
      fake.setDeviceState(1002, { power: 'OFF' })
      await startPlatform(DEBUG)
      fake.setDeviceState(1002, { power: 'ON' })
      fake.failNext('devices', { status: 200, body: '{"error":"unexpected"}' })

      fake.dropSockets()

      await waitFor(() => logged('info', 'the answer was not a list'), 'the bad list answer')
      await pollFinished()
      expect(zoneTwoOn().value).toBe(false)
      expect(fake.count('deviceStatus')).toBe(0)
    })

    it('skips listed devices it does not show, and does not read one that has left the list', async () => {
      // A button controller is listed but has no accessory and no subscription.
      fake.devices.set(1003, placeholderDevice(3, { model: 'DW4BC' }))
      latestPlatform = new LevitonDecoraSmartPlatform(homebridge.log, DEBUG, homebridge.api)
      await homebridge.launch()
      await waitFor(() => fake.subscriptions.size === 2, 'WebSocket subscriptions')
      fake.devices.delete(1002)
      fake.setDeviceState(1001, { power: 'ON' })
      const zoneOneOn = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(fakeHap.Characteristic.On)

      fake.dropSockets()

      await waitFor(() => logged('info', 'Not polling Zone Two: it is no longer in the device list for residence 1'), 'Zone Two to be skipped')
      await pollFinished()
      expect(zoneOneOn.value).toBe(true)
      expect(fake.count('deviceStatus')).toBe(0)
    })

    it('does not apply a record that Leviton marks deleted', async () => {
      fake.setDeviceState(1002, { power: 'OFF' })
      await startPlatform(DEBUG)
      fake.setDeviceState(1002, { power: 'ON', deleted: true })

      fake.dropSockets()

      await waitFor(() => logged('info', 'Not polling Zone Two'), 'Zone Two to be skipped')
      await pollFinished()
      expect(zoneTwoOn().value).toBe(false)
    })

    it('takes a device listed in two residences from the one it belongs to', async () => {
      accountAt(0).residenceIds = [100, 101]
      fake.setResidence(1001, 101)
      fake.setDeviceState(1001, { power: 'OFF' })
      await startPlatform(DEBUG)
      const zoneOneOn = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(fakeHap.Characteristic.On)
      // Residence 100, read first, also lists an old copy of Zone One.
      const oldCopy = { ...fake.devices.get(1001), residenceId: 100, power: 'ON' }
      const residence100 = [...fake.devices.values()].filter(device => device.residenceId === 100)
      fake.failNext('devices', { status: 200, body: JSON.stringify([oldCopy, ...residence100]), path: '/api/Residences/100/iotSwitches' })
      const before = listReadsOf(101)

      fake.dropSockets()

      await waitFor(() => listReadsOf(101) > before, 'both lists to be read')
      await pollFinished()
      expect(zoneOneOn.value).toBe(false)
    })

    it('does not let a list that was requested before a push undo the push', async () => {
      fake.setDeviceState(1002, { power: 'OFF' })
      await startPlatform(DEBUG)
      const listsBefore = fake.count('devices')
      // The re-read's list answers late, with the server's old state.
      fake.failNext('devices', { delayMs: 1500, passThrough: true })

      fake.dropSockets()
      await waitFor(() => fake.count('devices') > listsBefore && fake.subscriptions.size === 2, 'the list request and the new subscriptions')
      fake.push(1002, { power: 'ON', rssi: -60, chgReason: 1 })
      await waitFor(() => zoneTwoOn().value === true, 'the push')
      await waitFor(() => logged('info', 'Ignored status read for Zone Two'), 'the late list to be handled')

      expect(zoneTwoOn().value).toBe(true)
    })
  })

  describe('devices that leave the account', () => {
    /** Runs a resync poll (a WebSocket reconnect) and waits for it to finish. */
    async function resync(): Promise<void> {
      const polling = () => (latestPlatform as unknown as { isPolling: boolean }).isPolling
      const before = listReadsOf(100)
      fake.dropSockets()
      await waitFor(() => listReadsOf(100) > before && !polling(), 'a resync poll')
      await waitFor(() => fake.subscriptions.size === 1, 'resubscribe')
    }

    it('keeps an accessory the first time its device is missing, with working handlers and no status reads', async () => {
      await startPlatform()
      fake.devices.delete(1002)

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(typeof accessoryNamed('Zone Two').context.missingSince).toBe('number')
      expect(logged('info', 'Zone Two')).toBe(true)
      expect(homebridge.updates.some(list => list.includes(accessoryNamed('Zone Two')))).toBe(true)
      expect(setListeners('Zone Two')).toBeGreaterThan(0)
      expect(readsOf(1002)).toBe(0) // both startups use the device list
    })

    it('does not poll an accessory whose device is missing', async () => {
      await startPlatform()
      fake.devices.delete(1002)
      await restart()
      await waitFor(() => fake.subscriptions.size === 1, 'subscription after restart')
      const zoneOneOn = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(fakeHap.Characteristic.On)
      // Changed on the server only, so the resync shows when it has run.
      fake.setDeviceState(1001, { power: zoneOneOn.value === true ? 'OFF' : 'ON' })
      const expected = zoneOneOn.value !== true

      fake.dropSockets()
      await waitFor(() => zoneOneOn.value === expected && !(latestPlatform as unknown as { isPolling: boolean }).isPolling, 'the resync')

      expect(readsOf(1002)).toBe(0)
    })

    it('keeps an accessory missing for just under 24 hours', async () => {
      await startPlatform()
      fake.devices.delete(1002)
      await restart()
      accessoryNamed('Zone Two').context.missingSince = Date.now() - 23 * 60 * 60 * 1000

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
    })

    it.each([
      ['more than a day in the future', () => Date.now() + 2 * DAY_AND_AN_HOUR_MS],
      ['from before the plugin marked anything', () => 1_000],
    ])('starts counting again when the missing mark is %s', async (_label, mark) => {
      await startPlatform()
      fake.devices.delete(1002)
      await restart()
      accessoryNamed('Zone Two').context.missingSince = mark()

      const before = Date.now()
      await restart()
      const after = Date.now()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      const missingSince = accessoryNamed('Zone Two').context.missingSince as number
      expect(missingSince).toBeGreaterThanOrEqual(before)
      expect(missingSince).toBeLessThanOrEqual(after)
    })

    it('keeps a mark a few hours in the future, and does not remove the accessory', async () => {
      await startPlatform()
      fake.devices.delete(1002)
      await restart()
      const mark = Date.now() + 3 * 60 * 60 * 1000
      accessoryNamed('Zone Two').context.missingSince = mark

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(accessoryNamed('Zone Two').context.missingSince).toBe(mark)
    })

    it('keeps the accessory and its rooms when Leviton changes a device serial but not its id', async () => {
      await startPlatform()
      const uuid = accessoryNamed('Zone Two').UUID
      fake.devices.get(1002)!.serial = 'SERIAL-0099'

      await restart()
      await waitFor(() => fake.subscriptions.size === 2, 'subscriptions after restart')

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      const zoneTwo = accessoryNamed('Zone Two')
      expect(zoneTwo.UUID).toBe(uuid)
      expect((zoneTwo.context.device as { serial: string }).serial).toBe('SERIAL-0099')
      expect(zoneTwo.context.missingSince).toBeUndefined()
      expect(setListeners('Zone Two')).toBeGreaterThan(0)
      fake.push(1002, { power: 'ON', rssi: -60, chgReason: 1 })
      await waitFor(() => serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On).value === true, 'the push')
    })

    it('does not read unlisted devices one by one at startup when a device list fails', async () => {
      accountAt(0).residenceIds = [100, 101]
      fake.setResidence(1002, 101)
      await startPlatform()
      // Residence 101's list fails (all three attempts), and every single read would hang.
      fake.failNext('devices', { status: 502, path: '/api/Residences/101/iotSwitches' }, 3)
      fake.failNext('deviceStatus', { status: 504, delayMs: 9000, path: '/api/IotSwitches/1002' }, 3)
      const reads = readsOf(1002)
      const started = Date.now()

      await restart()

      expect(Date.now() - started).toBeLessThan(5000)
      expect(readsOf(1002)).toBe(reads)
      expect(names()).toEqual(['Zone One', 'Zone Two'])
    })

    it('treats a device listed with a blank serial as incomplete, not as a new accessory', async () => {
      await startPlatform()
      const uuid = accessoryNamed('Zone Two').UUID
      fake.devices.get(1002)!.serial = '   '

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(accessoryNamed('Zone Two').UUID).toBe(uuid)
      expect(accessoryNamed('Zone Two').context.missingSince).toBeUndefined()
    })

    it('keeps a mark, and reads nothing, during an incomplete discovery', async () => {
      await startPlatform()
      fake.devices.delete(1002)
      await restart()
      const mark = accessoryNamed('Zone Two').context.missingSince
      fake.failNext('residences', { status: 200, body: '[]' })

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(accessoryNamed('Zone Two').context.missingSince).toBe(mark)
      expect(readsOf(1002)).toBe(0)
      expect(logged('warn', 'the residence list for account 1 was empty')).toBe(true)
    })

    it('stops polling, until the next startup, an unlisted device that Leviton does not know', async () => {
      accountAt(0).residenceIds = [100, 101]
      fake.setResidence(1002, 101)
      await startPlatform()
      fake.devices.delete(1002)
      // Residence 101's list fails (all three attempts), so Zone Two is kept and polled.
      fake.failNext('devices', { status: 502, path: '/api/Residences/101/iotSwitches' }, 3)
      await restart()
      await waitFor(() => fake.subscriptions.size === 1, 'subscription after restart')

      await resync()
      await waitFor(() => logged('info', 'Stopped polling Zone Two'), 'polling of Zone Two to stop')
      const readsAfterStop = readsOf(1002)

      await resync()

      expect(readsOf(1002)).toBe(readsAfterStop)
    })

    it('keeps polling an unlisted device that Leviton refuses, even with a new token', async () => {
      accountAt(0).residenceIds = [100, 101]
      fake.setResidence(1002, 101)
      await startPlatform()
      // Residence 101's list fails (all three attempts), so Zone Two is kept and polled.
      fake.failNext('devices', { status: 502, path: '/api/Residences/101/iotSwitches' }, 3)
      await restart()
      await waitFor(() => fake.subscriptions.size === 1, 'subscription after restart')
      // Zone Two is now in no list the plugin polls, so each poll reads it on its own.
      fake.setResidence(1002, 102)
      // Leviton refuses Zone Two with the current token and again with a new one.
      fake.failNext('deviceStatus', { status: 401, path: '/api/IotSwitches/1002' }, 2)
      const readies = () => homebridge.lines.filter(line => line.message.includes('WebSocket authenticated and ready')).length
      const readiesBefore = readies()
      const readsBefore = readsOf(1002)

      await resync()
      await waitFor(() => readsOf(1002) >= readsBefore + 2, 'both refused reads of Zone Two')
      // The sign-in in between reconnects the WebSocket; resync once that is done.
      await waitFor(() => readies() >= readiesBefore + 2 && fake.subscriptions.size === 1, 'the WebSocket to reconnect')
      const readsWhenReconnected = readsOf(1002)
      // The next read of Zone Two comes with the first poll after 90 seconds.
      ;(latestPlatform as unknown as { lastSingleReadAt: Map<string, number> }).lastSingleReadAt.clear()
      await resync()

      await waitFor(() => readsOf(1002) > readsWhenReconnected, 'Zone Two to be read again')
      expect(logged('info', 'Stopped polling Zone Two')).toBe(false)
    })

    it('removes all three when exactly three accessories are due', async () => {
      for (const n of [3, 4]) {
        fake.devices.set(1000 + n, placeholderDevice(n))
      }
      await startPlatform()
      for (const id of [1002, 1003, 1004]) {
        fake.devices.delete(id)
      }
      await restart()
      for (const name of ['Zone Two', 'Zone 3', 'Zone 4']) {
        accessoryNamed(name).context.missingSince = Date.now() - DAY_AND_AN_HOUR_MS
      }

      await restart()

      expect(names()).toEqual(['Zone One'])
    })

    it('removes an accessory whose device is still missing at a startup 24 hours later', async () => {
      await startPlatform()
      fake.devices.delete(1002)
      await restart()
      expect(names()).toEqual(['Zone One', 'Zone Two'])
      accessoryNamed('Zone Two').context.missingSince = Date.now() - DAY_AND_AN_HOUR_MS

      await restart()

      expect(names()).toEqual(['Zone One'])
      expect(logged('info', 'Removing Zone Two')).toBe(true)
    })

    it('forgets the missing mark when the device comes back', async () => {
      await startPlatform()
      const zoneTwo = fake.devices.get(1002)
      fake.devices.delete(1002)
      await restart()
      expect(typeof accessoryNamed('Zone Two').context.missingSince).toBe('number')
      fake.devices.set(1002, zoneTwo!)
      accessoryNamed('Zone Two').context.missingSince = Date.now() - DAY_AND_AN_HOUR_MS

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(accessoryNamed('Zone Two').context.missingSince).toBeUndefined()
    })

    it('removes nothing when more than three accessories are due at once', async () => {
      for (const n of [3, 4, 5]) {
        fake.devices.set(1000 + n, placeholderDevice(n))
      }
      await startPlatform()
      for (const id of [1002, 1003, 1004, 1005]) {
        fake.devices.delete(id)
      }
      await restart()
      for (const name of ['Zone Two', 'Zone 3', 'Zone 4', 'Zone 5']) {
        accessoryNamed(name).context.missingSince = Date.now() - DAY_AND_AN_HOUR_MS
      }

      await restart()

      expect(names()).toHaveLength(5)
      expect(logged('warn', 'too many to remove at once')).toBe(true)
    })

    it('keeps accessories, unmarked, when one residence answers with an empty list', async () => {
      accountAt(0).residenceIds = [100, 101]
      fake.setResidence(1002, 101)
      await startPlatform()
      fake.failNext('devices', { status: 200, body: '[]', path: '/api/Residences/101/iotSwitches' })

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(accessoryNamed('Zone Two').context.missingSince).toBeUndefined()
    })

    it('treats a device Leviton marks deleted as missing', async () => {
      await startPlatform()
      fake.setDeviceState(1002, { deleted: true })

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(typeof accessoryNamed('Zone Two').context.missingSince).toBe('number')
    })

    it('never removes accessories when removeMissingDevices is off', async () => {
      await startPlatform()
      fake.devices.delete(1002)
      await restart({ ...CONFIG, removeMissingDevices: false })
      expect(logged('info', "'removeMissingDevices' is off")).toBe(true)
      accessoryNamed('Zone Two').context.missingSince = Date.now() - DAY_AND_AN_HOUR_MS

      await restart({ ...CONFIG, removeMissingDevices: false })

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(logged('warn', 'for over 24 hours: Zone Two. Remove manually.')).toBe(true)
    })

    it('skips a residence shared through a permission with no account, as before', async () => {
      fake.sharedResidenceIds = [101]
      fake.setResidence(1002, 101)
      // Only Zone One is listed, so only its subscription is expected.
      fake.devices.delete(1002)

      await startPlatform()

      expect(names()).toEqual(['Zone One'])
      expect(fake.requests.some(request => request.path === '/api/Residences/101/iotSwitches')).toBe(false)
    })

    it('keeps an accessory, unmarked, when its residence is now only shared with the person', async () => {
      accountAt(0).residenceIds = [100, 101]
      fake.setResidence(1002, 101)
      await startPlatform()
      accountAt(0).residenceIds = [100]
      fake.sharedResidenceIds = [101]

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(accessoryNamed('Zone Two').context.missingSince).toBeUndefined()
      expect(logged('warn', 'a residence is shared with you directly, which the plugin does not read')).toBe(true)
    })

    it('says why it finds nothing when every residence is only shared with the person', async () => {
      fake.accounts = []
      fake.sharedResidenceIds = [101]

      new LevitonDecoraSmartPlatform(homebridge.log, CONFIG, homebridge.api)
      await homebridge.launch()

      expect(logged('warn', 'Every residence is shared with you directly, which the plugin does not read')).toBe(true)
    })

    it('sets up cached accessories when every residence lists no devices', async () => {
      await startPlatform()
      fake.failNext('devices', { status: 200, body: '[]' })

      await restart()

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(setListeners('Zone One')).toBeGreaterThan(0)
      expect(accessoryNamed('Zone One').context.missingSince).toBeUndefined()
    })

    describe('a partial answer marks nothing', () => {
      // Each case below hides Zone Two (residence 101 or account 11) behind one
      // kind of incomplete answer. Zone Two must be kept and not marked missing.
      async function expectZoneTwoKeptUnmarked(): Promise<void> {
        await restart()
        expect(names()).toEqual(['Zone One', 'Zone Two'])
        expect(accessoryNamed('Zone Two').context.missingSince).toBeUndefined()
        expect(setListeners('Zone Two')).toBeGreaterThan(0)
      }

      async function startWithTwoResidences(): Promise<void> {
        accountAt(0).residenceIds = [100, 101]
        fake.setResidence(1002, 101)
        await startPlatform()
      }

      async function startWithTwoAccounts(): Promise<void> {
        fake.accounts.push({ id: 11, primaryResidenceId: 101, residenceIds: [101] })
        fake.setResidence(1002, 101)
        await startPlatform()
      }

      it('when the residence list is empty though the account has a primary residence', async () => {
        await startWithTwoResidences()
        fake.failNext('residences', { status: 200, body: '[]' })
        await expectZoneTwoKeptUnmarked()
      })

      it('when a residence in the list has no id', async () => {
        await startWithTwoResidences()
        fake.failNext('residences', { status: 200, body: '[{"id":100},{"name":"Home"}]' })
        await expectZoneTwoKeptUnmarked()
      })

      it('when the residence list is not a list', async () => {
        await startWithTwoResidences()
        fake.failNext('residences', { status: 200, body: '{"id":100}' })
        await expectZoneTwoKeptUnmarked()
      })

      it('when a device list is not a list', async () => {
        await startWithTwoResidences()
        fake.failNext('devices', { status: 200, body: '{}', path: '/api/Residences/101/iotSwitches' })
        await expectZoneTwoKeptUnmarked()
      })

      it('when a listed device has no serial', async () => {
        await startWithTwoResidences()
        const { serial: _serial, ...withoutSerial } = fake.devices.get(1002)!
        fake.failNext('devices', { status: 200, body: JSON.stringify([withoutSerial]), path: '/api/Residences/101/iotSwitches' })
        await expectZoneTwoKeptUnmarked()
      })

      it('when an account answer has no id', async () => {
        await startWithTwoAccounts()
        fake.failNext('account', { status: 200, body: '{"name":"Home"}', path: '/api/ResidentialAccounts/11' })
        await expectZoneTwoKeptUnmarked()
      })

      it('when an account has no residences', async () => {
        await startWithTwoAccounts()
        accountAt(1).primaryResidenceId = null
        accountAt(1).residenceIds = []
        await expectZoneTwoKeptUnmarked()
      })

      it('when a permission names no account or residence', async () => {
        await startWithTwoAccounts()
        fake.failNext('permissions', { status: 200, body: '[{"residentialAccountId":10},{"access":"owner"}]' })
        await expectZoneTwoKeptUnmarked()
      })
    })
  })

  describe('HomeKit writes during startup', () => {
    function zoneTwoOn() {
      return serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)
    }

    function writesTo(deviceId: number) {
      return fake.requests.filter(request => request.route === 'setDevice' && request.path.endsWith(`/${deviceId}`))
    }

    it('answers No Response to a read until Leviton has reported the device in this run', async () => {
      fake.setDeviceState(1002, { power: 'ON' })
      await startPlatform()
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
      fake.failNext('login', { delayMs: 400, passThrough: true })

      const launching = restartWithoutWaiting()
      fake.setDeviceState(1002, { power: 'OFF' })
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      await launching

      await expect(homekitRead(zoneTwoOn())).resolves.toBe(false)
    })

    it('sends a write that arrives while sign-in is still running, with no extra sign-in', async () => {
      await startPlatform()
      fake.setDeviceState(1002, { power: 'OFF' })
      fake.failNext('login', { delayMs: 400, passThrough: true })
      const loginsBefore = fake.count('login')

      const launching = restartWithoutWaiting()
      await homekitWrite(zoneTwoOn(), true)
      await launching

      expect(writesTo(1002)).toHaveLength(1)
      expect(writesTo(1002)[0]?.body).toEqual({ power: 'ON' })
      expect(fake.devices.get(1002)?.power).toBe('ON')
      expect(fake.count('login') - loginsBefore).toBe(1)
    })

    it('keeps the startup write when the startup status read is stale', async () => {
      await startPlatform()
      fake.setDeviceState(1002, { power: 'OFF' })
      fake.failNext('login', { delayMs: 400, passThrough: true })
      // Leviton's startup device list shows Zone Two as it was before the write.
      staleList(1002, { power: 'OFF' })

      const launching = restartWithoutWaiting()
      await homekitWrite(zoneTwoOn(), true)
      await launching

      expect(zoneTwoOn().value).toBe(true)
    })

    it('sends a write once signed in, even when the rest of discovery fails', async () => {
      await startPlatform()
      // Sign-in works; listing residences fails for this whole startup.
      fake.failNext('permissions', { status: 502 }, 20)

      await restartWithoutWaiting()
      await homekitWrite(zoneTwoOn(), true)

      expect(writesTo(1002)).toHaveLength(1)
    })

    it('answers No Response at once, and sends nothing, when Leviton cannot be reached at startup', async () => {
      await startPlatform()
      // Every sign-in attempt in this startup fails at the load balancer.
      fake.failNext('login', { status: 502 }, 20)

      await restartWithoutWaiting()
      const started = Date.now()

      await expect(homekitWrite(zoneTwoOn(), true)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      expect(Date.now() - started).toBeLessThan(2000)
      expect(fake.requests.some(request => request.route === 'setDevice')).toBe(false)
      expect(logged('warn', 'failed after')).toBe(true)
      expect(logged('warn', 'Could not sign in to My Leviton. Trying again')).toBe(true)
    })

    it('fails at once when Leviton rejects the password at startup', async () => {
      await startPlatform()

      await restartWithoutWaiting({ ...CONFIG, password: 'wrong-password' })
      const started = Date.now()

      await expect(homekitWrite(zoneTwoOn(), true)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      expect(Date.now() - started).toBeLessThan(2000)
      expect(logged('error', 'Leviton rejected the sign-in')).toBe(true)
    })

    it('refuses a write to a device excluded in the settings instead of sending it', async () => {
      await startPlatform()
      fake.failNext('login', { delayMs: 400, passThrough: true })

      const launching = restartWithoutWaiting({ ...CONFIG, excludedSerials: ['SERIAL-0002'] })
      await expect(homekitWrite(zoneTwoOn(), true)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      await launching

      expect(writesTo(1002)).toHaveLength(0)
    })

    it('says Homebridge is shutting down when it stops during the wait', async () => {
      await startPlatform()
      fake.failNext('login', { delayMs: 2000, passThrough: true })

      void restartWithoutWaiting()
      const write = homekitWrite(zoneTwoOn(), true)
      // Internal state, read only to know the write is now waiting on the sign-in.
      const waiting = () => (latestPlatform as unknown as { signInWaiters: Set<unknown> }).signInWaiters.size
      await waitFor(() => waiting() === 1, 'the write to wait for sign-in')
      homebridge.shutdown()

      await expect(write).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      expect(logged('warn', 'shutting down')).toBe(true)
      expect(logged('warn', 'not signed in')).toBe(false)
      expect(waiting()).toBe(0)
    })

    it('fails a replaced write, never sent, when the write that replaced it fails', async () => {
      await startPlatform()
      // Every sign-in attempt in this startup waits, then fails at the load balancer.
      fake.failNext('login', { status: 502, delayMs: 300 }, 3)

      const launching = restartWithoutWaiting()
      const first = homekitWrite(zoneTwoOn(), true)
      // Internal state, read only to know the first write is now waiting on the sign-in.
      const waiting = () => (latestPlatform as unknown as { signInWaiters: Set<unknown> }).signInWaiters.size
      await waitFor(() => waiting() === 1, 'the first write to wait for sign-in')
      const second = homekitWrite(zoneTwoOn(), false)

      await expect(second).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      await expect(first).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      await launching
      expect(writesTo(1002)).toHaveLength(0)
      expect(zoneTwoOn().value).toBe(false)
    })

    it('starts normally, and still refuses writes, with an exclusion list that is not a list of text', async () => {
      await startPlatform()
      const config = { ...CONFIG, excludedSerials: [12345], excludedModels: 'DW15S' } as unknown as LevitonConfig

      await restart(config)

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      await expect(homekitWrite(zoneTwoOn(), true)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      expect(writesTo(1002)).toHaveLength(0)
    })

    it('starts normally, and keeps the accessory with working handlers, when a cached serial is a number', async () => {
      await startPlatform()
      const uuid = accessoryNamed('Zone Two').UUID
      ;(accessoryNamed('Zone Two').context.device as { serial: unknown }).serial = 2

      const launching = restartWithoutWaiting()
      expect(setListeners('Zone Two')).toBeGreaterThan(0)
      await launching

      expect(names()).toEqual(['Zone One', 'Zone Two'])
      expect(accessoryNamed('Zone Two').UUID).toBe(uuid)
      expect(logged('warn', 'Could not prepare Zone Two for HomeKit changes')).toBe(false)
    })
  })

  describe('a tap that Leviton echoes while its answer is lost', () => {
    function zoneTwoOn() {
      return serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)
    }

    function writesTo(deviceId: number) {
      return fake.requests.filter(request => request.route === 'setDevice' && request.path.endsWith(`/${deviceId}`))
    }

    /**
     * Every attempt to change the device gets no answer before HomeKit's limit. With `applied`,
     * Leviton still applies the first attempt and echoes it on the WebSocket.
     */
    function loseAnswers(deviceId: number, applied: boolean): void {
      const path = `/api/IotSwitches/${deviceId}`
      fake.failNext('setDevice', { status: 504, delayMs: 9000, path, applied })
      fake.failNext('setDevice', { status: 504, delayMs: 9000, path }, 4)
    }

    /** The API request and error counts that the health heartbeat reports from. */
    function apiCounts(platform: LevitonDecoraSmartPlatform): { requests: number; errors: number } {
      const { diagnostics } = platform as unknown as { diagnostics: { apiRequests: number; apiErrors: number } }
      return { requests: diagnostics.apiRequests, errors: diagnostics.apiErrors }
    }

    /**
     * Counts device writes that have settled. A write's request is counted in
     * diagnostics before its promise settles, so once this reaches the number
     * of writes sent, their samples are in.
     */
    function countSettledWrites(platform: LevitonDecoraSmartPlatform): () => number {
      type Write = (...args: unknown[]) => Promise<unknown>
      const { client } = platform as unknown as { client: { setDeviceState: Write } }
      const original = client.setDeviceState.bind(client)
      let settled = 0
      client.setDeviceState = (...args) => original(...args).finally(() => {
        settled++
      })
      return () => settled
    }

    /** The one log line about a HomeKit tap on the device. */
    function tapLine(name: string): string | undefined {
      return homebridge.lines.find(line => line.level === 'info' && line.message.startsWith(`${name}: `) && line.message.includes('(HomeKit |'))?.message
    }

    it('succeeds on Leviton\'s echo of the change, and says so when the request had to be sent again', async () => {
      const platform = await startPlatform()
      fake.setDeviceState(1002, { power: 'OFF' })
      // The first attempt gets a quick 502; Leviton applies the second, but its answer is lost.
      fake.failNext('setDevice', { status: 502, path: '/api/IotSwitches/1002' })
      loseAnswers(1002, true)
      const settledWrites = countSettledWrites(platform)
      const before = apiCounts(platform)
      const started = Date.now()

      await expect(homekitWrite(zoneTwoOn(), true)).resolves.toBeUndefined()

      expect(Date.now() - started).toBeLessThan(2500)
      expect(writesTo(1002)).toHaveLength(2)
      expect(zoneTwoOn().value).toBe(true)
      expect(tapLine('Zone Two')).toMatch(/^Zone Two: ON \(HomeKit \| \d+ms, 2 attempts, ws confirmed\)$/)
      // The stopped request is counted once it settles, as one request that did not fail.
      await waitFor(() => settledWrites() === 1, 'the stopped request to settle')
      expect(apiCounts(platform).errors).toBe(before.errors)
    })

    it.each([
      ['off', { power: 'OFF' as const }],
      ['on at another level', { power: 'ON' as const, brightness: 80 }],
    ])('succeeds on the echoes of a tap with a level, to a light that was %s', async (_name, before) => {
      const platform = await startPlatform()
      fake.setDeviceState(1001, before)
      loseAnswers(1001, true)
      const light = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb')
      const settledWrites = countSettledWrites(platform)
      const counts = apiCounts(platform)
      const started = Date.now()

      await expect(Promise.all([
        homekitWrite(light.getCharacteristic(fakeHap.Characteristic.On), true),
        homekitWrite(light.getCharacteristic(fakeHap.Characteristic.Brightness), 30),
      ])).resolves.toEqual([undefined, undefined])

      expect(Date.now() - started).toBeLessThan(2500)
      expect(writesTo(1001)).toHaveLength(1)
      expect(tapLine('Zone One')).toMatch(/^Zone One: ON 30% \(HomeKit \| \d+ms\)$/)
      await waitFor(() => settledWrites() === 1, 'the stopped request to settle')
      expect(apiCounts(platform).errors).toBe(counts.errors)
    })

    it('still fails when the only update is the switch\'s own report', async () => {
      await startPlatform()
      fake.setDeviceState(1002, { power: 'OFF' })
      loseAnswers(1002, false)

      const tap = homekitWrite(zoneTwoOn(), true)
      await waitFor(() => writesTo(1002).length === 1, 'the tap to reach Leviton')
      // A report from the switch can describe an earlier command, so it does not end the tap.
      fake.push(1002, { power: 'ON', rssi: -60, chgReason: 3 })

      await expect(tap).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
    })
  })

  describe('a HomeKit write that a newer one replaces', () => {
    function zoneTwoOn() {
      return serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)
    }

    function writesTo(deviceId: number) {
      return fake.requests.filter(request => request.route === 'setDevice' && request.path.endsWith(`/${deviceId}`))
    }

    it('retries a tap whose first attempt gets no answer, and succeeds within the time limit', async () => {
      await startPlatform()
      // Leviton's load balancer holds the first attempt past HomeKit's limit, then answers 504.
      fake.failNext('setDevice', { status: 504, delayMs: 9000, path: '/api/IotSwitches/1002' })
      const started = Date.now()

      await expect(homekitWrite(zoneTwoOn(), true)).resolves.toBeUndefined()

      expect(Date.now() - started).toBeLessThan(5000)
      expect(writesTo(1002)).toHaveLength(2)
      expect(fake.devices.get(1002)?.power).toBe('ON')
      expect(zoneTwoOn().value).toBe(true)
      expect(logged('info', 'Zone Two: ON (HomeKit | ')).toBe(true)
      expect(homebridge.lines.some(line => /^Zone Two: ON \(HomeKit \| \d+ms, 2 attempts\)$/.test(line.message))).toBe(true)
    })

    it('keeps the newer value when the replaced write was waiting to retry', async () => {
      await startPlatform()
      // The first write gets a fast 502, so the client waits before its retry.
      fake.failNext('setDevice', { status: 502, path: '/api/IotSwitches/1002' })

      const first = homekitWrite(zoneTwoOn(), true)
      await waitFor(() => writesTo(1002).length === 1, 'the first write to reach Leviton')
      const second = homekitWrite(zoneTwoOn(), false)

      await expect(second).resolves.toBeUndefined()
      await expect(first).resolves.toBeUndefined()
      expect(fake.devices.get(1002)?.power).toBe('OFF')
      expect(zoneTwoOn().value).toBe(false)
    })

    it('succeeds with the newer write, and HomeKit shows the newer value', async () => {
      await startPlatform()
      // The first write hangs at Leviton, so the second replaces it while it runs.
      fake.failNext('setDevice', { status: 502, delayMs: 5000, path: '/api/IotSwitches/1002' })

      const first = homekitWrite(zoneTwoOn(), true)
      await waitFor(() => writesTo(1002).length === 1, 'the first write to reach Leviton')
      const second = homekitWrite(zoneTwoOn(), false)

      await expect(second).resolves.toBeUndefined()
      await expect(first).resolves.toBeUndefined()
      expect(zoneTwoOn().value).toBe(false)
      expect(fake.devices.get(1002)?.power).toBe('OFF')
    })

    it('passes the newest outcome along a chain of replaced writes', async () => {
      await startPlatform()
      fake.failNext('setDevice', { status: 502, delayMs: 5000, path: '/api/IotSwitches/1002' }, 2)

      const first = homekitWrite(zoneTwoOn(), true)
      await waitFor(() => writesTo(1002).length === 1, 'the first write to reach Leviton')
      const second = homekitWrite(zoneTwoOn(), false)
      await waitFor(() => writesTo(1002).length === 2, 'the second write to reach Leviton')
      const third = homekitWrite(zoneTwoOn(), true)

      await expect(third).resolves.toBeUndefined()
      await expect(second).resolves.toBeUndefined()
      await expect(first).resolves.toBeUndefined()
      expect(zoneTwoOn().value).toBe(true)
      expect(fake.devices.get(1002)?.power).toBe('ON')
    })
  })

  describe('status reads that disagree with what HomeKit already knows', () => {
    // Debug logging, so an ignored read shows in the log and a test can wait for it.
    const DEBUG: LevitonConfig = { ...CONFIG, loglevel: 'debug' }

    function onOf(name: string, kind: 'Lightbulb' | 'Switch') {
      return serviceOf(homebridge.accessories, name, kind).getCharacteristic(fakeHap.Characteristic.On)
    }

    function staleRead(deviceId: number, change: Record<string, unknown>): void {
      staleList(deviceId, change)
    }

    function ignored(name: string): boolean {
      return logged('info', `Ignored status read for ${name}`)
    }

    it('ignores a read that disagrees with a recent WebSocket update (numeric device ids)', async () => {
      await startPlatform(DEBUG)
      const on = onOf('Zone One', 'Lightbulb')
      fake.push(1001, { power: 'OFF', rssi: -60, chgReason: 1 })
      await waitFor(() => on.value === false, 'the push')
      staleRead(1001, { power: 'ON' })

      fake.dropSockets()
      await waitFor(() => on.value === true || ignored('Zone One'), 'the resync read to be handled')

      expect(on.value).toBe(false)
    })

    it('ignores a read that disagrees with a HomeKit write while the WebSocket shows nothing', async () => {
      await startPlatform(DEBUG)
      fake.echoWrites = false
      const on = onOf('Zone Two', 'Switch')
      await homekitWrite(on, true)
      staleRead(1002, { power: 'OFF' })

      fake.dropSockets()
      await waitFor(() => on.value === false || ignored('Zone Two'), 'the resync read to be handled')

      expect(on.value).toBe(true)
    })

    it('ignores a read that arrives while a HomeKit write is still running', async () => {
      await startPlatform(DEBUG)
      fake.echoWrites = false
      const on = onOf('Zone Two', 'Switch')
      fake.failNext('setDevice', { delayMs: 3000, passThrough: true })
      staleRead(1002, { power: 'OFF' })

      const shownBefore = on.history.length
      const write = homekitWrite(on, true)
      await waitFor(() => fake.count('setDevice') === 1, 'the write to reach Leviton')
      fake.dropSockets()
      await waitFor(
        () => on.history.slice(shownBefore).includes(false) || logged('info', 'Zone Two: a HomeKit write to it is running'),
        'the resync read to be handled',
      )
      await write

      // HomeKit was never shown the old state while the write ran.
      expect(on.history.slice(shownBefore)).not.toContain(false)
      expect(on.value).toBe(true)
    })

    it('does not apply a power or level that is not valid', async () => {
      await startPlatform(DEBUG)
      const light = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb')
      // A push with no power or level still clears the client's short status cache.
      fake.push(1001, { occupancy: false })
      await waitFor(() => logged('info', 'WebSocket: Zone One'), 'the push')
      staleRead(1001, { power: null, brightness: 'bright' })
      const on = light.getCharacteristic(fakeHap.Characteristic.On)

      fake.dropSockets()
      await waitFor(() => on.value === false || logged('info', 'Ignored a power or level that is not valid'), 'the resync read to be handled')

      expect(on.value).toBe(true)
      expect(light.getCharacteristic(fakeHap.Characteristic.Brightness).value).toBe(40)
    })

    it('carries the level of a write that a newer command replaced', async () => {
      await startPlatform(DEBUG)
      const light = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb')
      fake.failNext('setDevice', { delayMs: 2000, passThrough: true })

      const level = homekitWrite(light.getCharacteristic(fakeHap.Characteristic.Brightness), 30)
      await waitFor(() => fake.count('setDevice') === 1, 'the level write to reach Leviton')
      await homekitWrite(light.getCharacteristic(fakeHap.Characteristic.On), true)
      await level

      const writes = fake.requests.filter(request => request.route === 'setDevice')
      expect(writes.at(-1)?.body).toEqual({ power: 'ON', brightness: 30 })
    })

    it('sends OFF alone when it replaces a running level write', async () => {
      await startPlatform(DEBUG)
      const light = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb')
      fake.failNext('setDevice', { delayMs: 2000, passThrough: true })

      const level = homekitWrite(light.getCharacteristic(fakeHap.Characteristic.Brightness), 30)
      await waitFor(() => fake.count('setDevice') === 1, 'the level write to reach Leviton')
      await homekitWrite(light.getCharacteristic(fakeHap.Characteristic.On), false)
      await level

      const writes = fake.requests.filter(request => request.route === 'setDevice')
      expect(writes.at(-1)?.body).toEqual({ power: 'OFF' })
    })

    it('does not carry OFF into a level write that replaces it', async () => {
      await startPlatform(DEBUG)
      const light = serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb')
      fake.failNext('setDevice', { delayMs: 2000, passThrough: true })

      const off = homekitWrite(light.getCharacteristic(fakeHap.Characteristic.On), false)
      await waitFor(() => fake.count('setDevice') === 1, 'the OFF write to reach Leviton')
      await homekitWrite(light.getCharacteristic(fakeHap.Characteristic.Brightness), 30)
      await off

      const writes = fake.requests.filter(request => request.route === 'setDevice')
      expect(writes.at(-1)?.body).toEqual({ brightness: 30 })
    })

    it('accepts the re-read after a failed write that Leviton applied anyway', async () => {
      await startPlatform(DEBUG)
      fake.echoWrites = false
      const on = onOf('Zone Two', 'Switch')
      await homekitWrite(on, true)
      // The OFF request fails at the load balancer on every attempt (5), but the switch turned off.
      fake.failNext('setDevice', { status: 502 }, 5)
      fake.setDeviceState(1002, { power: 'OFF' })

      await expect(homekitWrite(on, false)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      expect(on.value).toBe(true)

      await waitFor(() => on.value === false, 'the re-read 3 s after the failure', 8000)
    })
  })

  describe('sign-in', () => {
    // Pretends the last sign-in was long ago, so a refused request is blamed on the token.
    function signedInLongAgo(platform: LevitonDecoraSmartPlatform): void {
      ;(platform as unknown as { lastSignInAt: number }).lastSignInAt = Date.now() - 10 * 60 * 1000
    }

    it('stops signing in after Leviton rejects a changed password, and Leviton refuses each write', async () => {
      const platform = await startPlatform()
      signedInLongAgo(platform)
      fake.password = 'changed-password'
      fake.revokeTokens()
      const on = serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)

      await expect(homekitWrite(on, true)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)
      expect(logged('error', 'Leviton rejected the sign-in')).toBe(true)
      const logins = fake.count('login')
      const writes = fake.count('setDevice')

      await expect(homekitWrite(on, true)).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE)

      // The write goes to Leviton with the old token, which Leviton refuses; no sign-in starts.
      expect(fake.count('login')).toBe(logins)
      expect(fake.count('setDevice')).toBe(writes + 1)
    })

    it('signs in once for a residence Leviton refuses, then blames the residence', async () => {
      const platform = await startPlatform()
      const polling = () => (platform as unknown as { isPolling: boolean }).isPolling
      fake.failNext('devices', { status: 401, path: '/api/Residences/100/iotSwitches' }, 20)
      const logins = fake.count('login')
      const resync = async (): Promise<void> => {
        const reads = listReadsOf(100)
        await waitFor(() => fake.subscriptions.size === 2, 'subscriptions')
        fake.dropSockets()
        await waitFor(() => listReadsOf(100) > reads, 'the resync read')
        await waitFor(() => !polling() && fake.subscriptions.size === 2, 'the resync poll to finish')
      }

      await resync()
      expect(fake.count('login')).toBe(logins + 1)

      await resync()
      expect(fake.count('login')).toBe(logins + 1)
    })

    it('signs in again at once when Leviton revokes the token soon after startup', async () => {
      await startPlatform()
      fake.revokeTokens()
      const on = serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(fakeHap.Characteristic.On)

      await homekitWrite(on, true)

      expect(fake.devices.get(1002)?.power).toBe('ON')
    })

    it('signs in again when the WebSocket goes silent on its token twice', async () => {
      const platform = await startPlatform()
      signedInLongAgo(platform)
      fake.silentSocketTokens.add(fake.latestToken)
      const logins = fake.count('login')

      fake.dropSockets()

      await waitFor(() => fake.count('login') === logins + 1, 'a new sign-in', 8000)
      await waitFor(() => fake.subscriptions.size === 2, 'the socket to be ready with the new token', 8000)
    })
  })
})
