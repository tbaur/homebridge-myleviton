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
import { ApiResponseError, AuthenticationError, TimeoutError } from '../../src/errors'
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
type WriteOptions = { onAttempt: () => void; canRetry: () => boolean }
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
    failWrites()
  }

  /** Leviton gets every write and answers it with an error. */
  function failWrites(): void {
    client.setDeviceState.mockImplementation((_id, _token, _state, options: WriteOptions) => {
      options.onAttempt()
      return Promise.reject(new ApiResponseError(502, 'Bad Gateway'))
    })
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
      await jest.advanceTimersByTimeAsync(31_000) // the first poll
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

    it('through a reconnect whose first poll fails, also with a long poll interval while connected', async () => {
      await start({ ...CONFIG, connectedPollInterval: 3600 })
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)
      push().onConnectionChange(false)
      await jest.advanceTimersByTimeAsync(5000)
      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5000)
      lists.set('100', [zoneOne(), zoneTwo()])

      for (let seconds = 0; seconds < 600; seconds += 10) {
        await jest.advanceTimersByTimeAsync(10_000)
        await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
        await expect(homekitRead(zoneOneLevel())).resolves.toBe(40)
      }
    })

    it('through one failed poll with a long poll interval, while the next one waits for its answer', async () => {
      await start({ ...CONFIG, pollInterval: 150 })
      await jest.advanceTimersByTimeAsync(151_000) // the first poll works
      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
      await jest.advanceTimersByTimeAsync(150_000) // the second fails
      let answer: () => void = () => undefined
      client.getDevices.mockImplementation(() => new Promise(resolve => {
        answer = () => resolve([zoneOne(), zoneTwo()])
      }))
      await jest.advanceTimersByTimeAsync(155_000) // the third is slow

      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      answer()
      await jest.advanceTimersByTimeAsync(0)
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

    it('when one device list answer is empty, also with a long poll interval while connected', async () => {
      await start({ ...CONFIG, connectedPollInterval: 3600 })
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(31_000) // the first poll
      lists.set('100', [])
      await jest.advanceTimersByTimeAsync(60 * MINUTE_MS) // the second
      lists.set('100', [zoneOne(), zoneTwo()])

      for (let seconds = 0; seconds < 600; seconds += 10) {
        await jest.advanceTimersByTimeAsync(10_000)
        await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
        await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
      }
    })
  })

  describe('while the WebSocket is up', () => {
    it('is No Response when no read works for minutes after a short drop, which can hide a change', async () => {
      await start()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)
      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
      push().onConnectionChange(false)
      await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)

      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneOneLevel())).rejects.toBe(NO_RESPONSE)

      // A push says what one device does now, and nothing about the others.
      sendPush({ id: '1002', power: 'OFF', sender: 'switch', changeReason: 1 })
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(false)
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)

      lists.set('100', [{ ...zoneOne(), power: 'OFF' }, { ...zoneTwo(), power: 'OFF' }])
      await jest.advanceTimersByTimeAsync(31_000)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
    })

    it('is No Response when no read has worked since the WebSocket became ready at startup', async () => {
      await start()
      await jest.advanceTimersByTimeAsync(1000)
      push().onConnectionChange(true)
      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))

      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    })

    it('does not count a list that was asked for before the WebSocket was ready', async () => {
      await start()
      let answer: () => void = () => undefined
      client.getDevices.mockImplementationOnce(() => new Promise(resolve => {
        answer = () => resolve([zoneOne(), zoneTwo()])
      }))
      await jest.advanceTimersByTimeAsync(30_500) // the first poll asks at 30 seconds
      push().onConnectionChange(true)
      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
      await jest.advanceTimersByTimeAsync(1000)
      answer()

      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    })

    it('is read again at once after a token refresh replaced the WebSocket', async () => {
      await start({ ...CONFIG, connectedPollInterval: 3600 })
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)
      push().onTokenRejected()
      await jest.advanceTimersByTimeAsync(0)
      expect(socket.forceReconnect).toHaveBeenCalledTimes(1)

      // Turned off at the switch before the new WebSocket was ready, so never pushed.
      lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(0)

      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
    })

    describe('after a reconnect', () => {
      it('shows within about a minute a change that the first read was too early for', async () => {
        await start({ ...CONFIG, connectedPollInterval: 3600 })
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)

        // Turned off at the switch during a drop. Leviton's list shows that 30 seconds later.
        push().onConnectionChange(false)
        setTimeout(() => lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()]), 30_000)
        await jest.advanceTimersByTimeAsync(3000)
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(61_000)

        await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
      })

      it('shows that change also when the second read fails', async () => {
        await start({ ...CONFIG, connectedPollInterval: 3600 })
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)
        push().onConnectionChange(false)
        await jest.advanceTimersByTimeAsync(1000)
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(59_000)

        lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
        await jest.advanceTimersByTimeAsync(2000)
        lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
        await jest.advanceTimersByTimeAsync(31_000)

        await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
      })

      it('is No Response when only the first read worked, which can be too early to show a change', async () => {
        await start()
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)
        push().onConnectionChange(false)
        await jest.advanceTimersByTimeAsync(1000)
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(1000)
        lists.set('100', new ApiResponseError(502, 'Bad Gateway'))

        await jest.advanceTimersByTimeAsync(3 * MINUTE_MS)
        await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
        await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
        await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
      })

      it('is read only once more, a minute after the last of several reconnects', async () => {
        await start({ ...CONFIG, connectedPollInterval: 3600 })
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)
        for (let reconnects = 0; reconnects < 5; reconnects++) {
          push().onConnectionChange(false)
          await jest.advanceTimersByTimeAsync(1000)
          push().onConnectionChange(true)
          await jest.advanceTimersByTimeAsync(1000)
        }
        const reads = client.getDevices.mock.calls.length

        await jest.advanceTimersByTimeAsync(58_000)
        expect(client.getDevices).toHaveBeenCalledTimes(reads)
        await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)
        expect(client.getDevices).toHaveBeenCalledTimes(reads + 1)
      })

      it('is read only once more also when that timer runs a moment before the clock says so', async () => {
        await start({ ...CONFIG, connectedPollInterval: 3600 })
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(20 * MINUTE_MS)
        push().onConnectionChange(false)
        await jest.advanceTimersByTimeAsync(1000)
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(1000)
        const reads = client.getDevices.mock.calls.length

        jest.setSystemTime(Date.now() - 2)
        await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)

        expect(client.getDevices).toHaveBeenCalledTimes(reads + 1)
      })

      it('leaves nothing running after a shutdown', async () => {
        await start()
        push().onConnectionChange(true)
        push().onConnectionChange(false)
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync(1000)

        homebridge.shutdown()

        expect(jest.getTimerCount()).toBe(0)
      })
    })

    it('shows a change that a drop hid, also while motion keeps being reported', async () => {
      const dimmer = zoneThree()
      lists.set('100', [dimmer])
      await start()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)
      sendPush({ id: '1003', power: 'ON', sender: 'switch', changeReason: 1 })
      await jest.advanceTimersByTimeAsync(10_000)
      push().onConnectionChange(false)
      dimmer.power = 'OFF'
      await jest.advanceTimersByTimeAsync(5000)
      push().onConnectionChange(true)

      for (let seconds = 0; seconds < 120; seconds += 20) {
        await jest.advanceTimersByTimeAsync(20_000)
        sendPush({ id: '1003', occupancy: seconds % 40 === 0, sender: 'switch' })
      }

      const light = serviceOf(homebridge.accessories, 'Zone Three', 'Lightbulb').getCharacteristic(Characteristic.On)
      await expect(homekitRead(light)).resolves.toBe(false)
    })

    it('polls a residence that Leviton refuses only a little more often than the others', async () => {
      lists = new Map([['100', [zoneOne()]], ['101', [zoneTwo()]]])
      await start()
      lists.set('101', new AuthenticationError('Forbidden'))
      await restart()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)
      const refused = (): number => client.getDevices.mock.calls.filter(([residenceId]) => residenceId === '101').length
      const before = refused()

      await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

      expect(refused() - before).toBe(40) // every 90 seconds; every 120 for a residence that is covered

      // Its accessory works again without a restart once Leviton stops refusing it.
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
      lists.set('101', [zoneTwo()])
      await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
    })

    it('polls a residence that Leviton no longer knows only a little more often than the others', async () => {
      lists = new Map([['100', [zoneOne()]], ['101', [zoneTwo()]]])
      await start()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)
      lists.set('101', new ApiResponseError(404, 'Not Found'))
      push().onConnectionChange(false)
      await jest.advanceTimersByTimeAsync(1000)
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)
      const before = client.getDevices.mock.calls.length

      await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

      expect(client.getDevices.mock.calls.length - before).toBe(80) // both lists, every 90 seconds
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
      lists.set('101', [zoneTwo()])
      await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
    })

    describe('for a device that it is not subscribed to', () => {
      /** Restarts with Zone Two in a residence that is now only shared, so no list has it. */
      async function shareZoneTwo(config: LevitonConfig = CONFIG): Promise<void> {
        await start(config)
        lists.set('100', [zoneOne()])
        client.getResidentialPermissions.mockImplementation(() => Promise.resolve([{ residentialAccountId: '10' }, { residenceId: '200' }]))
        client.getDeviceStatus.mockImplementation(() => Promise.resolve(zoneTwo()))
        await restart(config)
        expect(subscribed()).toEqual([1001])
        push().onConnectionChange(true)
        await jest.advanceTimersByTimeAsync((config.pollInterval ?? 30) * 1000 + 1000) // the first poll
        await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
      }

      it('is No Response once its own reads fail for minutes', async () => {
        await shareZoneTwo()
        client.getDeviceStatus.mockImplementation(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))

        await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

        await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
        await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
      })

      it.each([
        ['the default', {}],
        ['the shortest', { pollInterval: 10, connectedPollInterval: 10 }],
        ['a long', { connectedPollInterval: 3600 }],
        ['the longest', { pollInterval: 3600 }],
      ])('stays live while every second read of it fails, with %s poll interval', async (_name, intervals) => {
        await shareZoneTwo({ ...CONFIG, ...intervals })
        await jest.advanceTimersByTimeAsync(120 * MINUTE_MS)
        let reads = 0
        client.getDeviceStatus.mockImplementation(() => ++reads % 2 === 1
          ? Promise.reject(new ApiResponseError(502, 'Bad Gateway'))
          : Promise.resolve(zoneTwo()))

        for (let seconds = 0; seconds < 6 * 3600; seconds += 10) {
          await jest.advanceTimersByTimeAsync(10_000)
          await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
        }
        expect(reads).toBeGreaterThan(2)
      })

      it('stays live when one read of it fails after a reconnect', async () => {
        await shareZoneTwo({ ...CONFIG, pollInterval: 10 })
        const nextRead = async (): Promise<void> => {
          const reads = client.getDeviceStatus.mock.calls.length
          while (client.getDeviceStatus.mock.calls.length === reads) {
            await jest.advanceTimersByTimeAsync(1000)
          }
        }
        await nextRead()
        // It is read every 100 seconds, so the next read comes 45 seconds after the reconnect.
        await jest.advanceTimersByTimeAsync(54_000)
        push().onConnectionChange(false)
        await jest.advanceTimersByTimeAsync(1000)
        push().onConnectionChange(true)
        await nextRead()
        client.getDeviceStatus.mockImplementationOnce(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))

        for (let seconds = 0; seconds < 300; seconds++) {
          await jest.advanceTimersByTimeAsync(1000)
          await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
        }
      })

      it('stays live while Leviton refuses the list of another residence', async () => {
        lists.set('300', [zoneThree()])
        await start()
        lists.set('300', new AuthenticationError('Forbidden'))
        await shareZoneTwo()

        await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

        await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
      })

      it('is read on its own only as often as that needs, whether the WebSocket is up or down', async () => {
        await shareZoneTwo()
        for (const connected of [true, false]) {
          push().onConnectionChange(connected)
          await jest.advanceTimersByTimeAsync(10 * MINUTE_MS)
          const before = client.getDeviceStatus.mock.calls.length

          await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

          expect(client.getDeviceStatus.mock.calls.length - before).toBe(40) // every 90 seconds
        }
      })

      it('is asked for less and less often while Leviton refuses it, and is live again when it does not', async () => {
        await shareZoneTwo()
        const reads = (): number => client.getDeviceStatus.mock.calls.length
        client.getDeviceStatus.mockImplementation(() => Promise.reject(new AuthenticationError('Forbidden')))
        const before = reads()
        await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)
        expect(reads() - before).toBeLessThanOrEqual(8)
        await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
        const afterAnHour = reads()
        await jest.advanceTimersByTimeAsync(120 * MINUTE_MS)
        expect(reads() - afterAnHour).toBeLessThanOrEqual(4)

        client.getDeviceStatus.mockImplementation(() => Promise.resolve(zoneTwo()))
        await jest.advanceTimersByTimeAsync(30 * MINUTE_MS)
        await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)

        // Neither one refusal nor an outage makes the wait longer.
        client.getDeviceStatus.mockImplementation(() => Promise.reject(new AuthenticationError('Forbidden')))
        await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
        client.getDeviceStatus.mockImplementation(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))
        await jest.advanceTimersByTimeAsync(30 * MINUTE_MS)
        client.getDeviceStatus.mockImplementation(() => Promise.resolve(zoneTwo()))
        await jest.advanceTimersByTimeAsync(2 * MINUTE_MS)
        await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)

        // One refusal after that does not show.
        client.getDeviceStatus
          .mockImplementationOnce(() => Promise.reject(new AuthenticationError('Forbidden')))
          .mockImplementationOnce(() => Promise.reject(new AuthenticationError('Forbidden')))
        for (let seconds = 0; seconds < 600; seconds += 10) {
          await jest.advanceTimersByTimeAsync(10_000)
          await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
        }
      })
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
    failWrites()

    const write = homekitWrite(zoneTwoOn(), false)
    const failed = expect(write).rejects.toBe(NO_RESPONSE)
    await jest.advanceTimersByTimeAsync(100)
    await failed
    // Leviton may have applied it, so neither value is known to be right.
    await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)

    await jest.advanceTimersByTimeAsync(3000)
    await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
  })

  it('is what the switch reported after a failed write, not what a late list shows of that write', async () => {
    lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
    await start({ ...CONFIG, connectedPollInterval: 3600 })
    push().onConnectionChange(true)
    await jest.advanceTimersByTimeAsync(31_000) // the first poll
    failWrites()
    lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
    client.getDeviceStatus.mockImplementation(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))
    const failed = expect(homekitWrite(zoneOneOn(), false)).rejects.toBe(NO_RESPONSE)
    await jest.advanceTimersByTimeAsync(5000) // the write, and the re-read after it
    await failed

    // Turned on at the switch. The list still shows the light off.
    sendPush({ id: '1001', power: 'ON', sender: 'switch', changeReason: 1 })
    lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
    await jest.advanceTimersByTimeAsync(31_000)

    await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
  })

  it('is No Response, not off, after a failed level write, which may have turned the light on', async () => {
    lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
    await start()
    push().onConnectionChange(true)
    failWrites()
    client.getDeviceStatus.mockImplementation(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))

    const failed = expect(homekitWrite(zoneOneLevel(), 70)).rejects.toBe(NO_RESPONSE)
    await jest.advanceTimersByTimeAsync(4000) // the write, and the re-read after it
    await failed

    await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    await expect(homekitRead(zoneOneLevel())).rejects.toBe(NO_RESPONSE)
  })

  it('is still known after a write that was refused before anything was sent', async () => {
    await start()
    push().onConnectionChange(true)
    await jest.advanceTimersByTimeAsync(31_000) // the first poll
    // The client's own rate limit: it never calls onAttempt.
    client.setDeviceState.mockImplementation(() => Promise.reject(new ApiResponseError(429, 'Rate limit exceeded')))

    const failed = expect(homekitWrite(zoneOneOn(), false)).rejects.toBe(NO_RESPONSE)
    await jest.advanceTimersByTimeAsync(100)
    await failed

    await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
  })

  it('is No Response after a write that was sent is replaced by one that was not', async () => {
    lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
    await start()
    push().onConnectionChange(true)
    await jest.advanceTimersByTimeAsync(31_000) // the first poll
    client.setDeviceState
      .mockImplementationOnce((_id, _token, _state, options: WriteOptions) => {
        options.onAttempt()
        return new Promise(() => undefined)
      })
      .mockImplementation(() => Promise.reject(new ApiResponseError(429, 'Rate limit exceeded')))

    const turnedOn = expect(homekitWrite(zoneOneOn(), true)).rejects.toBe(NO_RESPONSE)
    await jest.advanceTimersByTimeAsync(1000)
    const dimmed = expect(homekitWrite(zoneOneLevel(), 70)).rejects.toBe(NO_RESPONSE)
    await jest.advanceTimersByTimeAsync(1000)
    await Promise.all([turnedOn, dimmed])

    // Leviton may have turned it on.
    await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
  })

  describe('after a change at the switch while a HomeKit write waits for its answer', () => {
    let answerWrite: () => void

    beforeEach(async () => {
      lists.set('100', [{ ...zoneOne(), power: 'OFF' }, zoneTwo()])
      await start()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)
      client.setDeviceState.mockImplementation(() => new Promise(resolve => {
        answerWrite = () => resolve({})
      }))
    })

    it('is what the switch reported, not what the write asked for', async () => {
      const writes = Promise.all([homekitWrite(zoneOneOn(), true), homekitWrite(zoneOneLevel(), 70)])
      await jest.advanceTimersByTimeAsync(1500)
      sendPush({ id: '1001', power: 'OFF', sender: 'switch', changeReason: 1 })
      lists.set('100', [{ ...zoneOne(), power: 'OFF', brightness: 70 }, zoneTwo()])
      answerWrite()
      await writes

      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
      // The paddle did not change the level, so the write's level stands.
      await expect(homekitRead(zoneOneLevel())).resolves.toBe(70)

      // Reads that agree with the switch count, and nothing turns it back on.
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
      expect(zoneOneOn().history.at(-1)).toBe(false)
    })

    it('is what the switch reported, and the write is not sent again, when no answer comes', async () => {
      let options: WriteOptions | undefined
      let timeOut: () => void = () => undefined
      client.setDeviceState.mockImplementation((_id, _token, _state, given: WriteOptions) => {
        options = given
        given.onAttempt()
        return new Promise((_resolve, reject) => {
          timeOut = () => reject(new TimeoutError(2500))
        })
      })
      const failed = expect(homekitWrite(zoneOneOn(), true)).rejects.toBe(NO_RESPONSE)
      await jest.advanceTimersByTimeAsync(1000)
      // Turned on at the switch: a second request changes nothing.
      sendPush({ id: '1001', power: 'ON', sender: 'switch', changeReason: 1 })
      expect(options?.canRetry()).toBe(true)
      sendPush({ id: '1001', power: 'OFF', sender: 'switch', changeReason: 1 })
      expect(options?.canRetry()).toBe(false)
      timeOut()
      await failed
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)

      // The read after the failed write can still show what the write did.
      client.getDeviceStatus.mockImplementation(() => Promise.resolve(zoneOne()))
      await jest.advanceTimersByTimeAsync(4000)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
    })

    /**
     * Leviton's answers to the requests of one write, a second after each. Like
     * the client, it sends the write again after a failure when that is allowed.
     */
    function answerWrites(...answers: Array<Error | null>): () => number {
      let sent = 0
      client.setDeviceState.mockImplementation(async (_id, _token, _state, options: WriteOptions) => {
        for (;;) {
          options.onAttempt()
          sent++
          await new Promise(resolve => setTimeout(resolve, 1000))
          const answer = answers.shift() ?? null
          if (answer === null) {
            return {}
          }
          if (answer instanceof AuthenticationError || !options.canRetry()) {
            throw answer
          }
        }
      })
      return () => sent
    }

    const badGateway = (): Error => new ApiResponseError(502, 'Bad Gateway')
    const press = (power: string, lastUpdated: number): void =>
      sendPush({ id: '1001', power, sender: 'switch', changeReason: 1, lastUpdated })

    it('is what the switch reported when the write needs a new token to be sent again', async () => {
      const requests = answerWrites(new AuthenticationError('Unauthorized'), null)
      const failed = expect(homekitWrite(zoneOneOn(), true)).rejects.toBe(NO_RESPONSE)
      await jest.advanceTimersByTimeAsync(500)
      sendPush({ id: '1001', power: 'OFF', sender: 'switch', changeReason: 1 })
      await jest.advanceTimersByTimeAsync(3000)
      await failed

      expect(requests()).toBe(1)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
    })

    it('is what the write asked for, sent again, when the change was older and only reported late', async () => {
      press('ON', Date.now() - 40)
      await jest.advanceTimersByTimeAsync(10_000)
      const requests = answerWrites(badGateway(), null)
      const pressedAt = Date.now()
      await jest.advanceTimersByTimeAsync(500)
      const write = homekitWrite(zoneOneOn(), true)
      await jest.advanceTimersByTimeAsync(300)
      press('OFF', pressedAt)
      await jest.advanceTimersByTimeAsync(3000)
      await write

      expect(requests()).toBe(2)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('is what the switch reported also when the clock here is ahead of Leviton\'s', async () => {
      press('OFF', Date.now() - 5040)
      await jest.advanceTimersByTimeAsync(10_000)
      const requests = answerWrites(badGateway(), null)
      const failed = expect(homekitWrite(zoneOneOn(), true)).rejects.toBe(NO_RESPONSE)
      await jest.advanceTimersByTimeAsync(500)
      press('OFF', Date.now() - 5060)
      await jest.advanceTimersByTimeAsync(3000)
      await failed

      expect(requests()).toBe(1)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(false)
    })

    it('is No Response, and the write is not sent again, when a request went out between the change and its report', async () => {
      press('OFF', Date.now() - 40)
      await jest.advanceTimersByTimeAsync(10_000)
      client.getDeviceStatus.mockImplementation(() => Promise.reject(badGateway()))
      const requests = answerWrites(badGateway(), badGateway(), null)
      const failed = expect(homekitWrite(zoneOneOn(), true)).rejects.toBe(NO_RESPONSE)
      await jest.advanceTimersByTimeAsync(950)
      const pressedAt = Date.now()
      await jest.advanceTimersByTimeAsync(300)
      press('OFF', pressedAt)
      await jest.advanceTimersByTimeAsync(3000)
      await failed

      expect(requests()).toBe(2)
      // The second request came after the press, and may have worked.
      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    })

    it('is what both asked for, sent again, when the echo of an older HomeKit change comes after the change', async () => {
      const requests = answerWrites(badGateway(), null)
      const write = homekitWrite(zoneOneOn(), true)
      await jest.advanceTimersByTimeAsync(300)
      sendPush({ id: '1001', power: 'ON', sender: 'switch', changeReason: 1 })
      sendPush({ id: '1001', power: 'OFF', sender: 'cloud', hasClientId: true })
      sendPush({ id: '1001', power: 'OFF', sender: 'switch', changeReason: 3 })
      await jest.advanceTimersByTimeAsync(3000)
      await write

      expect(requests()).toBe(2)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('is what the write asked for when the switch changed before the write was sent', async () => {
      const write = homekitWrite(zoneOneOn(), true)
      sendPush({ id: '1001', power: 'OFF', sender: 'switch', changeReason: 1 })
      await jest.advanceTimersByTimeAsync(100)
      answerWrite()
      await write

      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })
  })

  describe('of an accessory whose cache entry is damaged', () => {
    const DAMAGED = [
      ['no saved details', 'null'],
      ['text for its details', '"text"'],
      ['a list for its details', '[]'],
      ['details without a device', '{}'],
      ['text for its device', '{"device":"text"}'],
      ['a device without an id or serial', '{"device":{"name":"Zone Two"}}'],
      ['a device with values of the wrong type', '{"device":{"id":{},"serial":[],"model":{},"name":7}}'],
    ] as const

    /** The cache of a working setup, with Zone Two's saved details replaced. */
    async function damagedCache(context: string, config: LevitonConfig = CONFIG): Promise<CachedAccessory[]> {
      await start(config)
      return homebridge.shutdown().map(entry => (entry.displayName === 'Zone Two' ? { ...entry, context } : entry))
    }

    it.each(DAMAGED)('is No Response, and a write is refused, until the device is found: %s', async (_name, context) => {
      const cache = await damagedCache(context)
      cloudDown()
      client.setDeviceState.mockClear()

      await start(CONFIG, cache)

      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
      const refused = expect(homekitWrite(zoneTwoOn(), false)).rejects.toBe(NO_RESPONSE)
      await jest.advanceTimersByTimeAsync(1000)
      await refused
      expect(client.setDeviceState).not.toHaveBeenCalled()
    })

    it.each(DAMAGED)('is live again in the same accessory once Leviton lists the device: %s', async (_name, context) => {
      const cache = await damagedCache(context)
      const uuids = cache.map(entry => entry.UUID)

      await start(CONFIG, cache)

      expect(homebridge.accessories.map(accessory => accessory.UUID)).toEqual(uuids)
      expect(homebridge.accessories[1]?.context).toEqual({ device: { id: 1002, name: 'Zone Two', serial: 'SERIAL-0002', model: 'DW15S' } })
      await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
      const write = homekitWrite(zoneTwoOn(), false)
      await jest.advanceTimersByTimeAsync(100)
      await write
      expect(client.setDeviceState).toHaveBeenCalledWith(1002, 'test-token', { power: 'OFF' }, expect.anything())
    })

    it('is No Response, and the accessory is kept, when Leviton does not list its device', async () => {
      const cache = await damagedCache('null')
      lists.set('100', [zoneOne()])
      await start(CONFIG, cache)
      jest.setSystemTime(Date.now() + 48 * 60 * MINUTE_MS)
      await restart()

      expect(homebridge.accessories.map(accessory => accessory.displayName)).toEqual(['Zone One', 'Zone Two'])
      expect(logged('warn', 'no longer says which device Zone Two is')).toBe(true)
      await expect(homekitRead(zoneTwoOn())).rejects.toBe(NO_RESPONSE)
      await expect(homekitRead(zoneOneOn())).resolves.toBe(true)
    })

    it('does not stop the connectivity sensor from reporting an outage', async () => {
      await start({ ...CONFIG, connectivitySensor: true })
      const cache = homebridge.shutdown().map(entry => (entry.displayName === 'Leviton Cloud' ? { ...entry, context: 'null' } : entry))

      await start({ ...CONFIG, connectivitySensor: true, email: '' }, cache)

      await expect(homekitRead(sensorState())).resolves.toBe(Characteristic.ContactSensorState.CONTACT_NOT_DETECTED)
      expect(logged('warn', 'no longer says which device')).toBe(false)
    })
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

    it('does not count what a later try lists just after a reconnect as read', async () => {
      await start()
      push().onConnectionChange(true)
      await jest.advanceTimersByTimeAsync(100_000)
      push().onConnectionChange(false)
      await jest.advanceTimersByTimeAsync(1000)
      push().onConnectionChange(true)
      const tries = client.getResidences.mock.calls.length
      await jest.advanceTimersByTimeAsync(10_000)
      expect(client.getResidences).toHaveBeenCalledTimes(tries + 1)

      // That list can still miss a change made just before the reconnect.
      lists.set('100', new ApiResponseError(502, 'Bad Gateway'))
      await jest.advanceTimersByTimeAsync(5 * MINUTE_MS)

      await expect(homekitRead(zoneOneOn())).rejects.toBe(NO_RESPONSE)
    })

    it('does not try again for a residence Leviton refuses', async () => {
      lists.set('101', new AuthenticationError('Unauthorized'))
      await start()

      await jest.advanceTimersByTimeAsync(60 * MINUTE_MS)

      expect(client.getResidences).toHaveBeenCalledTimes(1)
      // One more sign-in shows that the token was not the problem.
      expect(client.login).toHaveBeenCalledTimes(2)
    })

    describe('because Leviton ended the session meanwhile', () => {
      beforeEach(() => {
        lists.set('101', [zoneTwo()])
        // The first token stops working just before the second device list.
        client.getDevices.mockImplementation((residenceId: string, token: string) =>
          residenceId === '101' && token === 'test-token'
            ? Promise.reject(new AuthenticationError('Unauthorized'))
            : Promise.resolve(lists.get(residenceId)))
        client.login
          .mockImplementationOnce(() => Promise.resolve({ id: 'test-token', userId: 'user-1', ttl: 5_184_000 }))
          .mockImplementation(() => Promise.resolve({ id: 'test-token-2', userId: 'user-1', ttl: 5_184_000 }))
      })

      it('signs in again and loads all of it', async () => {
        await start()

        await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
        expect(subscribed()).toEqual([1001, 1002])
        expect(client.login).toHaveBeenCalledTimes(2)
        // The WebSocket gets the token that works.
        expect((createWebSocket as jest.Mock).mock.calls.at(-1)?.[0]).toMatchObject({ id: 'test-token-2' })
      })

      it('tries again later when the new sign-in fails', async () => {
        client.login.mockReset()
        client.login
          .mockImplementationOnce(() => Promise.resolve({ id: 'test-token', userId: 'user-1', ttl: 5_184_000 }))
          .mockImplementationOnce(() => Promise.reject(new ApiResponseError(502, 'Bad Gateway')))
          .mockImplementation(() => Promise.resolve({ id: 'test-token-2', userId: 'user-1', ttl: 5_184_000 }))
        await start()
        expect(homebridge.accessories.map(accessory => accessory.displayName)).toEqual(['Zone One'])

        await jest.advanceTimersByTimeAsync(MINUTE_MS)

        await expect(homekitRead(zoneTwoOn())).resolves.toBe(true)
        expect(subscribed()).toEqual([1001, 1002])
      })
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
