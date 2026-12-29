/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview A small stand-in for Homebridge and HAP-NodeJS for scenario tests.
 *
 * The real `homebridge` and `@homebridge/hap-nodejs` packages are ESM only and
 * cannot load under Jest's CommonJS runtime on Node 22, so this double covers
 * the surface the platform uses. It keeps the HAP behaviors the tests rely on:
 * - a write to a characteristic with no `set` listener is stored and reported
 *   as a success (see `Characteristic.handleSetRequest` in hap-nodejs)
 * - a read of a characteristic with no `get` listener answers the stored value,
 *   however old it is (see `Characteristic.handleGetRequest`)
 */

import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import type { HomebridgeAPI } from '../../src/types/hap'

type Props = { minValue?: number; maxValue?: number; minStep?: number }

export class FakeCharacteristic extends EventEmitter {
  value: unknown
  props: Props
  /** The HAPStatus of the last failed write or read; 0 once a value is set. */
  statusCode = 0
  /** Every value the plugin pushed with updateValue, oldest first: what HomeKit was shown. */
  readonly history: unknown[] = []

  constructor(readonly kind: string, initial: unknown, props: Props = {}) {
    super()
    this.value = initial
    this.props = { ...props }
  }

  updateValue(value: unknown): this {
    this.statusCode = 0
    this.value = value
    this.history.push(value)
    return this
  }

  setProps(props: Props): this {
    this.props = { ...this.props, ...props }
    return this
  }
}

type CharacteristicType = (new () => FakeCharacteristic) & { UUID: string; kind: string }

function characteristicType(kind: string, initial: unknown, props?: Props): CharacteristicType {
  const type = class extends FakeCharacteristic {
    static readonly UUID = `char-${kind}`
    static readonly kind = kind
    constructor() {
      super(kind, initial, props)
    }
  }
  return type
}

const Characteristic = {
  On: characteristicType('On', false),
  Brightness: characteristicType('Brightness', 0, { minValue: 0, maxValue: 100, minStep: 1 }),
  RotationSpeed: characteristicType('RotationSpeed', 0, { minValue: 0, maxValue: 100, minStep: 1 }),
  MotionDetected: characteristicType('MotionDetected', false),
  Name: characteristicType('Name', ''),
  Manufacturer: characteristicType('Manufacturer', ''),
  Model: characteristicType('Model', ''),
  SerialNumber: characteristicType('SerialNumber', ''),
  FirmwareRevision: characteristicType('FirmwareRevision', ''),
  StatusActive: characteristicType('StatusActive', true),
  ContactSensorState: Object.assign(characteristicType('ContactSensorState', 0), { CONTACT_DETECTED: 0, CONTACT_NOT_DETECTED: 1 }),
  StatusFault: Object.assign(characteristicType('StatusFault', 0), { NO_FAULT: 0, GENERAL_FAULT: 1 }),
  OutletInUse: characteristicType('OutletInUse', false),
}

export class FakeService {
  readonly characteristics = new Map<CharacteristicType, FakeCharacteristic>()

  constructor(readonly type: ServiceType, public displayName: string) {
    for (const required of type.required) {
      this.characteristics.set(required, new required())
    }
  }

  getCharacteristic(type: CharacteristicType): FakeCharacteristic {
    let characteristic = this.characteristics.get(type)
    if (!characteristic) {
      characteristic = new type()
      this.characteristics.set(type, characteristic)
    }
    return characteristic
  }

  testCharacteristic(type: CharacteristicType): boolean {
    return this.characteristics.has(type)
  }

  setCharacteristic(type: CharacteristicType, value: unknown): this {
    this.getCharacteristic(type).updateValue(value)
    return this
  }
}

type ServiceType = (new (displayName?: string) => FakeService) & { UUID: string; kind: string; required: CharacteristicType[] }

function serviceType(kind: string, required: CharacteristicType[]): ServiceType {
  const type = class extends FakeService {
    static readonly UUID = `service-${kind}`
    static readonly kind = kind
    static readonly required = required
    constructor(displayName = '') {
      super(type, displayName)
    }
  }
  return type
}

const Service = {
  AccessoryInformation: serviceType('AccessoryInformation', [
    Characteristic.Name,
    Characteristic.Manufacturer,
    Characteristic.Model,
    Characteristic.SerialNumber,
    Characteristic.FirmwareRevision,
  ]),
  Lightbulb: serviceType('Lightbulb', [Characteristic.On]),
  Fan: serviceType('Fan', [Characteristic.On]),
  Switch: serviceType('Switch', [Characteristic.On]),
  Outlet: serviceType('Outlet', [Characteristic.On, Characteristic.OutletInUse]),
  MotionSensor: serviceType('MotionSensor', [Characteristic.MotionDetected]),
  ContactSensor: serviceType('ContactSensor', [Characteristic.ContactSensorState]),
}

export class FakePlatformAccessory {
  readonly services: FakeService[] = []
  context: Record<string, unknown> = {}

  constructor(public displayName: string, readonly UUID: string) {
    this.services.push(new Service.AccessoryInformation(displayName))
  }

  getService(type: ServiceType): FakeService | undefined {
    return this.services.find(service => service.type === type)
  }

  addService(type: ServiceType, displayName = ''): FakeService {
    const service = new type(displayName)
    this.services.push(service)
    return service
  }

  updateDisplayName(name: string): void {
    this.displayName = name
  }
}

export const fakeHap = {
  Service,
  Characteristic,
  uuid: {
    generate: (seed: string): string => createHash('sha1').update(seed).digest('hex'),
  },
}

/** HAPStatus values HomeKit receives (from hap-nodejs). */
export const HAP_STATUS = {
  SERVICE_COMMUNICATION_FAILURE: -70402,
  INVALID_VALUE_IN_REQUEST: -70410,
} as const

/** The HAPStatus a get or set handler's error turns into, as hap-nodejs maps it. */
function hapStatusOf(error: unknown): number {
  if (typeof error === 'number') {
    return error
  }
  if (typeof error === 'object' && error !== null && typeof (error as { hapStatus?: unknown }).hapStatus === 'number') {
    return (error as { hapStatus: number }).hapStatus
  }
  return HAP_STATUS.SERVICE_COMMUNICATION_FAILURE
}

/**
 * Writes `value` the way HomeKit does through HAP-NodeJS
 * (`Characteristic.handleSetRequest`):
 * - the value is checked first: 0/1 become booleans for on/off characteristics,
 *   and a number outside minValue/maxValue is refused with INVALID_VALUE_IN_REQUEST
 * - with no `set` listener, the value is stored and HomeKit is told the write
 *   worked, even though nothing was sent anywhere
 * - otherwise `set` is called, and a failure reaches HomeKit as a numeric
 *   HAPStatus, never as the plugin's Error
 */
export function homekitWrite(characteristic: FakeCharacteristic, value: unknown): Promise<void> {
  let checked = value
  if (typeof characteristic.value === 'boolean' && typeof value === 'number') {
    checked = value !== 0
  }
  if (typeof checked === 'number') {
    const { minValue, maxValue } = characteristic.props
    if ((minValue !== undefined && checked < minValue) || (maxValue !== undefined && checked > maxValue)) {
      // hap-nodejs rejects with the numeric HAPStatus, not an Error.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject(HAP_STATUS.INVALID_VALUE_IN_REQUEST)
    }
  }
  characteristic.statusCode = 0
  if (characteristic.listenerCount('set') === 0) {
    characteristic.value = checked
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    let answered = false
    characteristic.emit('set', checked, (error?: unknown) => {
      if (answered) {
        return
      }
      answered = true
      if (error) {
        characteristic.statusCode = hapStatusOf(error)
        // hap-nodejs rejects with the numeric HAPStatus, not an Error.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        reject(characteristic.statusCode)
        return
      }
      characteristic.statusCode = 0
      characteristic.value = checked
      resolve()
    })
  })
}

/**
 * Reads the characteristic the way HomeKit does through HAP-NodeJS
 * (`Characteristic.handleGetRequest`): the `get` listener answers when there is
 * one. Without one the stored value is returned, unless the last write failed.
 * A failure rejects with a numeric HAPStatus, which Home shows as No Response.
 */
export function homekitRead(characteristic: FakeCharacteristic): Promise<unknown> {
  if (characteristic.listenerCount('get') === 0) {
    // hap-nodejs rejects with the numeric HAPStatus, not an Error.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    return characteristic.statusCode === 0 ? Promise.resolve(characteristic.value) : Promise.reject(characteristic.statusCode)
  }
  return new Promise((resolve, reject) => {
    characteristic.emit('get', (error?: unknown, value?: unknown) => {
      if (error) {
        characteristic.statusCode = hapStatusOf(error)
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        reject(characteristic.statusCode)
        return
      }
      characteristic.statusCode = 0
      characteristic.value = value
      resolve(value)
    })
  })
}

export interface LogLine {
  level: 'info' | 'warn' | 'error' | 'debug'
  message: string
}

/** An accessory as Homebridge writes it to its cache file: values and props, no listeners. */
export interface CachedAccessory {
  displayName: string
  UUID: string
  context: string
  services: Array<{
    kind: string
    displayName: string
    characteristics: Array<{ kind: string; value: unknown; props: Props }>
  }>
}

function serializeAccessory(accessory: FakePlatformAccessory): CachedAccessory {
  return {
    displayName: accessory.displayName,
    UUID: accessory.UUID,
    context: JSON.stringify(accessory.context),
    services: accessory.services.map(service => ({
      kind: service.type.kind,
      displayName: service.displayName,
      characteristics: [...service.characteristics.values()].map(characteristic => ({
        kind: characteristic.kind,
        value: JSON.parse(JSON.stringify(characteristic.value ?? null)),
        props: { ...characteristic.props },
      })),
    })),
  }
}

/** Rebuilds an accessory from the cache file, as Homebridge does at startup. */
function reviveAccessory(cached: CachedAccessory): FakePlatformAccessory {
  const accessory = new FakePlatformAccessory(cached.displayName, cached.UUID)
  accessory.services.length = 0
  accessory.context = JSON.parse(cached.context) as Record<string, unknown>
  for (const saved of cached.services) {
    const service = new Service[saved.kind as keyof typeof Service](saved.displayName)
    for (const characteristic of saved.characteristics) {
      const type = Characteristic[characteristic.kind as keyof typeof Characteristic]
      service.getCharacteristic(type).setProps(characteristic.props).updateValue(characteristic.value)
    }
    accessory.services.push(service)
  }
  return accessory
}

export interface HomebridgeDouble {
  api: HomebridgeAPI
  log: ((message: string) => void) & Record<LogLine['level'], (message: string) => void>
  lines: LogLine[]
  /** Accessories currently registered with Homebridge, cached or new. */
  accessories: FakePlatformAccessory[]
  /** Every accessory list passed to `updatePlatformAccessories`. */
  updates: FakePlatformAccessory[][]
  /** Runs every `didFinishLaunching` handler and waits for them to finish. */
  launch(): Promise<void>
  /**
   * Saves the cache, then runs the `shutdown` handlers, in Homebridge's order.
   * Returns the cache file's contents for the next start.
   */
  shutdown(): CachedAccessory[]
}

/**
 * Builds the Homebridge API the platform is constructed with.
 *
 * `cache` is what an earlier double's `shutdown()` returned. Its accessories
 * are rebuilt into `accessories`; pass each to the platform's
 * `configureAccessory` before `launch()`, as Homebridge does. Like Homebridge,
 * the double rewrites its cache from every registered accessory whenever one
 * is registered, updated or unregistered, and again at shutdown.
 */
export function createHomebridgeDouble(storagePath: string, cache: CachedAccessory[] = []): HomebridgeDouble {
  // The platform's listeners, by event. Kept typed so launch() can wait on them.
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const lines: LogLine[] = []
  const accessories: FakePlatformAccessory[] = cache.map(reviveAccessory)
  const updates: FakePlatformAccessory[][] = []
  let saved: CachedAccessory[] = cache
  const save = () => {
    saved = accessories.map(serializeAccessory)
  }
  const write = (level: LogLine['level']) => (message: string) => {
    lines.push({ level, message })
  }
  const log = Object.assign(write('info'), {
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    debug: write('debug'),
  })
  const api = {
    hap: fakeHap,
    platformAccessory: FakePlatformAccessory,
    user: { storagePath: () => storagePath },
    on(event: string, handler: (...args: unknown[]) => unknown) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler])
      return api
    },
    registerPlatform: () => undefined,
    registerPlatformAccessories: (_plugin: string, _platform: string, added: FakePlatformAccessory[]) => {
      accessories.push(...added)
      save()
    },
    updatePlatformAccessories: (updated: FakePlatformAccessory[]) => {
      updates.push([...updated])
      save()
    },
    unregisterPlatformAccessories: (_plugin: string, _platform: string, removed: FakePlatformAccessory[]) => {
      for (const accessory of removed) {
        const index = accessories.indexOf(accessory)
        if (index !== -1) {
          accessories.splice(index, 1)
        }
      }
      save()
    },
  }
  return {
    // The double covers only what the platform calls, so it is widened to the
    // real Homebridge API type at this one boundary.
    api: api as unknown as HomebridgeAPI,
    log,
    lines,
    accessories,
    updates,
    async launch() {
      await Promise.all((listeners.get('didFinishLaunching') ?? []).map(async listener => {
        await listener()
      }))
    },
    shutdown() {
      save()
      for (const listener of listeners.get('shutdown') ?? []) {
        listener()
      }
      listeners.clear()
      return saved
    },
  }
}

/** The first service of `kind` on the accessory whose displayName is `name`. */
export function serviceOf(accessories: FakePlatformAccessory[], name: string, kind: keyof typeof Service): FakeService {
  const accessory = accessories.find(candidate => candidate.displayName === name)
  const service = accessory?.getService(Service[kind])
  if (!service) {
    throw new Error(`No ${kind} service on "${name}"`)
  }
  return service
}
