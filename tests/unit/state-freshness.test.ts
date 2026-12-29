/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview What HomeKit reads while Leviton cannot be reached, before it
 * has reported a device, and after part of the account failed to load.
 *
 * The API client and WebSocket are mocks and time is faked, so an outage of
 * several minutes takes no real time. Homebridge and HAP are the double in
 * tests/support/homebridge-double.ts.
 */

jest.mock('../../src/api/client')
jest.mock('../../src/api/websocket')

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { LevitonApiClient } from '../../src/api/client'
import { createWebSocket } from '../../src/api/websocket'
import { ApiResponseError, AuthenticationError } from '../../src/errors'
import { LevitonDecoraSmartPlatform, registerPlatform } from '../../src/platform'
import type { LevitonConfig } from '../../src/types'
import { HAP_STATUS, createHomebridgeDouble, fakeHap, homekitRead, homekitWrite, serviceOf } from '../support/homebridge-double'
import type { CachedAccessory, FakeCharacteristic, HomebridgeDouble } from '../support/homebridge-double'

const { Characteristic } = fakeHap
const NO_RESPONSE = HAP_STATUS.SERVICE_COMMUNICATION_FAILURE
const MINUTE_MS = 60_000

const CONFIG: LevitonConfig = {
  platform: 'MyLevitonDecoraSmart',
  name: 'My Leviton',
  email: 'user@example.com',
  password: 'test-password',
}

type LeviDevice = Record<string, unknown> & { id: number }
type PushConfig = { onConnectionChange: (connected: boolean) => void; onTokenRejected: () => void }

const zoneOne = (): LeviDevice => ({ id: 1001, name: 'Zone One', serial: 'SERIAL-0001', model: 'DW6HD', power: 'ON', brightness: 40, minLevel: 1, maxLevel: 100 })
const zoneTwo = (): LeviDevice => ({ id: 1002, name: 'Zone Two', serial: 'SERIAL-0002', model: 'DW15S', power: 'ON' })
const zoneThree = (): LeviDevice => ({ id: 1003, name: 'Zone Three', serial: 'SERIAL-0003', model: 'D2MSD', power: 'ON', brightness: 60, occupancy: true, motion: false })

describe('the state HomeKit reads', () => {
  let homebridge: HomebridgeDouble
  let storagePath: string
  /** Each residence's device list, by residence id. A list that is an Error fails its request. */
  let lists: Map<string, LeviDevice[] | Error>
  let client: Record<'login' | 'getResidentialPermissions' | 'getResidentialAccount' | 'getResidences' | 'getDevices' | 'getDeviceStatus' | 'setDeviceState' | 'invalidateDeviceCache' | 'getStatus', jest.Mock>
  let socket: Record<'close' | 'pause' | 'updateLoginResponse' | 'forceReconnect' | 'getStatus', jest.Mock>

  beforeEach(() => {
    jest.useFakeTimers()
    storagePath = fs.mkdtempSync(path.join(os.tmpdir(), 'myleviton-freshness-'))
    homebridge = createHomebridgeDouble(storagePath)
    registerPlatform(homebridge.api)
    lists = new Map([['100', [zoneOne(), zoneTwo()]]])
    client = {
      login: jest.fn(() => Promise.resolve({ id: 'test-token', userId: 'user-1', ttl: 5_184_000 })),
      getResidentialPermissions: jest.fn(() => Promise.resolve([{ residentialAccountId: '10' }])),
      getResidentialAccount: jest.fn(() => Promise.resolve({ id: '10', primaryResidenceId: '100' })),
      getResidences: jest.fn(() => Promise.resolve([...lists.keys()].map(id => ({ id })))),
      getDevices: jest.fn((residenceId: string) => {
        const list = lists.get(residenceId)
        return list instanceof Error ? Promise.reject(list) : Promise.resolve(list)
      }),
      getDeviceStatus: jest.fn((id: number) => {
        const device = [...lists.values()].flatMap(list => (list instanceof Error ? [] : list)).find(entry => entry.id === id)
        return device ? Promise.resolve(device) : Promise.reject(new ApiResponseError(404, 'Not Found'))
      }),
      setDeviceState: jest.fn(() => Promise.resolve({})),
      invalidateDeviceCache: jest.fn(),
      getStatus: jest.fn(),
    }
    ;(LevitonApiClient as unknown as jest.Mock).mockImplementation(() => client)
    socket = {
      close: jest.fn(),
      pause: jest.fn(),
      updateLoginResponse: jest.fn(),
      forceReconnect: jest.fn(),
      getStatus: jest.fn(() => ({ lastInboundAt: Date.now() })),
    }
    ;(createWebSocket as jest.Mock).mockImplementation(() => socket)
  })

  afterEach(() => {
    homebridge.shutdown()
    jest.useRealTimers()
    fs.rmSync(storagePath, { recursive: true, force: true })
  })

  /** Starts a platform on `cache`, as Homebridge does, and waits for startup. */
  async function start(config: LevitonConfig = CONFIG, cache: CachedAccessory[] = []): Promise<LevitonDecoraSmartPlatform> {
    homebridge = createHomebridgeDouble(storagePath, cache)
    registerPlatform(homebridge.api)
    const platform = new LevitonDecoraSmartPlatform(homebridge.log, config, homebridge.api)
    for (const accessory of homebridge.accessories) {
      platform.configureAccessory(accessory as unknown as Parameters<typeof platform.configureAccessory>[0])
    }
    const launching = homebridge.launch()
    await jest.advanceTimersByTimeAsync(0)
    await launching
    return platform
  }

  const restart = (config: LevitonConfig = CONFIG): Promise<LevitonDecoraSmartPlatform> => start(config, homebridge.shutdown())

  /** What the plugin gave the WebSocket client it created last. */
  function push(): PushConfig {
    const config: unknown = (createWebSocket as jest.Mock).mock.calls.at(-1)?.[4]
    return config as PushConfig
  }

  function sendPush(payload: Record<string, unknown>): void {
    const callback: unknown = (createWebSocket as jest.Mock).mock.calls.at(-1)?.[2]
    ;(callback as (payload: Record<string, unknown>) => void)(payload)
  }

  /** Ids of the devices the current WebSocket subscribed to. */
  function subscribed(): unknown[] {
    const devices: unknown = (createWebSocket as jest.Mock).mock.calls.at(-1)?.[1]
    return (devices as LeviDevice[]).map(device => device.id).sort()
  }

  const zoneOneOn = (): FakeCharacteristic => serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(Characteristic.On)
  const zoneOneLevel = (): FakeCharacteristic => serviceOf(homebridge.accessories, 'Zone One', 'Lightbulb').getCharacteristic(Characteristic.Brightness)
  const zoneTwoOn = (): FakeCharacteristic => serviceOf(homebridge.accessories, 'Zone Two', 'Switch').getCharacteristic(Characteristic.On)
  const motion = (): FakeCharacteristic => serviceOf(homebridge.accessories, 'Zone Three', 'MotionSensor').getCharacteristic(Characteristic.MotionDetected)
  const sensorState = (): FakeCharacteristic => serviceOf(homebridge.accessories, 'Leviton Cloud', 'ContactSensor').getCharacteristic(Characteristic.ContactSensorState)
  const logged = (level: 'info' | 'warn' | 'error', text: string): boolean =>
    homebridge.lines.some(line => line.level === level && line.message.includes(text))

  /** Every request to Leviton fails and the WebSocket is down. */
  function cloudDown(): void {
    for (const residenceId of lists.keys()) {
      lists.set(residenceId, new ApiResponseError(502, 'Bad Gateway'))
    }
    client.login.mockImplementation(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))
    client.setDeviceState.mockImplementation(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))
  }

  describe('during a Leviton outage', () => {
    it('is the last value for the first minutes, then No Response, then live again', async () => {
      await start()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      cloudDown()
      push().onConnectionChange(false)
      await jest.advanceTimersByTimeAsync(3 * MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)

      await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneOneLevel())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)

      // The switch was turned off meanwhile.
      lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
      await jest.advanceTimersByTimeAsync(MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
    })

    it('stays No Response after the WebSocket comes back, until the devices are read again', async () => {
      await start()
      push().onConnectionChange(true)
      cloudDown()
      push().onConnectionChange(false)
      await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)

      // Pushes carry only new changes, so they say nothing about the minutes before.
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(1000)
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)

      // The next short poll reads them, not the one two minutes later.
      lists.set('100', [zoneOne(), zoneTwo()])
      await jest.advanceTimersByTimeAsync(31_000)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('does not count a value as current because a write to another device worked', async () => {
      await start()
      push().onConnectionChange(true)
      cloudDown()
      push().onConnectionChange(false)
      client.setDeviceState.mockImplementation(() => Promise.resolve({}))
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      const write = homekitWrite(zoneTwoOn(), false)
      await jest.advanceTimersByTimeAsync(100)
      await write

      await expect(homekitRead(zoneTwoOn())).resolves.toBe(false)
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    })
  })

  describe('stays live', () => {
    it('through a WebSocket drop, also when the last poll was long ago', async () => {
      await start({ ...CONFIG, connectedPollInterval: 3600 })
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(50 * MINUTE_MS)

      push().onConnectionChange(false)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      await jest.advanceTimersByTimeAsync(20_000)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      push().onConnectionChange(true)

      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('through a few minutes of failures, also with the shortest poll intervals', async () => {
      await start({ ...CONFIG, pollInterval: 10, connectedPollInterval: 10 })
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)
      cloudDown()
      push().onConnectionChange(false)

      await jest.advanceTimersByTimeAsync(3 * MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    })

    it('for hours while the WebSocket is down and polling works', async () => {
      await start()
      for (let minutes = 0; minutes < 180; minutes += 10) {
        await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)
        await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
        await expect(homekitRead(zoneOneLevel())).resolves.toBe(40)
      }
    })

    it('for hours while the WebSocket is up and the device lists fail', async () => {
      await start()
      push().onConnectionChange(true)
      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
      await jest.advanceTimersByTimeAsync(120 * MINUTE_MS)

      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      sendPush({ id: '1001', power: 'OFF', sender: 'switch', changeReason: 1 })
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
    })

    it('through a token refresh, which reconnects the WebSocket', async () => {
      await start({ ...CONFIG, connectedPollInterval: 3600 })
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)

      push().onTokenRejected()
      await jest.advanceTimersByTimeAsync(0)
      expect(socket.forceReconnect).toHaveBeenCalled()

      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      push().onConnectionChange(true)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('when one device list answer leaves a device out', async () => {
      await start()
      push().onConnectionChange(true)
      lists.set('100', [zoneOne()])
      await jest.advanceTimersByTimeAsync(2.5 * MINUTE_MS)
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)

      lists.set('100', [zoneOne(), zoneTwo()])
      await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
    })
  })

  describe('after a restart', () => {
    it('is No Response until Leviton reports the device, never the value from before', async () => {
      await start()
      cloudDown()

      await restart()

      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneOneLevel())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)

      client.login.mockImplementation(() => Promise.resolve({ id: 'test-token', userId: 'user-1', ttl: 5_184_000 }))
      lists.set('100', [{ ...zoneOne(), power: 'OFF', brightness: 70 }, zoneTwo()])
      await jest.advanceTimersByTimeAsync(20_000)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
      await expect(homekitRead(zoneOneLevel())).resolves.toBe(70)
    })

    it('is No Response while Leviton rejects the password', async () => {
      await start()
      client.login.mockImplementation(() => Promise.reject(new AuthenticationError('Unauthorized')))

      await restart()
      await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)

      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
    })

    it('is No Response while the settings are not valid', async () => {
      await start()

      await restart({ ...CONFIG, email: '' })

      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
    })

    it('is No Response for a device excluded in the settings, until discovery removes it', async () => {
      await start()
      cloudDown()

      await restart({ ...CONFIG, excludedSerials: ['SERIAL-0002'] })

      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
    })

    it('is No Response for a device that is missing from the account, and live for the others', async () => {
      await start()
      lists.set('100', [zoneOne()])

      await restart()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })
  })

  it('is No Response once a device has been out of its device list for a few minutes', async () => {
    await start()
    push().onConnectionChange(true)
    lists.set('100', [zoneOne()])

    await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)

    await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
    await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
  })

  it('is No Response after a failed write until the device is read again', async () => {
    await start()
    push().onConnectionChange(true)
    client.setDeviceState.mockImplementation(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))

    const write = homekitWrite(zoneTwoOn(), false)
    const failed = expect(write).rejects.toBe(NO_RESPONSE)
    await jest.advanceTimersByTimeAsync(100)
    await failed
    // Leviton may have applied it, so neither value is known to be right.
    await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)

    await jest.advanceTimersByTimeAsync(3000)
    await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
  })

  it('is No Response, not off, for a new device that Leviton lists without a power', async () => {
    const { power: _power, brightness: _brightness, ...unknown } = zoneOne()
    lists.set('100', [unknown, zoneTwo()])
    await start()

    await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    await expect(homekitRead(zoneOneLevel())).rejects.toBe(NO_RESPONSE)

    lists.set('100', [zoneOne(), zoneTwo()])
    await jest.advanceTimersByTimeAsync(31_000)
    await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    await expect(homekitRead(zoneOneLevel())).resolves.toBe(40)
  })

  describe('of a motion sensor', () => {
    beforeEach(() => {
      lists = new Map([['100', [zoneOne()]], ['101', [zoneThree()]]])
    })

    it('shows the motion that the device list reports', async () => {
      await start()
      await expect(homekitRead(motion())).resolves.toBe(true)
    })

    it('is never set to "no motion" because its device list failed at startup', async () => {
      await start()
      lists.set('101', new ApiResponseError(502, 'Bad Gateway'))

      await restart()

      expect(motion().history).not.toContain(false)
      await expect(homekitRead(motion())).rejects.toBe(NO_RESPONSE)
    })

    it('uses the listed motion when HomeKit changed the light just before setup', async () => {
      await start()
      const cache = homebridge.shutdown()
      let signedIn: () => void = () => undefined
      client.login.mockImplementation(() => new Promise(resolve => {
        signedIn = () => resolve({ id: 'test-token', userId: 'user-1', ttl: 5_184_000 })
      }))
      const starting = start(CONFIG, cache)
      const light = serviceOf(homebridge.accessories, 'Zone Three', 'Lightbulb').getCharacteristic(Characteristic.On)
      const write = homekitWrite(light, false)
      await jest.advanceTimersByTimeAsync(100)
      signedIn()
      await jest.advanceTimersByTimeAsync(0)
      await Promise.all([starting, write])

      expect(motion().history).not.toContain(false)
      await expect(homekitRead(motion())).resolves.toBe(true)
      await expect(homekitRead(light)).resolves.toBe(false)
    })

    it('is No Response when the record does not say whether there is motion, until an update does', async () => {
      const { occupancy: _occupancy, motion: _motion, ...unknown } = zoneThree()
      lists.set('101', [unknown])
      await start()
      push().onConnectionChange(true)

      await expect(homekitRead(motion())).rejects.toBe(NO_RESPONSE)
      sendPush({ id: '1003', motion: true })
      await expect(homekitRead(motion())).resolves.toBe(true)
    })
  })

  describe('of the connectivity sensor', () => {
    const WITH_SENSOR: LevitonConfig = { ...CONFIG, connectivitySensor: true }
    const { CONTACT_DETECTED, CONTACT_NOT_DETECTED } = Characteristic.ContactSensorState

    it('reports an outage that started before a restart', async () => {
      await start(WITH_SENSOR)
      await expect(homekitRead(sensorState())).resolves.toBe(CONTACT_DETECTED)
      cloudDown()

      await restart(WITH_SENSOR)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      await expect(homekitRead(sensorState())).resolves.toBe(CONTACT_NOT_DETECTED)
      expect(logged('warn', 'Leviton cloud connectivity lost')).toBe(true)
    })

    it('reports a rejected password after a restart', async () => {
      await start(WITH_SENSOR)
      client.login.mockImplementation(() => Promise.reject(new AuthenticationError('Unauthorized')))

      await restart(WITH_SENSOR)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      await expect(homekitRead(sensorState())).resolves.toBe(CONTACT_NOT_DETECTED)
    })

    it('reports no connection while the settings are not valid', async () => {
      await start(WITH_SENSOR)

      await restart({ ...WITH_SENSOR, email: '' })

      await expect(homekitRead(sensorState())).resolves.toBe(CONTACT_NOT_DETECTED)
    })

    it('does not report an outage for a restart, or for a first sign-in that fails', async () => {
      await start(WITH_SENSOR)
      const { login } = client
      login.mockImplementationOnce(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))

      await restart(WITH_SENSOR)
      await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)

      expect(sensorState().history).not.toContain(CONTACT_NOT_DETECTED)
      await expect(homekitRead(sensorState())).resolves.toBe(CONTACT_DETECTED)
    })

    it('still reports the outage while the devices show No Response', async () => {
      await start(WITH_SENSOR)
      push().onConnectionChange(true)
      cloudDown()
      push().onConnectionChange(false)

      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      await expect(homekitRead(sensorState())).resolves.toBe(CONTACT_NOT_DETECTED)
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    })
  })

  describe('after part of the account failed to load at startup', () => {
    beforeEach(() => {
      lists = new Map<string, LeviDevice[] | Error>([['100', [zoneOne()]], ['101', new ApiResponseError(502, 'Bad Gateway')]])
    })

    it('is live, with live updates, once the rest of the account loads', async () => {
      await start()
      push().onConnectionChange(true)
      expect(homebridge.accessories.map(accessory => accessory.displayName)).toEqual(['Zone One'])

      lists.set('101', [zoneTwo()])
      await jest.advanceTimersByTimeAsync(16_000)

      expect(homebridge.accessories.map(accessory => accessory.displayName)).toEqual(['Zone One', 'Zone Two'])
      expect(subscribed()).toEqual([1001, 1002])
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
      // One sign-in is enough: the retry uses the session it has.
      expect(client.login).toHaveBeenCalledTimes(1)

      // A change made while the plugin moved to a new WebSocket is not pushed.
      expect(socket.close).toHaveBeenCalledTimes(1)
      lists.set('100', [{ ...zoneOne(), power: 'OFF' }])
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(0)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
    })

    it('tries again less and less often, logs the failure once, and leaves the WebSocket alone', async () => {
      await start()
      push().onConnectionChange(true)
      const listReads = (): number => client.getResidences.mock.calls.length

      await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

      expect(listReads()).toBeGreaterThan(5)
      expect(listReads()).toBeLessThan(20)
      expect(homebridge.lines.filter(line => line.level === 'warn' && line.message.includes('Failed to load devices'))).toHaveLength(1)
      expect(createWebSocket).toHaveBeenCalledTimes(1)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('keeps the live updates of a residence that fails in a later try', async () => {
      lists.set('102', new ApiResponseError(502, 'Bad Gateway'))
      await start()
      push().onConnectionChange(true)

      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
      lists.set('101', [zoneTwo()])
      await jest.advanceTimersByTimeAsync(16_000)

      expect(subscribed()).toEqual([1001, 1002])
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('is No Response for a device that a later try finds missing, although a poll had read it', async () => {
      lists.set('101', [zoneTwo()])
      await start()
      lists.set('101', new ApiResponseError(502, 'Bad Gateway'))
      await restart()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(16_000) // the first retry fails too
      lists.set('101', [zoneTwo()])
      await jest.advanceTimersByTimeAsync(15_000) // the first poll
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)

      lists.set('101', [zoneThree()])
      await jest.advanceTimersByTimeAsync(20_000) // the second retry

      expect(homebridge.accessories.map(accessory => accessory.displayName)).toEqual(['Zone One', 'Zone Two', 'Zone Three'])
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('does not try again for a residence Leviton refuses', async () => {
      lists.set('101', new AuthenticationError('Unauthorized'))
      await start()

      await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

      expect(client.getResidences).toHaveBeenCalledTimes(1)
    })

    it('finds the devices when the first answer listed none', async () => {
      lists = new Map([['100', []]])
      await start()
      expect(logged('error', 'No devices found')).toBe(true)

      lists.set('100', [zoneOne(), zoneTwo()])
      await jest.advanceTimersByTimeAsync(16_000)

      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
    })

    it('stops trying when Homebridge shuts down', async () => {
      await start()
      homebridge.shutdown()
      const reads = client.getResidences.mock.calls.length

      await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

      expect(client.getResidences.mock.calls.length).toBe(reads)
    })
  })
})
