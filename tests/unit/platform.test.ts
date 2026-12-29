/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Tests for LevitonDecoraSmartPlatform
 */

// Mock modules before imports
jest.mock('../../src/api/client')
jest.mock('../../src/api/websocket')

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { AlreadyConfirmedError } from '../../src/errors'
import { LevitonDecoraSmartPlatform, registerPlatform } from '../../src/platform'
import {
  CONTROLLER_MODELS,
  DIMMER_MODELS,
  FAN_MODELS,
  MOTION_DIMMER_MODELS,
  OUTLET_MODELS,
  SWITCH_MODELS,
} from '../../src/platform/device-models'
import type { LevitonConfig } from '../../src/types'
import type { HomebridgeAPI, PlatformAccessory } from '../../src/types/hap'

// The platform deletes an old state file from its storage directory at
// startup, so every test gets a private directory, never a shared real one.
const STORAGE_PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'myleviton-platform-unit-'))
afterAll(() => {
  fs.rmSync(STORAGE_PATH, { recursive: true, force: true })
})

// The model lists come from src/platform/device-models.ts, so the routing tests
// below cover every model the platform knows. "Device model constants" pins them.
const ALL_DIMMER_MODELS = [...DIMMER_MODELS, ...MOTION_DIMMER_MODELS]
const ALL_CONTROLLABLE_MODELS = [...DIMMER_MODELS, ...MOTION_DIMMER_MODELS, ...FAN_MODELS, ...OUTLET_MODELS, ...SWITCH_MODELS]

// Mock HAP types with flexible value type
interface MockCharacteristic {
  on: jest.Mock
  removeAllListeners: jest.Mock
  updateValue: jest.Mock
  setProps: jest.Mock
  value: boolean | number
}

const mockCharacteristic = (): MockCharacteristic => ({
  on: jest.fn().mockReturnThis(),
  removeAllListeners: jest.fn().mockReturnThis(),
  updateValue: jest.fn().mockReturnThis(),
  setProps: jest.fn().mockReturnThis(),
  value: false,
})

interface MockServiceShape {
  displayName: string
  getCharacteristic: jest.Mock
  addCharacteristic: jest.Mock
  testCharacteristic: jest.Mock
  setCharacteristic: jest.Mock
}

const mockService = (displayName = ''): MockServiceShape => ({
  displayName,
  getCharacteristic: jest.fn().mockReturnValue(mockCharacteristic()),
  addCharacteristic: jest.fn().mockReturnThis(),
  testCharacteristic: jest.fn().mockReturnValue(true),
  setCharacteristic: jest.fn().mockReturnThis(),
})

/**
 * A real PlatformAccessory with the two members these tests drive replaced by
 * jest mocks. Modelling it this way — rather than as a standalone literal —
 * means the mock stays assignable to what the platform actually accepts, while
 * assertions and per-test reassignment still see plain jest.Mock.
 */
type MockAccessory = Omit<PlatformAccessory, 'getService' | 'addService'> & {
  getService: jest.Mock
  addService: jest.Mock
}

const mockAccessory = (
  device: { id: string; name: string; model: string; serial: string },
  services: MockServiceShape[] = [],
): MockAccessory => {
  const accessory = {
    displayName: device.name,
    UUID: `myleviton-${device.id}`,
    services,
    context: {
      device,
    } as { device: typeof device; token?: string },
    getService: jest.fn().mockReturnValue(mockService()),
    addService: jest.fn().mockReturnValue(mockService()),
    updateDisplayName(name: string) {
      accessory.displayName = name
    },
  }
  return accessory as unknown as MockAccessory
}

// Mock Homebridge API
//
// The mock covers only the surface the platform uses, so it is widened to the
// real `API` at this single boundary rather than at every call site. Keeping
// the literal type in the intersection means the jest.Mock members stay
// inspectable in assertions.
// Every mock API created by a test, so afterEach can shut its platforms down
// and clear their polling and retry timers.
const createdApis: Array<{ emit: (event: string) => Promise<void> }> = []

const createMockHomebridgeAPI = () => {
  const eventHandlers: Record<string, Array<() => unknown>> = {}
  const api = {
    on: jest.fn((event: string, handler: () => unknown) => {
      ;(eventHandlers[event] ??= []).push(handler)
    }),
    // Waits for every handler, so `await api.emit('didFinishLaunching')`
    // waits for the platform's async startup to finish instead of sleeping.
    emit: async (event: string): Promise<void> => {
      await Promise.all((eventHandlers[event] ?? []).map(handler => handler()))
    },
    user: {
      storagePath: jest.fn().mockReturnValue(STORAGE_PATH),
    },
    hap: {
      uuid: {
        generate: jest.fn((id: string) => `uuid-${id}`),
      },
      Service: {
        AccessoryInformation: 'AccessoryInformation',
        Lightbulb: 'Lightbulb',
        Fan: 'Fan',
        Switch: 'Switch',
        Outlet: 'Outlet',
        MotionSensor: 'MotionSensor',
        ContactSensor: 'ContactSensor',
      },
      Characteristic: {
        On: 'On',
        Brightness: 'Brightness',
        RotationSpeed: 'RotationSpeed',
        MotionDetected: 'MotionDetected',
        Manufacturer: 'Manufacturer',
        Model: 'Model',
        SerialNumber: 'SerialNumber',
        Name: 'Name',
        FirmwareRevision: 'FirmwareRevision',
        StatusActive: 'StatusActive',
        ContactSensorState: { CONTACT_DETECTED: 0, CONTACT_NOT_DETECTED: 1 },
        StatusFault: { NO_FAULT: 0, GENERAL_FAULT: 1 },
      },
    },
    platformAccessory: jest.fn().mockImplementation((name: string, uuid: string) => {
      const accessory = {
        displayName: name,
        UUID: uuid,
        context: {},
        getService: jest.fn().mockReturnValue(null),
        addService: jest.fn().mockReturnValue(mockService()),
        updateDisplayName(next: string) {
          accessory.displayName = next
        },
      }
      return accessory
    }),
    registerPlatform: jest.fn(),
    registerPlatformAccessories: jest.fn(),
    unregisterPlatformAccessories: jest.fn(),
    updatePlatformAccessories: jest.fn(),
  }
  createdApis.push(api)
  return api as typeof api & HomebridgeAPI
}

// Shut down every platform a test started, so no polling interval, retry timer
// or diagnostics heartbeat outlives its test and keeps Jest from exiting.
afterEach(async () => {
  const apis = createdApis.splice(0)
  for (const api of apis) {
    await api.emit('shutdown')
  }
})

// Mock log function
const createMockLog = () => jest.fn()

// Waits for a mock to reach a call count instead of sleeping.
async function waitForCalls(mock: jest.Mock, count: number): Promise<void> {
  const deadline = Date.now() + 2000
  while (mock.mock.calls.length < count) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${count} calls`)
    }
    await new Promise(resolve => setImmediate(resolve))
  }
}

// Valid config
const validConfig: LevitonConfig = {
  platform: 'MyLevitonDecoraSmart',
  name: 'My Leviton',
  email: 'test@example.com',
  password: 'testpassword123',
  loglevel: 'info',
}

// Helper to setup common mocks
const setupMocks = () => {
  const mockLog = createMockLog()
  const mockAPI = createMockHomebridgeAPI()
  registerPlatform(mockAPI)
  
  const { LevitonApiClient } = require('../../src/api/client')
  const mockClient = {
    login: jest.fn().mockResolvedValue({ id: 'test-token', userId: 'user-123' }),
    getResidentialPermissions: jest.fn().mockResolvedValue([{ residentialAccountId: 'account-123' }]),
    getResidentialAccount: jest.fn().mockResolvedValue({ id: 'res-obj-123', primaryResidenceId: 'residence-123' }),
    getDevices: jest.fn().mockResolvedValue([]),
    // The account's residence list includes its primary residence, as Leviton's does.
    getResidences: jest.fn().mockResolvedValue([{ id: 'residence-123' }]),
    getDeviceStatus: jest.fn().mockResolvedValue({ power: 'ON', brightness: 50, minLevel: 1, maxLevel: 100 }),
    setDeviceState: jest.fn().mockResolvedValue({}),
    clearCache: jest.fn(),
    invalidateDeviceCache: jest.fn(),
    getStatus: jest.fn().mockReturnValue({
      circuitBreaker: { state: 'CLOSED' },
      rateLimiter: { remaining: 300 },
      cache: { size: 0, hits: 0, misses: 0 },
    }),
  }
  LevitonApiClient.mockImplementation(() => mockClient)

  const { createWebSocket } = require('../../src/api/websocket')
  createWebSocket.mockReturnValue({
    close: jest.fn(),
    pause: jest.fn(),
    updateLoginResponse: jest.fn(),
    forceReconnect: jest.fn(),
    connect: jest.fn(),
    isConnected: jest.fn().mockReturnValue(false),
    getStatus: jest.fn().mockReturnValue({
      isConnected: true,
      isConnecting: false,
      isClosed: false,
      reconnectAttempt: 0,
      lastInboundAt: Date.now(),
      lastEventAgeSec: 1,
      lastNotificationAt: null,
      lastNotificationAgeSec: null,
      subscribed: 1,
    }),
  })
  
  return { mockLog, mockAPI, mockClient }
}

describe('LevitonDecoraSmartPlatform', () => {
  let mockLog: jest.Mock
  let mockAPI: ReturnType<typeof createMockHomebridgeAPI>
  let mockClient: ReturnType<typeof setupMocks>['mockClient']

  beforeEach(() => {
    jest.clearAllMocks()
    const mocks = setupMocks()
    mockLog = mocks.mockLog
    mockAPI = mocks.mockAPI
    mockClient = mocks.mockClient
  })

  describe('constructor', () => {
    it('should initialize with valid config', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      
      expect(platform).toBeDefined()
      expect(mockAPI.on).toHaveBeenCalledWith('didFinishLaunching', expect.any(Function))
      expect(mockAPI.on).toHaveBeenCalledWith('shutdown', expect.any(Function))
    })

    it('logs a startup failure instead of rejecting the launch listener', async () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      // Private method, replaced to fail in a way initialize() never does today.
      const internals = platform as unknown as { initialize: () => Promise<void> }
      jest.spyOn(internals, 'initialize').mockRejectedValue(new Error('unexpected'))

      await expect(mockAPI.emit('didFinishLaunching')).resolves.toBeUndefined()
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('Startup failed: unexpected'))
    })

    it('starts when the Homebridge storage directory cannot be read', () => {
      mockAPI.user.storagePath.mockImplementation(() => {
        throw new Error('no storage directory')
      })

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)

      expect(platform).toBeDefined()
      expect(mockAPI.on).toHaveBeenCalledWith('didFinishLaunching', expect.any(Function))
    })

    it('should log error for missing config', () => {
      new LevitonDecoraSmartPlatform(mockLog, null as unknown as typeof validConfig, mockAPI)
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('No config'))
    })

    it('should log error for missing email', () => {
      const config = { ...validConfig, email: '' }
      new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('email is required'))
    })

    it('should log error for missing password', () => {
      const config = { ...validConfig, password: '' }
      new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('password is required'))
    })

    it('should keep MYLEVITON_PASSWORD off the Homebridge config object', () => {
      const original = process.env.MYLEVITON_PASSWORD
      process.env.MYLEVITON_PASSWORD = 'env-secret'
      const config = { ...validConfig, password: '' }
      try {
        new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
        expect(config.password).toBe('')
        expect(mockAPI.on).toHaveBeenCalledWith('didFinishLaunching', expect.any(Function))
      } finally {
        if (original === undefined) {
          delete process.env.MYLEVITON_PASSWORD
        } else {
          process.env.MYLEVITON_PASSWORD = original
        }
      }
    })

    it('should log error for invalid email format', () => {
      const config = { ...validConfig, email: 'invalid-email' }
      new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('invalid format'))
    })
  })

  describe('configureAccessory', () => {
    it('should add cached accessory to array synchronously', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory({ id: 'dev-1', name: 'Test Light', model: 'DW6HD', serial: 'ABC123' })
      
      // configureAccessory is now synchronous - just adds to array
      platform.configureAccessory(accessory)
      
      expect((platform as unknown as { accessories: unknown[] }).accessories).toContain(accessory)
    })

    it('should not setup service immediately (deferred to initialize)', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory({ id: 'dev-1', name: 'Test Light', model: 'DW6HD', serial: 'ABC123' })
      
      platform.configureAccessory(accessory)
      
      // Service setup is deferred - getService should not be called for Lightbulb yet
      expect(accessory.getService).not.toHaveBeenCalledWith('Lightbulb', accessory.displayName)
    })

    it('should sanitize cached accessory names before launch validation', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone One Sconce #1', model: 'DW6HD', serial: 'ABC123' }
      const accessory = mockAccessory(device)
      const infoService = mockService()
      const lightService = mockService()

      accessory.getService = jest.fn((serviceType: string) => {
        if (serviceType === 'AccessoryInformation') {
          return infoService
        }
        if (serviceType === 'Lightbulb') {
          return lightService
        }
        return null
      })

      platform.configureAccessory(accessory)

      expect(accessory.displayName).toBe('Zone One Sconce 1')
      expect(infoService.setCharacteristic).toHaveBeenCalledWith('Name', 'Zone One Sconce 1')
      expect(lightService.setCharacteristic).toHaveBeenCalledWith('Name', 'Zone One Sconce 1')
    })

    it('should persist sanitized cache via updatePlatformAccessories synchronously', () => {
      // Regression: HAP-NodeJS emits the invalid 'Name' warning during cache
      // deserialization (Accessory constructor), so the only way to silence it
      // on subsequent restarts is to flush a sanitized cache file synchronously
      // from configureAccessory before initialize() runs.
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone One Sconce #1', model: 'DW6HD', serial: 'ABC123' }
      const accessory = mockAccessory(device)

      platform.configureAccessory(accessory)

      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledWith([accessory])
      expect(accessory.context.device?.name).toBe('Zone One Sconce 1')
    })

    it('should sanitize cached displayName even when context.device.name is missing', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = {
        displayName: 'Zone One Sconce #1',
        UUID: 'myleviton-orphan',
        context: {},
        getService: jest.fn().mockReturnValue(mockService()),
        addService: jest.fn().mockReturnValue(mockService()),
        updateDisplayName(name: string) {
          accessory.displayName = name
        },
      }

      platform.configureAccessory(accessory as unknown as ReturnType<typeof mockAccessory>)

      expect(accessory.displayName).toBe('Zone One Sconce 1')
      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledWith([accessory])
    })

    it('should not persist when cached name is already HAP-valid', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone One Sconce 1', model: 'DW6HD', serial: 'ABC123' }
      const accessory = mockAccessory(device)

      platform.configureAccessory(accessory)

      expect(accessory.displayName).toBe('Zone One Sconce 1')
      expect(mockAPI.updatePlatformAccessories).not.toHaveBeenCalled()
    })

    it('should rename through accessory.updateDisplayName', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone One Sconce #1', model: 'DW6HD', serial: 'ABC123' }
      const updateDisplayName = jest.fn(function (this: { displayName: string }, value: string) {
        this.displayName = value
      })
      const accessory = {
        ...mockAccessory(device),
        updateDisplayName,
      }

      platform.configureAccessory(accessory)

      expect(updateDisplayName).toHaveBeenCalledWith('Zone One Sconce 1')
      expect(accessory.displayName).toBe('Zone One Sconce 1')
    })

    it('should sanitize service.displayName so cache deserialize stays silent', () => {
      // Regression for the actual root cause: HAP-NodeJS Service.deserialize calls
      // `new Constructor(json.displayName, ...)`, and the Service constructor invokes
      // checkName(displayName, "Name", displayName) whenever displayName is non-empty.
      // Cleaning the accessory's displayName alone leaves bad service.displayName
      // values in the cache, so the warning re-fires every restart.
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone One Sconce #1', model: 'DW6HD', serial: 'ABC123' }
      const lightService = mockService('Zone One Sconce #1')
      const accessory = mockAccessory(device, [lightService])

      platform.configureAccessory(accessory)

      expect(lightService.displayName).toBe('Zone One Sconce 1')
      expect(lightService.setCharacteristic).toHaveBeenCalledWith('Name', 'Zone One Sconce 1')
      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledWith([accessory])
    })

    it('should leave HAP-valid service displayNames alone', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone One Sconce 1', model: 'DW6HD', serial: 'ABC123' }
      const cleanService = mockService('Zone One Sconce 1')
      const accessory = mockAccessory(device, [cleanService])

      platform.configureAccessory(accessory)

      expect(cleanService.displayName).toBe('Zone One Sconce 1')
      expect(mockAPI.updatePlatformAccessories).not.toHaveBeenCalled()
    })

    it('removes location, network and Matter fields an older version cached', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = {
        id: 'dev-1',
        name: 'Zone One',
        model: 'DW6HD',
        serial: 'SERIAL-0001',
        manufacturer: 'Leviton',
        version: '1.0.0',
        lat: 0,
        long: 0,
        localIP: '192.0.2.10',
        mac: '02:00:00:00:00:01',
        matterManualCode: '00000000000',
      }
      const accessory = mockAccessory(device)

      platform.configureAccessory(accessory)

      expect(accessory.context.device).toEqual({
        id: 'dev-1',
        name: 'Zone One',
        model: 'DW6HD',
        serial: 'SERIAL-0001',
        manufacturer: 'Leviton',
        version: '1.0.0',
      })
      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledWith([accessory])
    })

    it('rewrites the cache once when a cached accessory needs both a name fix and a trim', () => {
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone #1', model: 'DW6HD', serial: 'SERIAL-0001', localIP: '192.0.2.10' }
      const accessory = mockAccessory(device)

      platform.configureAccessory(accessory)

      expect(Object.keys(accessory.context.device ?? {}).sort()).toEqual(['id', 'model', 'name', 'serial'])
      expect(accessory.context.device?.name).toBe('Zone 1')
      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledTimes(1)
    })

    it('should still rewrite cache when only services have invalid displayNames', () => {
      // Accessory.displayName is already clean but a service still has '#'.
      // The cache must still be flushed so the next deserialize is silent.
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const device = { id: 'dev-1', name: 'Zone One Sconce 1', model: 'DW6HD', serial: 'ABC123' }
      const lightService = mockService('Zone One Sconce #1')
      const accessory = mockAccessory(device, [lightService])

      platform.configureAccessory(accessory)

      expect(accessory.displayName).toBe('Zone One Sconce 1')
      expect(lightService.displayName).toBe('Zone One Sconce 1')
      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledWith([accessory])
    })
  })

  describe('device model routing - via initialization flow', () => {
    // Device model routing tests now go through the full initialization flow
    // This tests the actual user experience: cached accessories get setup during initialize()

    // Test all dimmer models
    DIMMER_MODELS.forEach(model => {
      it(`should route ${model} dimmer to Lightbulb service`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Dimmer', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        expect(accessory.getService).toHaveBeenCalledWith('Lightbulb')
      })
    })

    // Test motion dimmer
    MOTION_DIMMER_MODELS.forEach(model => {
      it(`should route ${model} motion dimmer to Lightbulb and MotionSensor services`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Motion Dimmer', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        expect(accessory.getService).toHaveBeenCalledWith('Lightbulb')
        expect(accessory.getService).toHaveBeenCalledWith('MotionSensor')
      })
    })

    // Test fan controller
    it.each(FAN_MODELS)('should route %s fan controller to Fan service', async (fanModel) => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const device = { id: 'dev-1', name: 'Test Fan', model: fanModel, serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])
      
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory(device)
      platform.configureAccessory(accessory)
      
      await mockAPI.emit('didFinishLaunching')
      
      expect(accessory.getService).toHaveBeenCalledWith('Fan')
    })

    // Test all outlet models
    OUTLET_MODELS.forEach(model => {
      it(`should route ${model} outlet to Outlet service`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Outlet', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        expect(accessory.getService).toHaveBeenCalledWith('Outlet')
      })
    })

    // Test all switch models
    SWITCH_MODELS.forEach(model => {
      it(`should route ${model} switch to Switch service`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Switch', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        expect(accessory.getService).toHaveBeenCalledWith('Switch')
        // An unknown model also gets a Switch service, so only the missing log
        // line shows that the platform knows this model.
        expect(mockLog).not.toHaveBeenCalledWith(expect.stringContaining('Unknown device model'))
      })
    })

    // Test controller models are skipped
    CONTROLLER_MODELS.forEach(model => {
      it(`should skip ${model} controller device (no controllable state)`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Controller', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        expect(accessory.addService).not.toHaveBeenCalled()
      })

      it(`removes a cached ${model} accessory and never registers or polls it`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const controller = { id: 'dev-1', name: 'Test Controller', model, serial: 'SERIAL-0001' }
        const newController = { id: 'dev-2', name: 'New Controller', model, serial: 'SERIAL-0002' }
        mockClient.getDevices.mockResolvedValue([controller, newController])

        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const cached = mockAccessory(controller)
        platform.configureAccessory(cached)

        await mockAPI.emit('didFinishLaunching')

        expect(mockAPI.unregisterPlatformAccessories).toHaveBeenCalledWith(
          'homebridge-myleviton',
          'MyLevitonDecoraSmart',
          [cached],
        )
        expect(mockAPI.registerPlatformAccessories).not.toHaveBeenCalled()
        expect(mockClient.getDeviceStatus).not.toHaveBeenCalled()
      })
    })

    // Test unknown model defaults to switch
    it('should route unknown model to Switch service', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const device = { id: 'dev-1', name: 'Unknown Device', model: 'UNKNOWN', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])
      
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory(device)
      platform.configureAccessory(accessory)
      
      await mockAPI.emit('didFinishLaunching')
      
      expect(accessory.getService).toHaveBeenCalledWith('Switch')
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining("Unknown device model 'UNKNOWN'"))
    })
  })

  describe('orphaned accessory cleanup', () => {
    it('marks an accessory whose device left the account instead of removing it', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const kept = { id: 'dev-1', name: 'Zone One', model: 'DW6HD', serial: 'SERIAL-0001' }
      const removed = { id: 'dev-2', name: 'Zone Two', model: 'DW15S', serial: 'SERIAL-0002' }
      mockClient.getDevices.mockResolvedValue([kept])

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const keptAccessory = mockAccessory(kept)
      const orphanAccessory = mockAccessory(removed)
      platform.configureAccessory(keptAccessory)
      platform.configureAccessory(orphanAccessory)

      await mockAPI.emit('didFinishLaunching')

      expect(mockAPI.unregisterPlatformAccessories).not.toHaveBeenCalled()
      expect(typeof (orphanAccessory.context as { missingSince?: number }).missingSince).toBe('number')
    })

    it('unregisters an accessory whose device has been missing for over 24 hours', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const kept = { id: 'dev-1', name: 'Zone One', model: 'DW6HD', serial: 'SERIAL-0001' }
      const removed = { id: 'dev-2', name: 'Zone Two', model: 'DW15S', serial: 'SERIAL-0002' }
      mockClient.getDevices.mockResolvedValue([kept])

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const keptAccessory = mockAccessory(kept)
      const orphanAccessory = mockAccessory(removed)
      ;(orphanAccessory.context as { missingSince?: number }).missingSince = Date.now() - 25 * 60 * 60 * 1000
      platform.configureAccessory(keptAccessory)
      platform.configureAccessory(orphanAccessory)

      await mockAPI.emit('didFinishLaunching')

      expect(mockAPI.unregisterPlatformAccessories).toHaveBeenCalledWith(
        'homebridge-myleviton',
        'MyLevitonDecoraSmart',
        [orphanAccessory],
      )
    })

    it('should not remove anything when every cached device is still present', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const device = { id: 'dev-1', name: 'Kept Light', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      platform.configureAccessory(mockAccessory(device))

      await mockAPI.emit('didFinishLaunching')

      expect(mockAPI.unregisterPlatformAccessories).not.toHaveBeenCalled()
    })

    it('should keep every accessory when discovery returns no devices', async () => {
      // An empty response is treated as "we could not see the account", not as
      // "the account is empty" — otherwise a bad API day deletes the user's rooms.
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const device = { id: 'dev-1', name: 'Kept Light', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([])

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      platform.configureAccessory(mockAccessory(device))

      await mockAPI.emit('didFinishLaunching')

      expect(mockAPI.unregisterPlatformAccessories).not.toHaveBeenCalled()
    })

    describe('when part of the account fails to load', () => {
      const listed = { id: 'dev-1', name: 'Listed Light', model: 'DW6HD', serial: 'SERIAL-0001' }
      const unlisted = { id: 'dev-2', name: 'Unlisted Light', model: 'DW6HD', serial: 'SERIAL-0002' }

      const launchWithCache = async (mocks: ReturnType<typeof setupMocks>) => {
        const platform = new LevitonDecoraSmartPlatform(mocks.mockLog, validConfig, mocks.mockAPI)
        const unlistedAccessory = mockAccessory(unlisted)
        platform.configureAccessory(mockAccessory(listed))
        platform.configureAccessory(unlistedAccessory)
        await mocks.mockAPI.emit('didFinishLaunching')
        return unlistedAccessory
      }

      const expectKept = (mocks: ReturnType<typeof setupMocks>, unlistedAccessory: ReturnType<typeof mockAccessory>) => {
        expect(mocks.mockAPI.unregisterPlatformAccessories).not.toHaveBeenCalled()
        // Still set up from the cache, so it keeps working until the next restart.
        expect(unlistedAccessory.getService).toHaveBeenCalledWith('Lightbulb')
        expect(
          mocks.mockLog.mock.calls.some(
            (call: unknown[]) => typeof call[0] === 'string' && call[0].includes('Kept 1 cached accessory'),
          ),
        ).toBe(true)
      }

      it('keeps accessories when one residence fails to list its devices', async () => {
        const mocks = setupMocks()
        mocks.mockClient.getResidences.mockResolvedValue([{ id: 'residence-123' }, { id: 'residence-2' }])
        mocks.mockClient.getDevices.mockImplementation((residenceId: string) =>
          residenceId === 'residence-2'
            ? Promise.reject(new Error('502 Bad Gateway'))
            : Promise.resolve([listed]),
        )

        expectKept(mocks, await launchWithCache(mocks))
      })

      it('keeps accessories when the residence list fails', async () => {
        const mocks = setupMocks()
        mocks.mockClient.getResidences.mockRejectedValue(new Error('502 Bad Gateway'))
        mocks.mockClient.getDevices.mockResolvedValue([listed])

        expectKept(mocks, await launchWithCache(mocks))
      })

      it('keeps accessories when one account fails to load', async () => {
        const mocks = setupMocks()
        mocks.mockClient.getResidentialPermissions.mockResolvedValue([
          { residentialAccountId: 'account-123' },
          { residentialAccountId: 'account-2' },
        ])
        mocks.mockClient.getResidentialAccount.mockImplementation((accountId: string) =>
          accountId === 'account-2'
            ? Promise.reject(new Error('502 Bad Gateway'))
            : Promise.resolve({ id: 'res-obj-123', primaryResidenceId: 'residence-123' }),
        )
        mocks.mockClient.getDevices.mockResolvedValue([listed])

        expectKept(mocks, await launchWithCache(mocks))
      })
    })

    it('should never remove the synthesized connectivity sensor', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const device = { id: 'dev-1', name: 'Kept Light', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      platform.configureAccessory(mockAccessory(device))

      const connectivity = mockAccessory({ id: 'conn', name: 'Cloud Connectivity', model: '', serial: '' })
      connectivity.context = { connectivity: true }
      platform.configureAccessory(connectivity)

      await mockAPI.emit('didFinishLaunching')

      const unregistered = mockAPI.unregisterPlatformAccessories.mock.calls
        .flatMap((call: unknown[]) => call[2] as unknown[])
      expect(unregistered).not.toContain(connectivity)
    })
  })

  describe('fan characteristic props', () => {
    it('should use a step of 1 rather than the device minimum level', async () => {
      // minLevel is a dimming floor. Using it as minStep would let HomeKit
      // request only multiples of it and round intermediate speeds away.
      const { mockLog, mockAPI, mockClient } = setupMocks()
      // The device list carries each device's state and level range.
      const device = { id: 'dev-1', name: 'Test Fan', model: 'DW4SF', serial: 'ABC123', power: 'ON', brightness: 50, minLevel: 10, maxLevel: 80 }
      mockClient.getDevices.mockResolvedValue([device])

      const speedChar = mockCharacteristic()
      const fanService = mockService('Test Fan')
      fanService.getCharacteristic = jest.fn().mockReturnValue(speedChar)
      const accessory = mockAccessory(device, [fanService])
      accessory.getService = jest.fn().mockReturnValue(fanService)

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      platform.configureAccessory(accessory)

      await mockAPI.emit('didFinishLaunching')

      expect(speedChar.setProps).toHaveBeenCalledWith(
        expect.objectContaining({ minStep: 1, minValue: 0, maxValue: 80 }),
      )
    })
  })

  describe('initialization', () => {
    it('should discover devices on launch', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
        { id: 'dev-2', name: 'Kitchen Fan', model: 'DW4SF', serial: 'DEF456' },
      ])
      
      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')
      
      expect(mockClient.login).toHaveBeenCalledWith(
        validConfig.email,
        validConfig.password,
        expect.any(Function),
      )
      expect(mockClient.getDevices).toHaveBeenCalled()
    })

    it('should sanitize new accessory names for HAP validation', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Zone One Sconce #1', model: 'DW6HD', serial: 'ABC123' },
      ])

      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      expect(mockAPI.platformAccessory).toHaveBeenCalledWith('Zone One Sconce 1', 'uuid-myleviton-ABC123')
      expect(mockAPI.registerPlatformAccessories).toHaveBeenCalled()
    })

    it('should sync cached accessory names from Leviton using HAP-safe names', async () => {
      const device = { id: 'dev-1', name: 'Zone One Sconce #1', model: 'DW6HD', serial: 'ABC123' }
      const infoService = mockService()
      const lightService = mockService()
      mockClient.getDevices.mockResolvedValue([device])

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory(device)
      accessory.getService = jest.fn((serviceType: string) => {
        if (serviceType === 'AccessoryInformation') {
          return infoService
        }
        if (serviceType === 'Lightbulb') {
          return lightService
        }
        return null
      })
      platform.configureAccessory(accessory)

      await mockAPI.emit('didFinishLaunching')

      expect(accessory.displayName).toBe('Zone One Sconce 1')
      expect(infoService.setCharacteristic).toHaveBeenCalledWith('Name', 'Zone One Sconce 1')
      expect(lightService.setCharacteristic).toHaveBeenCalledWith('Name', 'Zone One Sconce 1')
      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledWith([accessory])
    })

    it('should not persist the auth token in a new accessory context', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
      ])

      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      expect(mockAPI.registerPlatformAccessories).toHaveBeenCalled()
      const registeredAccessory = mockAPI.registerPlatformAccessories.mock.calls[0][2][0]
      expect(registeredAccessory.context.device).toBeDefined()
      expect(registeredAccessory.context.token).toBeUndefined()
    })

    it('should scrub a stale auth token from a cached accessory context', async () => {
      const device = { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory(device)
      // Older versions persisted the bearer token here; it must not survive startup.
      accessory.context.token = 'test-token'

      platform.configureAccessory(accessory)

      // Removed before discovery, so it is gone even when Leviton is unreachable at boot.
      expect(accessory.context.token).toBeUndefined()
      expect(mockAPI.updatePlatformAccessories).toHaveBeenCalledWith([accessory])

      await mockAPI.emit('didFinishLaunching')

      expect(accessory.context.token).toBeUndefined()
      expect(accessory.context.device).toBeDefined()
    })

    it('should pass connectionTimeout to WebSocket config', async () => {
      const { createWebSocket } = require('../../src/api/websocket')
      const config = { ...validConfig, connectionTimeout: 15000 }
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
      ])
      
      new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      await mockAPI.emit('didFinishLaunching')
      
      expect(createWebSocket).toHaveBeenCalled()
      const lastCall = createWebSocket.mock.calls[createWebSocket.mock.calls.length - 1]
      expect(lastCall[4]).toMatchObject({ connectionTimeout: 15000 })
      expect(typeof lastCall[4].onConnectionChange).toBe('function')
    })

    it('should handle login failure gracefully and schedule a retry', async () => {
      mockClient.login.mockRejectedValue(new Error('Invalid credentials'))
      
      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')
      
      // A failed sign-in is retried on a growing interval rather than leaving
      // the plugin permanently dead.
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('Could not sign in to My Leviton'))
      
      // Emit shutdown to clear the pending retry timer so the test doesn't leak it.
      await mockAPI.emit('shutdown')
    })

    it('should exclude devices by model', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
        { id: 'dev-2', name: 'Excluded Device', model: 'DW1KD', serial: 'DEF456' },
      ])
      
      const configWithExclusions: LevitonConfig = {
        ...validConfig,
        excludedModels: ['DW1KD'],
      }
      
      new LevitonDecoraSmartPlatform(mockLog, configWithExclusions, mockAPI)
      await mockAPI.emit('didFinishLaunching')
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('1 excluded by config'))
    })

    it('should exclude devices by serial', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
        { id: 'dev-2', name: 'Excluded Device', model: 'DW6HD', serial: 'EXCLUDE-ME' },
      ])
      
      const configWithExclusions: LevitonConfig = {
        ...validConfig,
        excludedSerials: ['EXCLUDE-ME'],
      }
      
      new LevitonDecoraSmartPlatform(mockLog, configWithExclusions, mockAPI)
      await mockAPI.emit('didFinishLaunching')
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('1 excluded by config'))
    })

    it('reports cloud, controllable, stateless, and config-excluded counts at discovery', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
        { id: 'dev-2', name: 'Button Controller', model: 'DW4BC', serial: 'BTN123' },
        { id: 'dev-3', name: 'Excluded Switch', model: 'DW15S', serial: 'EXCLUDE-ME' },
      ])

      const configWithExclusions: LevitonConfig = {
        ...validConfig,
        excludedSerials: ['EXCLUDE-ME'],
      }

      new LevitonDecoraSmartPlatform(mockLog, configWithExclusions, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      expect(mockLog).toHaveBeenCalledWith(
        expect.stringContaining('Found 3 Leviton devices: 1 controllable'),
      )
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('1 stateless skipped'))
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('1 excluded by config'))
    })

    it('should remove cached accessories for excluded devices', async () => {
      const device = { id: 'dev-1', name: 'Excluded Dimmer', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])

      const configWithExclusions: LevitonConfig = {
        ...validConfig,
        excludedSerials: ['ABC123'],
      }

      const platform = new LevitonDecoraSmartPlatform(mockLog, configWithExclusions, mockAPI)
      const accessory = mockAccessory(device)
      platform.configureAccessory(accessory)

      await mockAPI.emit('didFinishLaunching')

      expect(mockAPI.unregisterPlatformAccessories).toHaveBeenCalledWith(
        'homebridge-myleviton',
        'MyLevitonDecoraSmart',
        [accessory],
      )
      expect((platform as unknown as { accessories: unknown[] }).accessories).not.toContain(accessory)
    })
  })

  describe('brightness handling', () => {
    it('should clamp brightness to minLevel', async () => {
      mockClient.getDeviceStatus.mockResolvedValue({
        power: 'ON',
        brightness: 0,
        minLevel: 5,
        maxLevel: 100,
      })
      
      const device = { id: 'dev-1', name: 'Test Light', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])
      
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory(device)
      platform.configureAccessory(accessory)
      
      await mockAPI.emit('didFinishLaunching')
      
      const service = accessory.getService()
      expect(service.getCharacteristic).toHaveBeenCalledWith('Brightness')
    })

    it('should preserve current HomeKit state when status fetch fails during setup', async () => {
      mockClient.getDeviceStatus.mockRejectedValue(new Error('temporary outage'))

      const device = { id: 'dev-1', name: 'Cached Light', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])

      const onChar = mockCharacteristic()
      onChar.value = true
      const brightnessChar = mockCharacteristic()
      brightnessChar.value = 42
      const service = mockService()
      service.getCharacteristic = jest.fn((characteristic: string) => {
        if (characteristic === 'On') {
          return onChar
        }
        if (characteristic === 'Brightness') {
          return brightnessChar
        }
        return mockCharacteristic()
      })

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory(device)
      accessory.getService = jest.fn((serviceType: string) => {
        if (serviceType === 'Lightbulb') {
          return service
        }
        return mockService()
      })
      platform.configureAccessory(accessory)

      await mockAPI.emit('didFinishLaunching')

      expect(onChar.updateValue).toHaveBeenCalledWith(true)
      expect(brightnessChar.updateValue).toHaveBeenCalledWith(42)
    })
  })

  describe('polling', () => {
    it('should log platform ready after initialization', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
      ])
      
      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('Platform ready'))
    })
  })

  describe('connectivity sensor', () => {
    const CONNECTIVITY_UUID = 'uuid-myleviton-connectivity'
    const oneDevice = () =>
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
      ])

    const registeredAccessories = () =>
      mockAPI.registerPlatformAccessories.mock.calls.flatMap((call: unknown[]) => call[2] as { UUID: string }[])

    it('does not register a connectivity sensor by default', async () => {
      oneDevice()
      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      expect(registeredAccessories().some(acc => acc.UUID === CONNECTIVITY_UUID)).toBe(false)
    })

    it('registers a connectivity sensor when enabled', async () => {
      oneDevice()
      const config = { ...validConfig, connectivitySensor: true }
      new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      expect(registeredAccessories().some(acc => acc.UUID === CONNECTIVITY_UUID)).toBe(true)
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('Added connectivity sensor'))
    })

    it('removes a cached connectivity sensor when disabled', async () => {
      oneDevice()
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const cached = {
        UUID: CONNECTIVITY_UUID,
        displayName: 'Leviton Cloud',
        context: { connectivity: true },
        getService: jest.fn().mockReturnValue(null),
        addService: jest.fn().mockReturnValue(mockService()),
        updateDisplayName(name: string) {
          cached.displayName = name
        },
      } as unknown as MockAccessory
      platform.configureAccessory(cached)

      await mockAPI.emit('didFinishLaunching')

      const unregistered = mockAPI.unregisterPlatformAccessories.mock.calls
        .flatMap((call: unknown[]) => call[2] as { UUID: string }[])
      expect(unregistered.some(acc => acc.UUID === CONNECTIVITY_UUID)).toBe(true)
    })

    it('reports the sensor offline when the WebSocket connection drops and REST is stale', async () => {
      const { createWebSocket } = require('../../src/api/websocket')
      const contactService = mockService('Leviton Cloud')
      const infoService = mockService('info')
      mockAPI.platformAccessory.mockImplementation((name: string, uuid: string) => ({
        displayName: name,
        UUID: uuid,
        context: {},
        getService: jest.fn((svc: string) => (svc === 'AccessoryInformation' ? infoService : null)),
        addService: jest.fn().mockReturnValue(contactService),
      }))

      oneDevice()
      const config = { ...validConfig, connectivitySensor: true }
      const platform = new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      const internals = platform as unknown as { lastRestReachabilityAt: number | null }
      // Older than twice the connected poll interval (2 x 120 s).
      internals.lastRestReachabilityAt = Date.now() - 300_000

      const wsConfig = createWebSocket.mock.calls[createWebSocket.mock.calls.length - 1][4]
      wsConfig.onConnectionChange(false)

      // CONTACT_NOT_DETECTED (1) is "offline"; same shared mock characteristic
      // receives both the contact-state and status-fault updates.
      expect(contactService.getCharacteristic().updateValue).toHaveBeenCalledWith(1)
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('connectivity lost'))
    })

    it('keeps the sensor online when the WebSocket drops shortly after a REST success', async () => {
      const { createWebSocket } = require('../../src/api/websocket')
      const contactService = mockService('Leviton Cloud')
      const infoService = mockService('info')
      mockAPI.platformAccessory.mockImplementation((name: string, uuid: string) => ({
        displayName: name,
        UUID: uuid,
        context: {},
        getService: jest.fn((svc: string) => (svc === 'AccessoryInformation' ? infoService : null)),
        addService: jest.fn().mockReturnValue(contactService),
      }))

      oneDevice()
      const config = { ...validConfig, connectivitySensor: true }
      const platform = new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      const internals = platform as unknown as { lastRestReachabilityAt: number | null }
      // Within twice the connected poll interval, as after a normal 120 s poll.
      internals.lastRestReachabilityAt = Date.now() - 120_000

      const wsConfig = createWebSocket.mock.calls[createWebSocket.mock.calls.length - 1][4]
      wsConfig.onConnectionChange(false)

      // CONTACT_NOT_DETECTED (1) is "offline"; same shared mock characteristic
      // receives both the contact-state and status-fault updates.
      expect(contactService.getCharacteristic().updateValue).not.toHaveBeenCalledWith(1)
      expect(mockLog).not.toHaveBeenCalledWith(expect.stringContaining('connectivity lost'))
    })

    it('keeps the sensor online when polling succeeds while WebSocket is down', async () => {
      const { createWebSocket } = require('../../src/api/websocket')
      const contactService = mockService('Leviton Cloud')
      const infoService = mockService('info')
      mockAPI.platformAccessory.mockImplementation((name: string, uuid: string) => ({
        displayName: name,
        UUID: uuid,
        context: {},
        getService: jest.fn((svc: string) => (svc === 'AccessoryInformation' ? infoService : null)),
        addService: jest.fn().mockReturnValue(contactService),
      }))

      oneDevice()
      mockClient.getDeviceStatus.mockResolvedValue({
        power: 'ON',
        brightness: 50,
        minLevel: 1,
        maxLevel: 100,
      })

      const config = { ...validConfig, connectivitySensor: true }
      const platform = new LevitonDecoraSmartPlatform(mockLog, config, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      const wsConfig = createWebSocket.mock.calls[createWebSocket.mock.calls.length - 1][4]
      wsConfig.onConnectionChange(false)

      const internals = platform as unknown as {
        pollDevices: () => Promise<void>
      }
      await internals.pollDevices()

      expect(contactService.getCharacteristic().updateValue).toHaveBeenLastCalledWith(0)
    })

    it('refreshes REST connectivity via permissions when there are no poll targets', async () => {
      mockClient.getDevices.mockResolvedValue([])
      mockClient.getResidentialPermissions.mockClear()

      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      const internals = platform as unknown as {
        pollDevices: () => Promise<void>
        currentLoginResponse: { id: string; userId: string; ttl: number } | null
        residenceId: string | null
        accessories: unknown[]
      }
      internals.currentLoginResponse = { id: 'token-123', userId: 'user-123', ttl: 3600 }
      internals.residenceId = 'residence-123'
      internals.accessories = []

      mockClient.getResidentialPermissions.mockClear()
      await internals.pollDevices()

      expect(mockClient.getResidentialPermissions).toHaveBeenCalledWith('user-123', 'token-123')
    })
  })

  describe('multi-account discovery', () => {
    it('continues discovery when one residential account fetch fails', async () => {
      mockClient.getResidentialPermissions.mockResolvedValue([
        { residentialAccountId: 'account-fail' },
        { residentialAccountId: 'account-ok' },
      ])
      mockClient.getResidentialAccount
        .mockRejectedValueOnce(new Error('account unavailable'))
        .mockResolvedValueOnce({ id: 'res-obj-ok', primaryResidenceId: 'residence-ok' })
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-2', name: 'Kitchen Light', model: 'DW6HD', serial: 'DEF456' },
      ])

      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      expect(mockClient.getResidentialAccount).toHaveBeenCalledTimes(2)
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('Platform ready'))
    })
  })

  describe('diagnostics', () => {
    const healthyStatus = {
      circuitBreaker: { state: 'CLOSED' },
      rateLimiter: { remaining: 300 },
      cache: { size: 0, hits: 0, misses: 0 },
    }
    const openStatus = {
      circuitBreaker: { state: 'OPEN' },
      rateLimiter: { remaining: 300 },
      cache: { size: 0, hits: 0, misses: 0 },
    }

    const healthLines = () =>
      mockLog.mock.calls.filter(
        (call: unknown[]) => typeof call[0] === 'string' && (call[0]).startsWith('Health:'),
      )

    it('emits no diagnostics output when diagnosticsInterval is 0 (default)', async () => {
      mockClient.getDevices.mockResolvedValue([
        { id: 'dev-1', name: 'Living Room Light', model: 'DW6HD', serial: 'ABC123' },
      ])

      new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      await mockAPI.emit('didFinishLaunching')

      expect(
        mockLog.mock.calls.some(
          (call: unknown[]) => typeof call[0] === 'string' && (call[0]).includes('Diagnostics start'),
        ),
      ).toBe(false)
      expect(healthLines().length).toBe(0)
    })

    it('emits a start snapshot and periodic heartbeats when enabled', () => {
      jest.useFakeTimers()
      mockClient.getStatus.mockReturnValue(healthyStatus)

      const platform = new LevitonDecoraSmartPlatform(
        mockLog,
        { ...validConfig, diagnosticsInterval: 60 },
        mockAPI,
      )
      const internals = platform as unknown as {
        residenceId: string | null
        startDiagnostics: () => void
        cleanup: () => void
      }
      internals.residenceId = 'residence-123'
      internals.startDiagnostics()

      expect(
        mockLog.mock.calls.some(
          (call: unknown[]) => typeof call[0] === 'string' && (call[0]).includes('Diagnostics start'),
        ),
      ).toBe(true)

      mockLog.mockClear()
      jest.advanceTimersByTime(60000)
      expect(healthLines().length).toBe(1)

      jest.advanceTimersByTime(60000)
      expect(healthLines().length).toBe(2)

      internals.cleanup()
      jest.useRealTimers()
    })

    it('does not append JSON to diagnostics lines when structuredLogs is false', () => {
      mockClient.getStatus.mockReturnValue(healthyStatus)

      const platform = new LevitonDecoraSmartPlatform(
        mockLog,
        { ...validConfig, diagnosticsInterval: 60, structuredLogs: false },
        mockAPI,
      )
      const internals = platform as unknown as {
        residenceId: string | null
        startDiagnostics: () => void
        cleanup: () => void
      }
      internals.residenceId = 'residence-123'
      internals.startDiagnostics()

      const startLine = mockLog.mock.calls.find(
        (call: unknown[]) =>
          typeof call[0] === 'string' && (call[0]).includes('Diagnostics start'),
      )?.[0] as string | undefined

      expect(startLine).toBeDefined()
      expect(startLine).toMatch(/^Diagnostics start:/)
      expect(startLine).not.toContain('"msg"')
      expect(startLine).not.toContain('"devices"')

      internals.cleanup()
    })

    it('emits a cumulative stop snapshot and clears the timer on cleanup', () => {
      mockClient.getStatus.mockReturnValue(healthyStatus)

      const platform = new LevitonDecoraSmartPlatform(
        mockLog,
        { ...validConfig, diagnosticsInterval: 60 },
        mockAPI,
      )
      const internals = platform as unknown as {
        residenceId: string | null
        startDiagnostics: () => void
        cleanup: () => void
        diagnosticsTimer: ReturnType<typeof setInterval> | null
      }
      internals.residenceId = 'residence-123'
      internals.startDiagnostics()

      mockLog.mockClear()
      internals.cleanup()

      expect(
        mockLog.mock.calls.some(
          (call: unknown[]) => typeof call[0] === 'string' && (call[0]).includes('Diagnostics stop'),
        ),
      ).toBe(true)
      expect(internals.diagnosticsTimer).toBeNull()
    })

    it('logs one warning when health flips to degraded and does not repeat it', () => {
      jest.useFakeTimers()
      mockClient.getStatus.mockReturnValue(healthyStatus)

      const info = jest.fn()
      const warn = jest.fn()
      const hbLog = Object.assign(jest.fn(), {
        info,
        warn,
        error: jest.fn(),
        debug: jest.fn(),
      })

      const platform = new LevitonDecoraSmartPlatform(
        hbLog,
        { ...validConfig, diagnosticsInterval: 60 },
        mockAPI,
      )
      const internals = platform as unknown as {
        residenceId: string | null
        startDiagnostics: () => void
        cleanup: () => void
      }
      internals.residenceId = 'residence-123'
      internals.startDiagnostics()

      const healthLines = (log: jest.Mock) =>
        log.mock.calls.filter(
          (call: unknown[]) => typeof call[0] === 'string' && (call[0]).startsWith('Health:'),
        )

      // The breaker trips between heartbeats.
      info.mockClear()
      warn.mockClear()
      mockClient.getStatus.mockReturnValue(openStatus)
      jest.advanceTimersByTime(60000)

      const warnings = healthLines(warn)
      expect(warnings).toHaveLength(1)
      expect(warnings[0][0]).toContain('degraded [circuitBreakerOpen]')
      expect(warnings[0][0]).not.toContain('Health degraded')
      expect(healthLines(info)).toHaveLength(0)

      // Still degraded: one info line, no second warning.
      info.mockClear()
      warn.mockClear()
      jest.advanceTimersByTime(60000)
      expect(warn).not.toHaveBeenCalled()
      expect(healthLines(info)).toHaveLength(1)

      // Recovery is the normal info heartbeat, still one line.
      mockClient.getStatus.mockReturnValue(healthyStatus)
      info.mockClear()
      warn.mockClear()
      jest.advanceTimersByTime(60000)
      expect(warn).not.toHaveBeenCalled()
      const recovered = healthLines(info)
      expect(recovered).toHaveLength(1)
      expect(recovered[0][0]).toContain('Health: healthy')

      internals.cleanup()
      jest.useRealTimers()
    })

    it('counts commandsSent for HomeKit writes and externalChanges for external updates', async () => {
      mockClient.getStatus.mockReturnValue(healthyStatus)
      const device = { id: 'dev-1', name: 'Test Light', model: 'DW6HD', serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])

      const platform = new LevitonDecoraSmartPlatform(
        mockLog,
        { ...validConfig, diagnosticsInterval: 60 },
        mockAPI,
      )
      const accessory = mockAccessory(device)
      platform.configureAccessory(accessory)

      await mockAPI.emit('didFinishLaunching')

      const internals = platform as unknown as {
        handleWebSocketUpdate: (payload: { id: string; power: string }) => void
        buildDiagnosticsReaders: () => unknown
        diagnostics: { snapshot: (msg: string, readers: unknown) => { activity: { commandsSent: number; externalChanges: number } } }
        cleanup: () => void
      }

      // External (non-HomeKit) state change.
      internals.handleWebSocketUpdate({ id: 'dev-1', power: 'ON' })

      // HomeKit-originated write.
      const onChar = accessory.getService().getCharacteristic()
      const setHandler = onChar.on.mock.calls.find((call: [string, unknown]) => call[0] === 'set')?.[1] as
        | ((value: boolean, callback: () => void) => Promise<void>)
        | undefined
      expect(setHandler).toBeDefined()
      await setHandler!(true, jest.fn())

      const snap = internals.diagnostics.snapshot('test', internals.buildDiagnosticsReaders())
      expect(snap.activity.commandsSent).toBe(1)
      expect(snap.activity.externalChanges).toBe(1)

      internals.cleanup()
    })

    it('keeps reasons as an array in structured log output', () => {
      mockClient.getStatus.mockReturnValue(openStatus)

      const platform = new LevitonDecoraSmartPlatform(
        mockLog,
        { ...validConfig, diagnosticsInterval: 60, structuredLogs: true },
        mockAPI,
      )
      const internals = platform as unknown as {
        residenceId: string | null
        startDiagnostics: () => void
        cleanup: () => void
      }
      internals.residenceId = 'residence-123'
      internals.startDiagnostics()

      const startEntry = mockLog.mock.calls
        .map((call: unknown[]) => call[0])
        .filter((arg: unknown): arg is string => typeof arg === 'string')
        .map((str: string) => {
          try {
            return JSON.parse(str) as Record<string, unknown>
          } catch {
            return null
          }
        })
        .find((obj: Record<string, unknown> | null) => obj?.msg === 'diagnostics.start')

      expect(startEntry).toBeTruthy()
      expect(Array.isArray(startEntry!.reasons)).toBe(true)
      expect(startEntry!.reasons).toContain('circuitBreakerOpen')

      internals.cleanup()
    })

    it('does not throw when a diagnostics reader fails during a heartbeat', () => {
      jest.useFakeTimers()
      mockClient.getStatus.mockReturnValue(healthyStatus)

      const platform = new LevitonDecoraSmartPlatform(
        mockLog,
        { ...validConfig, diagnosticsInterval: 60 },
        mockAPI,
      )
      const internals = platform as unknown as {
        residenceId: string | null
        startDiagnostics: () => void
        cleanup: () => void
      }
      internals.residenceId = 'residence-123'
      internals.startDiagnostics()

      // A reader throwing mid-heartbeat must never escape the timer callback.
      mockClient.getStatus.mockImplementation(() => {
        throw new Error('status unavailable')
      })
      expect(() => jest.advanceTimersByTime(60000)).not.toThrow()

      internals.cleanup()
      jest.useRealTimers()
    })
  })
})

describe('Service setup for all device types', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    setupMocks()
  })

  describe('Dimmer service setup', () => {
    DIMMER_MODELS.forEach(model => {
      it(`should setup Lightbulb service with On and Brightness characteristics for ${model}`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Dimmer', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        const service = accessory.getService()
        expect(service.getCharacteristic).toHaveBeenCalledWith('On')
        expect(service.getCharacteristic).toHaveBeenCalledWith('Brightness')
        expect(mockClient.getDeviceStatus).not.toHaveBeenCalled() // state comes from the device list
      })
    })
  })

  describe('Motion dimmer service setup', () => {
    MOTION_DIMMER_MODELS.forEach(model => {
      it(`should setup Lightbulb and MotionSensor services for ${model}`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Motion Dimmer', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        expect(accessory.getService).toHaveBeenCalledWith('Lightbulb')
        expect(accessory.getService).toHaveBeenCalledWith('MotionSensor')
      })
    })
  })

  describe('Fan service setup', () => {
    it.each(FAN_MODELS)('should setup Fan service with On and RotationSpeed characteristics for %s', async (fanModel) => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const device = { id: 'dev-1', name: 'Test Fan', model: fanModel, serial: 'ABC123' }
      mockClient.getDevices.mockResolvedValue([device])
      
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const accessory = mockAccessory(device)
      platform.configureAccessory(accessory)
      
      await mockAPI.emit('didFinishLaunching')
      
      const service = accessory.getService()
      expect(service.getCharacteristic).toHaveBeenCalledWith('On')
      expect(service.getCharacteristic).toHaveBeenCalledWith('RotationSpeed')
      expect(mockClient.getDeviceStatus).not.toHaveBeenCalled() // state comes from the device list
    })
  })

  describe('Outlet service setup', () => {
    OUTLET_MODELS.forEach(model => {
      it(`should setup Outlet service with On characteristic for ${model}`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Outlet', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        const service = accessory.getService()
        expect(service.getCharacteristic).toHaveBeenCalledWith('On')
        expect(mockClient.getDeviceStatus).not.toHaveBeenCalled() // state comes from the device list
      })
    })
  })

  describe('Switch service setup', () => {
    SWITCH_MODELS.forEach(model => {
      it(`should setup Switch service with On characteristic for ${model}`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Switch', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        const service = accessory.getService()
        expect(service.getCharacteristic).toHaveBeenCalledWith('On')
        expect(mockClient.getDeviceStatus).not.toHaveBeenCalled() // state comes from the device list
      })
    })
  })
})

describe('Characteristic handlers for all device types', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  // A read handler that asked Leviton made Homebridge slow, so state is pushed
  // with updateValue() from the WebSocket and polls, and a read never sends a
  // request. The handler only decides whether the pushed value is still current.
  describe('Get handlers answer from memory (push-based state via WebSocket + polling)', () => {
    /** Calls the last get handler and returns what it answered before returning. */
    const readAtOnce = (characteristic: MockCharacteristic): unknown[] | undefined => {
      const handler = characteristic.on.mock.calls.filter((call: [string, unknown]) => call[0] === 'get').at(-1)?.[1] as
        | ((callback: jest.Mock) => void)
        | undefined
      const callback = jest.fn()
      handler?.(callback)
      return callback.mock.calls[0] as unknown[] | undefined
    }

    ALL_CONTROLLABLE_MODELS.forEach(model => {
      it(`should answer a power read for ${model} without a request (value set via updateValue)`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        // The device list carries the state that setup shows.
        const device = { id: 'dev-1', name: 'Test Device', model, serial: 'ABC123', power: 'ON', brightness: 50 }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        const onChar = mockCharacteristic()
        const service = mockService()
        service.getCharacteristic = jest.fn((type: string) => (type === 'On' ? onChar : mockCharacteristic()))
        accessory.getService = jest.fn(() => service)
        platform.configureAccessory(accessory)
        expect(readAtOnce(onChar)).toEqual([expect.any(Error)]) // Leviton has not reported it yet
        
        await mockAPI.emit('didFinishLaunching')
        onChar.value = true

        expect(readAtOnce(onChar)).toEqual([null, true])
        expect(mockClient.getDeviceStatus).not.toHaveBeenCalled()
      })
    })

    ;[...ALL_DIMMER_MODELS, ...FAN_MODELS].forEach(model => {
      it(`should answer a brightness read for ${model} without a request (value set via updateValue)`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        // The device list carries the state that setup shows.
        const device = { id: 'dev-1', name: 'Test Device', model, serial: 'ABC123', power: 'ON', brightness: 75, minLevel: 1, maxLevel: 100 }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        const levelChar = mockCharacteristic()
        const levelType = FAN_MODELS.includes(model) ? 'RotationSpeed' : 'Brightness'
        const service = mockService()
        service.getCharacteristic = jest.fn((type: string) => (type === levelType ? levelChar : mockCharacteristic()))
        accessory.getService = jest.fn(() => service)
        platform.configureAccessory(accessory)
        expect(readAtOnce(levelChar)).toEqual([expect.any(Error)]) // Leviton has not reported it yet
        
        await mockAPI.emit('didFinishLaunching')
        levelChar.value = 75

        expect(readAtOnce(levelChar)).toEqual([null, 75])
        // The initial value comes from the device list, with no status request
        expect(mockClient.getDeviceStatus).not.toHaveBeenCalled()
      })
    })
  })

  describe('Power setter for all device types', () => {
    ALL_CONTROLLABLE_MODELS.forEach(model => {
      it(`should set power state for ${model}`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Device', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        
        await mockAPI.emit('didFinishLaunching')
        
        const service = accessory.getService()
        const onChar = service.getCharacteristic()
        const setHandler = onChar.on.mock.calls.find((call: [string, unknown]) => call[0] === 'set')?.[1] as
          | ((value: boolean, callback: () => void) => Promise<void>)
          | undefined
        expect(setHandler).toBeDefined()

        const callback = jest.fn()
        await setHandler!(true, callback)

        expect(mockClient.setDeviceState).toHaveBeenCalledWith(
          device.id,
          'test-token',
          { power: 'ON' },
          { signal: expect.any(AbortSignal), canRetry: expect.any(Function), attemptTimeoutMs: 2500, maxAttempts: 5, onAttempt: expect.any(Function) },
        )
        expect(callback).toHaveBeenCalledWith()
      })
    })
  })

  describe('Brightness setter for dimmers and fan', () => {
    const modelsWithBrightness = [...ALL_DIMMER_MODELS, ...FAN_MODELS]
    
    modelsWithBrightness.forEach(model => {
      it(`should set brightness for ${model}`, async () => {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const device = { id: 'dev-1', name: 'Test Device', model, serial: 'ABC123' }
        mockClient.getDevices.mockResolvedValue([device])
        
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const accessory = mockAccessory(device)
        platform.configureAccessory(accessory)
        // One mock characteristic stands in for every service; forget the
        // handlers configureAccessory attached so only discovery's are counted.
        accessory.getService().getCharacteristic().on.mockClear()
        
        await mockAPI.emit('didFinishLaunching')
        
        const service = accessory.getService()
        const brightnessChar = service.getCharacteristic()
        const setHandlers = brightnessChar.on.mock.calls.filter((call: [string, unknown]) => call[0] === 'set')
        expect(setHandlers).toHaveLength(2)
        const brightnessSetHandler = setHandlers[1][1] as (value: number, callback: () => void) => Promise<void>

        const callback = jest.fn()
        await brightnessSetHandler(75, callback)

        expect(mockClient.setDeviceState).toHaveBeenCalledWith(
          device.id,
          'test-token',
          { brightness: 75 },
          { signal: expect.any(AbortSignal), canRetry: expect.any(Function), attemptTimeoutMs: 2500, maxAttempts: 5, onAttempt: expect.any(Function) },
        )
        expect(callback).toHaveBeenCalledWith()
      })
    })
  })
})

describe('Motion sensor functionality', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('should initialize motion sensor with occupancy state from status', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    mockClient.getDeviceStatus.mockResolvedValue({
      power: 'ON',
      brightness: 50,
      occupancy: true,
      motion: false,
    })
    const device = { id: 'dev-1', name: 'Motion Dimmer', model: 'D2MSD', serial: 'ABC123' }
    mockClient.getDevices.mockResolvedValue([device])
    
    const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
    const accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    
    await mockAPI.emit('didFinishLaunching')
    
    // Platform calls getService('MotionSensor') first, then addService if not found
    expect(accessory.getService).toHaveBeenCalledWith('MotionSensor')
  })

  it('should handle motion detection from occupancy field', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    mockClient.getDeviceStatus.mockResolvedValue({
      power: 'ON',
      brightness: 50,
      occupancy: true,
    })
    const device = { id: 'dev-1', name: 'Motion Dimmer', model: 'D2MSD', serial: 'ABC123' }
    mockClient.getDevices.mockResolvedValue([device])
    
    const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
    const accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    
    await mockAPI.emit('didFinishLaunching')
    
    const motionService = accessory.getService('MotionSensor', 'Motion Dimmer Motion')
    expect(motionService).toBeDefined()
  })

  it('should handle motion detection from motion field', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    mockClient.getDeviceStatus.mockResolvedValue({
      power: 'ON',
      brightness: 50,
      motion: true,
    })
    const device = { id: 'dev-1', name: 'Motion Dimmer', model: 'D2MSD', serial: 'ABC123' }
    mockClient.getDevices.mockResolvedValue([device])
    
    const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
    const accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    
    await mockAPI.emit('didFinishLaunching')
    
    const motionService = accessory.getService('MotionSensor', 'Motion Dimmer Motion')
    expect(motionService).toBeDefined()
  })
})

describe('WebSocket update handling for all device types', () => {
  let platform: LevitonDecoraSmartPlatform

  const createAccessoryWithService = (device: { id: string; name: string; model: string; serial: string }, serviceType: string) => {
    const accessory = mockAccessory(device)
    const service = mockService()
    const characteristic = mockCharacteristic()
    
    accessory.getService = jest.fn((type: string) => {
      if (type === serviceType || type === 'AccessoryInformation') {
        return service
      }
      return null
    })
    
    service.getCharacteristic = jest.fn(() => characteristic)
    
    return { accessory, service, characteristic }
  }

  beforeEach(() => {
    jest.clearAllMocks()
    const mocks = setupMocks()
    platform = new LevitonDecoraSmartPlatform(mocks.mockLog, validConfig, mocks.mockAPI)
  })

  describe('Power updates via WebSocket', () => {
    ALL_CONTROLLABLE_MODELS.forEach(model => {
      it(`should update power state for ${model} via WebSocket`, () => {
        const device = { id: 'dev-1', name: 'Test Device', model, serial: 'ABC123' }
        const serviceType = FAN_MODELS.includes(model) ? 'Fan' : 
                           OUTLET_MODELS.includes(model) ? 'Outlet' :
                           SWITCH_MODELS.includes(model) ? 'Switch' : 'Lightbulb'
        
        const { accessory, characteristic } = createAccessoryWithService(device, serviceType)
        
        // Add accessory to platform
        const platformAccessories = (platform as unknown as { accessories: unknown[] }).accessories
        platformAccessories.push(accessory)
        
        // Call handleWebSocketUpdate with proper binding
        const handleUpdate = (platform as unknown as { handleWebSocketUpdate: (payload: { id: string; power: string }) => void }).handleWebSocketUpdate.bind(platform)
        handleUpdate({ id: device.id, power: 'ON' })
        
        expect(characteristic.updateValue).toHaveBeenCalledWith(true)
      })
    })
  })

  describe('Brightness updates via WebSocket', () => {
    const modelsWithBrightness = [...ALL_DIMMER_MODELS, ...FAN_MODELS]
    
    modelsWithBrightness.forEach(model => {
      it(`should update brightness for ${model} via WebSocket`, () => {
        const device = { id: 'dev-1', name: 'Test Device', model, serial: 'ABC123' }
        const serviceType = FAN_MODELS.includes(model) ? 'Fan' : 'Lightbulb'
        
        const { accessory, characteristic } = createAccessoryWithService(device, serviceType)
        characteristic.value = 50
        
        // Add accessory to platform
        const platformAccessories = (platform as unknown as { accessories: unknown[] }).accessories
        platformAccessories.push(accessory)
        
        // Call handleWebSocketUpdate with proper binding
        const handleUpdate = (platform as unknown as { handleWebSocketUpdate: (payload: { id: string; brightness: number }) => void }).handleWebSocketUpdate.bind(platform)
        handleUpdate({ id: device.id, brightness: 75 })
        
        expect(characteristic.updateValue).toHaveBeenCalledWith(75)
      })
    })
  })

  describe('Power updates for switches/outlets with brightness in payload', () => {
    const switchOutletModels = [...SWITCH_MODELS, ...OUTLET_MODELS]
    
    switchOutletModels.forEach(model => {
      it(`should still update power for ${model} when brightness is also in payload`, () => {
        const device = { id: 'dev-1', name: 'Test Device', model, serial: 'ABC123' }
        const serviceType = OUTLET_MODELS.includes(model) ? 'Outlet' : 'Switch'
        
        const { accessory, characteristic } = createAccessoryWithService(device, serviceType)
        characteristic.value = false
        
        // Add accessory to platform
        const platformAccessories = (platform as unknown as { accessories: unknown[] }).accessories
        platformAccessories.push(accessory)
        
        // Send update with BOTH brightness and power — brightness should be ignored for switches,
        // but power update must NOT be dropped (regression test for early-return bug)
        const handleUpdate = (platform as unknown as { handleWebSocketUpdate: (payload: { id: string; power: string; brightness: number }) => void }).handleWebSocketUpdate.bind(platform)
        handleUpdate({ id: device.id, power: 'ON', brightness: 50 })
        
        // Power should have been updated despite brightness being in the payload
        expect(characteristic.updateValue).toHaveBeenCalledWith(true)
      })
    })
  })

  describe('Motion updates via WebSocket for D2MSD', () => {
    it('should update motion sensor state via WebSocket', () => {
      const device = { id: 'dev-1', name: 'Motion Dimmer', model: 'D2MSD', serial: 'ABC123' }
      const { accessory } = createAccessoryWithService(device, 'Lightbulb')
      
      const motionService = mockService()
      const motionChar = mockCharacteristic()
      motionService.getCharacteristic = jest.fn(() => motionChar)
      accessory.getService = jest.fn((type: string) => {
        if (type === 'Lightbulb' || type === 'AccessoryInformation') {
          return mockService()
        }
        if (type === 'MotionSensor') {
          return motionService
        }
        return null
      })
      
      // Add accessory to platform
      const platformAccessories = (platform as unknown as { accessories: unknown[] }).accessories
      platformAccessories.push(accessory)
      
      // Call handleWebSocketUpdate with proper binding
      const handleUpdate = (platform as unknown as { handleWebSocketUpdate: (payload: { id: string; motion: boolean }) => void }).handleWebSocketUpdate.bind(platform)
      handleUpdate({ id: device.id, motion: true })
      
      expect(motionChar.updateValue).toHaveBeenCalledWith(true)
    })

    it('should update motion sensor state from occupancy field', () => {
      const device = { id: 'dev-1', name: 'Motion Dimmer', model: 'D2MSD', serial: 'ABC123' }
      const { accessory } = createAccessoryWithService(device, 'Lightbulb')
      
      const motionService = mockService()
      const motionChar = mockCharacteristic()
      motionService.getCharacteristic = jest.fn(() => motionChar)
      accessory.getService = jest.fn((type: string) => {
        if (type === 'Lightbulb' || type === 'AccessoryInformation') {
          return mockService()
        }
        if (type === 'MotionSensor') {
          return motionService
        }
        return null
      })
      
      // Add accessory to platform
      const platformAccessories = (platform as unknown as { accessories: unknown[] }).accessories
      platformAccessories.push(accessory)
      
      // Call handleWebSocketUpdate with proper binding
      const handleUpdate = (platform as unknown as { handleWebSocketUpdate: (payload: { id: string; occupancy: boolean }) => void }).handleWebSocketUpdate.bind(platform)
      handleUpdate({ id: device.id, occupancy: true })
      
      expect(motionChar.updateValue).toHaveBeenCalledWith(true)
    })
  })
})

describe('registerPlatform', () => {
  it('should register the platform with Homebridge', () => {
    const mockHomebridge = {
      hap: {
        Service: {},
        Characteristic: {},
        uuid: { generate: jest.fn() },
      },
      registerPlatform: jest.fn(),
    }
    
    registerPlatform(mockHomebridge as unknown as HomebridgeAPI)
    
    // Three arguments exactly: Homebridge's registerPlatform has no fourth
    // parameter, so passing one was silently dropped.
    expect(mockHomebridge.registerPlatform).toHaveBeenCalledWith(
      'homebridge-myleviton',
      'MyLevitonDecoraSmart',
      LevitonDecoraSmartPlatform,
    )
  })
})

describe('Device model constants', () => {
  it('should have correct dimmer models', () => {
    expect(DIMMER_MODELS).toEqual(['DWVAA', 'DW1KD', 'DW6HD', 'D26HD', 'D23LP', 'DW3HL', 'D2ELV', 'D2710', 'DN6HD'])
    expect(DIMMER_MODELS.length).toBe(9)
  })

  it('should have correct motion dimmer models', () => {
    expect(MOTION_DIMMER_MODELS).toEqual(['D2MSD'])
    expect(MOTION_DIMMER_MODELS.length).toBe(1)
  })

  it('should have correct outlet models', () => {
    expect(OUTLET_MODELS).toEqual(['DW15R', 'DW15A', 'DW15P', 'D215P', 'D215O'])
    expect(OUTLET_MODELS.length).toBe(5)
  })

  it('should have correct switch models', () => {
    expect(SWITCH_MODELS).toEqual(['DW15S', 'D215S', 'D315S'])
    expect(SWITCH_MODELS.length).toBe(3)
  })

  it('should have correct controller models', () => {
    expect(CONTROLLER_MODELS).toEqual(['DW4BC'])
    expect(CONTROLLER_MODELS.length).toBe(1)
  })

  it('should have correct fan models', () => {
    expect(FAN_MODELS).toEqual(['DW4SF', 'D24SF'])
  })
})

describe('Latency logging', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('should include latency in power setter log message', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    mockClient.setDeviceState.mockImplementation(() =>
      new Promise(resolve => setTimeout(() => resolve({}), 50)),
    )
    const device = { id: 'dev-1', name: 'Test Light', model: 'DW6HD', serial: 'ABC123' }
    mockClient.getDevices.mockResolvedValue([device])
    
    const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
    const accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    
    await mockAPI.emit('didFinishLaunching')
    
    const onChar = accessory.getService().getCharacteristic()
    const setHandler = onChar.on.mock.calls.find((call: [string, unknown]) => call[0] === 'set')?.[1] as
      | ((value: boolean, callback: () => void) => Promise<void>)
      | undefined
    expect(setHandler).toBeDefined()

    await setHandler!(true, jest.fn())

    expect(mockLog).toHaveBeenCalledWith(
      expect.stringMatching(/^Test Light: ON \(HomeKit \| \d+ms\)$/),
    )
  })

  it('should include latency in brightness setter log message', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    mockClient.setDeviceState.mockImplementation(() =>
      new Promise(resolve => setTimeout(() => resolve({}), 50)),
    )
    const device = { id: 'dev-1', name: 'Test Dimmer', model: 'DW6HD', serial: 'ABC123' }
    mockClient.getDevices.mockResolvedValue([device])
    
    const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
    const accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    // The shared mock characteristic also saw configureAccessory's handlers; count only discovery's.
    accessory.getService().getCharacteristic().on.mockClear()
    
    await mockAPI.emit('didFinishLaunching')
    
    const onChar = accessory.getService().getCharacteristic()
    const setHandlers = onChar.on.mock.calls.filter((call: [string, unknown]) => call[0] === 'set')

    expect(setHandlers).toHaveLength(2)
    const brightnessHandler = setHandlers[1][1] as (value: number, callback: () => void) => Promise<void>

    await brightnessHandler(75, jest.fn())

    expect(mockLog).toHaveBeenCalledWith(
      expect.stringMatching(/^Test Dimmer: 75% \(HomeKit \| \d+ms\)$/),
    )
  })

  it('should output structured JSON with duration when structuredLogs enabled', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    const structuredConfig: LevitonConfig = {
      ...validConfig,
      structuredLogs: true,
    }
    
    const device = { id: 'dev-123', name: 'JSON Test', model: 'DW6HD', serial: 'ABC123' }
    mockClient.getDevices.mockResolvedValue([device])
    
    const platform = new LevitonDecoraSmartPlatform(mockLog, structuredConfig, mockAPI)
    const accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    
    await mockAPI.emit('didFinishLaunching')
    
    const onChar = accessory.getService().getCharacteristic()
    const setHandler = onChar.on.mock.calls.find((call: [string, unknown]) => call[0] === 'set')?.[1] as
      | ((value: boolean, callback: () => void) => Promise<void>)
      | undefined
    expect(setHandler).toBeDefined()

    await setHandler!(true, jest.fn())

    const jsonLogCall = mockLog.mock.calls.find((call: string[]) => {
      try {
        const parsed = JSON.parse(call[0] ?? '')
        return parsed.deviceId && parsed.operation && parsed.duration !== undefined
      } catch {
        return false
      }
    })

    expect(jsonLogCall).toBeDefined()
    const parsed = JSON.parse(jsonLogCall![0])
    expect(parsed).toMatchObject({
      level: 'info',
      deviceId: 'dev-123',
      operation: 'setPower',
      duration: expect.any(Number),
    })
    expect(parsed.message).toContain('JSON Test: ON')
  })

  it('should measure actual latency including token refresh', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    mockClient.login.mockImplementation(() =>
      new Promise(resolve => setTimeout(() => resolve({ id: 'new-token', userId: 'user-123' }), 30)),
    )
    mockClient.setDeviceState.mockImplementation(() =>
      new Promise(resolve => setTimeout(() => resolve({}), 60)),
    )
    const device = { id: 'dev-1', name: 'Latency Test', model: 'DW15S', serial: 'ABC123' }
    mockClient.getDevices.mockResolvedValue([device])
    
    const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
    const accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    
    await mockAPI.emit('didFinishLaunching')
    
    const onChar = accessory.getService().getCharacteristic()
    const setHandler = onChar.on.mock.calls.find((call: [string, unknown]) => call[0] === 'set')?.[1] as
      | ((value: boolean, callback: () => void) => Promise<void>)
      | undefined
    expect(setHandler).toBeDefined()

    const startTime = Date.now()
    await setHandler!(false, jest.fn())
    const elapsed = Date.now() - startTime

    const latencyLogCall = mockLog.mock.calls.find((call: string[]) =>
      call[0]?.startsWith('Latency Test: OFF (HomeKit | '),
    )
    const match = latencyLogCall?.[0].match(/\(HomeKit \| (\d+)ms\)/)
    expect(match).toBeTruthy()
    const reportedLatency = parseInt(match![1], 10)
    // The mocked write takes ~60ms; assert with margin on both sides so
    // timer/clock granularity can't make this race at the boundary, while
    // still proving the reported latency reflects the real elapsed time.
    expect(reportedLatency).toBeGreaterThanOrEqual(40)
    expect(reportedLatency).toBeLessThanOrEqual(elapsed + 50)
  })

  describe('polling reliability', () => {
    it('should skip overlapping poll cycles when previous cycle is still running', async () => {
      jest.useFakeTimers()
      const { mockLog, mockAPI } = setupMocks()
      const platform = new LevitonDecoraSmartPlatform(
        mockLog,
        { ...validConfig, pollInterval: 10 },
        mockAPI,
      )

      let resolvePoll: (() => void) | undefined
      const pollPromise = new Promise<void>(resolve => {
        resolvePoll = resolve
      })

      const internals = platform as unknown as {
        residenceId: string | null
        pollDevices: jest.Mock<Promise<void>, []>
        startPolling: () => void
        cleanup: () => void
      }
      internals.residenceId = 'residence-123'
      internals.pollDevices = jest.fn().mockReturnValue(pollPromise)

      internals.startPolling()
      jest.advanceTimersByTime(10000)
      jest.advanceTimersByTime(10000)

      expect(internals.pollDevices).toHaveBeenCalledTimes(1)

      resolvePoll?.()
      await Promise.resolve()
      internals.cleanup()
      jest.useRealTimers()
    })

    it('should poll devices with bounded concurrency and continue after failures', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)

      const devices = Array.from({ length: 6 }, (_, index) => ({
        id: `dev-${index + 1}`,
        name: `Device ${index + 1}`,
        model: 'DW15S',
        serial: `SER-${index + 1}`,
      }))

      let activeRequests = 0
      let maxConcurrentRequests = 0

      mockClient.getDeviceStatus.mockImplementation((deviceId: string) => {
        activeRequests++
        maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests)

        return new Promise((resolve, reject) => {
          setTimeout(() => {
            activeRequests--
            if (deviceId === 'dev-2') {
              reject(new Error('device unavailable'))
              return
            }
            resolve({ power: 'ON', brightness: 50, minLevel: 1, maxLevel: 100 })
          }, 5)
        })
      })

      const internals = platform as unknown as {
        currentLoginResponse: { id: string; userId: string; ttl: number } | null
        residenceId: string | null
        accessories: Array<{ context: { device: { id: string; name: string } } }>
        pollDevices: () => Promise<void>
      }
      internals.currentLoginResponse = { id: 'token-123', userId: 'user-123', ttl: -1 }
      internals.residenceId = 'residence-123'
      internals.accessories = devices.map(device => ({ context: { device } }))

      await internals.pollDevices()
      expect(mockClient.getDeviceStatus).toHaveBeenCalledTimes(6)
      expect(maxConcurrentRequests).toBeLessThanOrEqual(4)
    })
  })

  describe('token handling', () => {
    it('uses a newer token another request just got, without signing in', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const internals = platform as unknown as {
        currentLoginResponse: { id: string; userId: string }
        withTokenRetry: <T>(op: (token: string) => Promise<T>, deviceId?: string) => Promise<T>
      }
      internals.currentLoginResponse = { id: 'old-token', userId: 'user-123' }
      const seen: string[] = []
      const operation = jest.fn((token: string): Promise<string> => {
        seen.push(token)
        if (token === 'old-token') {
          internals.currentLoginResponse = { id: 'new-token', userId: 'user-123' }
          return Promise.reject(new AuthenticationError('Unauthorized'))
        }
        return Promise.resolve('done')
      })

      await expect(internals.withTokenRetry(operation, 'dev-1')).resolves.toBe('done')

      expect(seen).toEqual(['old-token', 'new-token'])
      expect(mockClient.login).not.toHaveBeenCalled()
    })

    it('signs in once for a device or residence key that Leviton refuses, then blames it', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const internals = platform as unknown as {
        currentLoginResponse: { id: string; userId: string; ttl: number }
        withTokenRetry: <T>(op: (token: string) => Promise<T>, resource?: string) => Promise<T>
      }
      internals.currentLoginResponse = { id: 'test-token', userId: 'user-123', ttl: -1 }
      const refuse = jest.fn((): Promise<string> => Promise.reject(new AuthenticationError('Unauthorized')))

      for (const resource of ['dev-1', 'residence:100']) {
        mockClient.login.mockClear()
        await expect(internals.withTokenRetry(refuse, resource)).rejects.toThrow(AuthenticationError)
        expect(mockClient.login).toHaveBeenCalledTimes(1)

        // Refused again: no new sign-in.
        await expect(internals.withTokenRetry(refuse, resource)).rejects.toThrow(AuthenticationError)
        expect(mockClient.login).toHaveBeenCalledTimes(1)
      }
    })

    it('asks for a new token when the WebSocket refuses it, unless a sign-in just happened', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const internals = platform as unknown as {
        lastSignInAt: number | null
        handleWsTokenRejected: () => void
        refreshToken: () => Promise<unknown>
      }
      internals.lastSignInAt = Date.now()
      internals.handleWsTokenRejected()
      expect(mockClient.login).not.toHaveBeenCalled()

      internals.lastSignInAt = Date.now() - 10 * 60 * 1000
      internals.handleWsTokenRejected()
      await waitForCalls(mockClient.login, 1)
    })

    it('recovers from a rejection while running, through a network failure, and reconnects the WebSocket', async () => {
      jest.useFakeTimers()
      try {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
        const { createWebSocket } = require('../../src/api/websocket')
        mockClient.getDevices.mockResolvedValue([{ id: 'dev-1', name: 'Zone One', model: 'DW6HD', serial: 'SERIAL-0001' }])
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        await mockAPI.emit('didFinishLaunching')
        const socket = createWebSocket.mock.results[createWebSocket.mock.results.length - 1].value
        const internals = platform as unknown as { refreshToken: () => Promise<unknown>; signInFailure: string | null }

        mockClient.login
          .mockRejectedValueOnce(new AuthenticationError('Unauthorized: login failed'))
          .mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
          .mockResolvedValue({ id: 'test-token-2', userId: 'user-123' })
        await expect(internals.refreshToken()).rejects.toThrow('Unauthorized')
        // The WebSocket keeps its token until Leviton refuses it.
        expect(socket.pause).not.toHaveBeenCalled()

        await jest.advanceTimersByTimeAsync(60_000)
        expect(internals.signInFailure).toBe('rejected')

        await jest.advanceTimersByTimeAsync(60_000)
        expect(internals.signInFailure).toBeNull()
        expect(socket.forceReconnect).toHaveBeenCalled()
        await mockAPI.emit('shutdown')
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe('a rejected sign-in at startup', () => {
    it('keeps retrying when a retry fails on the network instead', async () => {
      jest.useFakeTimers()
      try {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
        mockClient.login
          .mockRejectedValueOnce(new AuthenticationError('Unauthorized: login failed'))
          .mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
          .mockResolvedValue({ id: 'test-token', userId: 'user-123' })
        new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)

        await mockAPI.emit('didFinishLaunching')
        await jest.advanceTimersByTimeAsync(60_000)
        expect(mockClient.login).toHaveBeenCalledTimes(2)

        await jest.advanceTimersByTimeAsync(60_000)
        expect(mockClient.login).toHaveBeenCalledTimes(3)
        expect(mockClient.getResidentialPermissions).toHaveBeenCalled()
        await mockAPI.emit('shutdown')
      } finally {
        jest.useRealTimers()
      }
    })

    it('is tried again after 1 minute, then 2, and startup runs once the password works', async () => {
      jest.useFakeTimers()
      try {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
        mockClient.login.mockRejectedValue(new AuthenticationError('Unauthorized: login failed'))
        new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)

        await mockAPI.emit('didFinishLaunching')
        expect(mockClient.login).toHaveBeenCalledTimes(1)
        expect(mockLog.mock.calls.some((call: unknown[]) => String(call[0]).includes('Leviton rejected the sign-in'))).toBe(true)

        await jest.advanceTimersByTimeAsync(60_000)
        expect(mockClient.login).toHaveBeenCalledTimes(2)

        await jest.advanceTimersByTimeAsync(60_000)
        expect(mockClient.login).toHaveBeenCalledTimes(2)

        mockClient.login.mockResolvedValue({ id: 'test-token', userId: 'user-123' })
        await jest.advanceTimersByTimeAsync(60_000)
        expect(mockClient.login).toHaveBeenCalledTimes(3)
        expect(mockClient.getResidentialPermissions).toHaveBeenCalled()
        expect(mockLog.mock.calls.some((call: unknown[]) => String(call[0]).includes('Sign-in to My Leviton works again'))).toBe(true)
        await mockAPI.emit('shutdown')
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe('status reads around trusted state', () => {
    const device = { id: 'dev-1', name: 'Zone One', model: 'DW6HD', serial: 'SERIAL-0001' }

    it('reads the device again just after the trust window when a read was dropped', async () => {
      jest.useFakeTimers()
      try {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const internals = platform as unknown as {
          recordTrustedState: (id: string, state: { power: string }) => void
          currentLoginResponse: unknown
          fetchAndApplyDeviceStatus: (d: typeof device) => Promise<void>
        }
        internals.currentLoginResponse = { id: 'test-token', userId: 'user-123' }
        // Trusted a second before the read, so the read disagrees rather than being overtaken.
        internals.recordTrustedState('dev-1', { power: 'ON' })
        await jest.advanceTimersByTimeAsync(1000)
        mockClient.getDeviceStatus.mockResolvedValue({ power: 'OFF', brightness: 50 })

        await internals.fetchAndApplyDeviceStatus(device)
        expect(mockClient.getDeviceStatus).toHaveBeenCalledTimes(1)

        await jest.advanceTimersByTimeAsync(61_500)

        expect(mockClient.getDeviceStatus).toHaveBeenCalledTimes(2)
        await mockAPI.emit('shutdown')
      } finally {
        jest.useRealTimers()
      }
    })

    it('does not count a sign-in alone as reaching the cloud', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      mockClient.login.mockResolvedValue({ id: 'test-token', userId: 'user-123', ttl: 5184000 })
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const internals = platform as unknown as {
        lastRestReachabilityAt: number | null
        refreshToken: () => Promise<unknown>
      }
      internals.lastRestReachabilityAt = 1_000

      await internals.refreshToken()

      expect(internals.lastRestReachabilityAt).toBe(1_000)
    })

    it('keeps the last known state, without an error, when a startup status has no power', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      mockClient.getDevices.mockResolvedValue([device])
      mockClient.getDeviceStatus.mockResolvedValue({ brightness: 50 })
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      platform.configureAccessory(mockAccessory(device))

      await mockAPI.emit('didFinishLaunching')

      expect(mockLog.mock.calls.some((call: unknown[]) => String(call[0]).includes('Failed to get status'))).toBe(false)
    })
  })

  describe('the token while sign-in fails', () => {
    const launchWithToken = async () => {
      const mocks = setupMocks()
      const platform = new LevitonDecoraSmartPlatform(mocks.mockLog, validConfig, mocks.mockAPI)
      await mocks.mockAPI.emit('didFinishLaunching')
      const internals = platform as unknown as {
        refreshToken: () => Promise<unknown>
        ensureValidToken: () => Promise<string>
        withTokenRetry: (operation: (token: string) => Promise<unknown>) => Promise<unknown>
        tokenExpiresAt: number | null
        signInRetryTimer: ReturnType<typeof setTimeout> | null
        lastSignInAt: number | null
        handleWsTokenRejected: () => void
      }
      mocks.mockClient.login.mockClear()
      return { ...mocks, internals }
    }

    it('keeps using a token Leviton has not refused when a sign-in fails on the network', async () => {
      const { mockAPI, mockClient, internals } = await launchWithToken()
      mockClient.login.mockRejectedValue(new Error('connect ECONNREFUSED'))

      await expect(internals.refreshToken()).rejects.toThrow('ECONNREFUSED')

      await expect(internals.ensureValidToken()).resolves.toBe('test-token')
      expect(mockClient.login).toHaveBeenCalledTimes(1)
      await mockAPI.emit('shutdown')
    })

    it('keeps sending requests with the token after Leviton rejects the password, and Leviton answers each one', async () => {
      const { mockAPI, mockClient, internals } = await launchWithToken()
      try {
        const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
        mockClient.login.mockRejectedValue(new AuthenticationError('Unauthorized: login failed'))

        await expect(internals.refreshToken()).rejects.toThrow('Unauthorized')
        await expect(internals.ensureValidToken()).resolves.toBe('test-token')

        // Leviton refuses a request: it fails, and no sign-in starts outside the retry.
        await expect(internals.withTokenRetry(() => Promise.reject(new AuthenticationError('Unauthorized')))).rejects.toThrow('Leviton rejected the sign-in')
        await expect(internals.ensureValidToken()).resolves.toBe('test-token')
        expect(mockClient.login).toHaveBeenCalledTimes(1)
      } finally {
        await mockAPI.emit('shutdown')
      }
    })

    it('uses the token until it expires when a sign-in shortly before expiry fails', async () => {
      const { mockAPI, mockClient, internals } = await launchWithToken()
      try {
        mockClient.login.mockRejectedValue(new Error('connect ECONNREFUSED'))
        internals.tokenExpiresAt = Date.now() + 60_000

        await expect(internals.ensureValidToken()).resolves.toBe('test-token')
        expect(mockClient.login).toHaveBeenCalledTimes(1)
      } finally {
        await mockAPI.emit('shutdown')
      }
    })

    it('signs in only from the retry while sign-in fails, even between retries', async () => {
      const { mockAPI, mockClient, internals } = await launchWithToken()
      try {
        mockClient.login.mockRejectedValue(new Error('connect ECONNREFUSED'))
        await expect(internals.refreshToken()).rejects.toThrow('ECONNREFUSED')
        // As when a retry is running startup: no timer is pending.
        clearTimeout(internals.signInRetryTimer ?? undefined)
        internals.signInRetryTimer = null

        await expect(internals.refreshToken()).rejects.toThrow('Could not sign in')
        expect(mockClient.login).toHaveBeenCalledTimes(1)
      } finally {
        await mockAPI.emit('shutdown')
      }
    })

    it('pauses the WebSocket when it refuses the token while sign-in fails, and reconnects after the next sign-in', async () => {
      jest.useFakeTimers()
      const { mockAPI, mockClient, internals } = await launchWithToken()
      try {
        const { createWebSocket } = require('../../src/api/websocket')
        const socket = createWebSocket.mock.results[createWebSocket.mock.results.length - 1].value
        mockClient.login.mockRejectedValue(new Error('connect ECONNREFUSED'))
        await expect(internals.refreshToken()).rejects.toThrow('ECONNREFUSED')
        internals.lastSignInAt = Date.now() - 10 * 60 * 1000

        internals.handleWsTokenRejected()
        await jest.advanceTimersByTimeAsync(0)
        expect(socket.pause).toHaveBeenCalled()

        mockClient.login.mockResolvedValue({ id: 'test-token-2', userId: 'user-123' })
        await jest.advanceTimersByTimeAsync(15_000)
        expect(socket.forceReconnect).toHaveBeenCalled()
      } finally {
        await mockAPI.emit('shutdown')
        jest.useRealTimers()
      }
    })

    it('fails at once when the token has expired and sign-in fails', async () => {
      const { mockAPI, mockClient, internals } = await launchWithToken()
      mockClient.login.mockRejectedValue(new Error('connect ECONNREFUSED'))
      internals.tokenExpiresAt = Date.now() - 1000

      await expect(internals.ensureValidToken()).rejects.toThrow('ECONNREFUSED')
      await expect(internals.ensureValidToken()).rejects.toThrow('Could not sign in')
      expect(mockClient.login).toHaveBeenCalledTimes(1)
      await mockAPI.emit('shutdown')
    })
  })

  describe('guards', () => {
    it('signs in again when Leviton refuses the token on the reachability check', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
      // No devices to poll, so each poll only checks that Leviton can be reached.
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      try {
        await mockAPI.emit('didFinishLaunching')
        const internals = platform as unknown as { pollDevices: () => Promise<void> }
        mockClient.login.mockClear()
        mockClient.getResidentialPermissions.mockClear()
        mockClient.getResidentialPermissions.mockRejectedValueOnce(new AuthenticationError('Unauthorized'))

        await internals.pollDevices()

        expect(mockClient.login).toHaveBeenCalledTimes(1)
        expect(mockClient.getResidentialPermissions).toHaveBeenCalledTimes(2)

        // Refused again, even with the new token: later polls do not sign in each time.
        mockClient.getResidentialPermissions.mockRejectedValue(new AuthenticationError('Unauthorized'))
        await internals.pollDevices()
        await internals.pollDevices()
        await internals.pollDevices()
        expect(mockClient.login).toHaveBeenCalledTimes(2)
      } finally {
        await mockAPI.emit('shutdown')
      }
    })

    it('starts no WebSocket or polling when Homebridge shuts down during discovery', async () => {
      const { mockLog, mockAPI, mockClient } = setupMocks()
      const { createWebSocket } = require('../../src/api/websocket')
      let listDevices: (devices: unknown[]) => void = () => {}
      mockClient.getDevices.mockReturnValueOnce(new Promise(resolve => { listDevices = resolve }))
      const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
      const internals = platform as unknown as { pollingInterval: ReturnType<typeof setInterval> | null }
      createWebSocket.mockClear()

      const launching = mockAPI.emit('didFinishLaunching')
      await waitForCalls(mockClient.getDevices, 1)
      await mockAPI.emit('shutdown')
      listDevices([{ id: 'dev-1', name: 'Zone One', model: 'DW6HD', serial: 'SERIAL-0001', power: 'ON', brightness: 50 }])
      await launching

      expect(createWebSocket).not.toHaveBeenCalled()
      expect(internals.pollingInterval).toBeNull()
    })
  })

  describe('a sign-in that fails without a password answer', () => {
    it('fails requests at once and signs in again after 15 seconds, then 30, up to 5 minutes', async () => {
      jest.useFakeTimers()
      try {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        await mockAPI.emit('didFinishLaunching')
        const internals = platform as unknown as {
          refreshToken: () => Promise<unknown>
          ensureValidToken: () => Promise<string>
          withTokenRetry: (operation: (token: string) => Promise<unknown>) => Promise<unknown>
        }
        const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
        mockClient.login.mockClear()
        mockClient.login.mockRejectedValue(new Error('connect ECONNREFUSED'))

        // Leviton refuses the token, and the sign-in that follows fails.
        await expect(internals.withTokenRetry(() => Promise.reject(new AuthenticationError('Unauthorized')))).rejects.toThrow('ECONNREFUSED')
        expect(mockLog.mock.calls.some((call: unknown[]) => String(call[0]).includes('Could not sign in to My Leviton'))).toBe(true)
        // Until the retry, a refused request fails at once and does not sign in.
        await expect(internals.withTokenRetry(() => Promise.reject(new AuthenticationError('Unauthorized')))).rejects.toThrow('Trying again within 15 seconds.')
        await expect(internals.refreshToken()).rejects.toThrow('Could not sign in')
        expect(mockClient.login).toHaveBeenCalledTimes(1)

        await jest.advanceTimersByTimeAsync(14_000)
        expect(mockClient.login).toHaveBeenCalledTimes(1)
        await jest.advanceTimersByTimeAsync(1_000)
        expect(mockClient.login).toHaveBeenCalledTimes(2)
        await jest.advanceTimersByTimeAsync(30_000)
        expect(mockClient.login).toHaveBeenCalledTimes(3)
        // 1, 2 and 4 minutes, then every 5.
        await jest.advanceTimersByTimeAsync((60 + 120 + 240 + 300) * 1000)
        expect(mockClient.login).toHaveBeenCalledTimes(7)
        await jest.advanceTimersByTimeAsync(299_000)
        expect(mockClient.login).toHaveBeenCalledTimes(7)

        mockClient.login.mockResolvedValue({ id: 'test-token-2', userId: 'user-123' })
        await jest.advanceTimersByTimeAsync(1_000)
        expect(mockClient.login).toHaveBeenCalledTimes(8)
        await expect(internals.ensureValidToken()).resolves.toBe('test-token-2')
        expect(mockLog.mock.calls.some((call: unknown[]) => String(call[0]).includes('Sign-in to My Leviton works again'))).toBe(true)
        await mockAPI.emit('shutdown')
      } finally {
        jest.useRealTimers()
      }
    })

    it('tries again after startup finishes when the retry comes due while startup is still running', async () => {
      jest.useFakeTimers()
      try {
        const { mockLog, mockAPI, mockClient } = setupMocks()
        const { AuthenticationError } = jest.requireActual<typeof import('../../src/errors')>('../../src/errors')
        let listDevices: (devices: unknown[]) => void = () => {}
        mockClient.getDevices.mockReturnValueOnce(new Promise(resolve => { listDevices = resolve }))
        const platform = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI)
        const internals = platform as unknown as {
          refreshToken: () => Promise<unknown>
          signInFailure: string | null
          discoveryComplete: boolean
        }
        const launching = mockAPI.emit('didFinishLaunching')
        await jest.advanceTimersByTimeAsync(0)
        expect(mockClient.getDevices).toHaveBeenCalled()

        // While discovery waits on the device list, a sign-in is refused.
        mockClient.login.mockRejectedValueOnce(new AuthenticationError('Unauthorized: login failed'))
        await expect(internals.refreshToken()).rejects.toThrow('Unauthorized')
        // The retry comes due while startup still runs.
        await jest.advanceTimersByTimeAsync(60_000)
        listDevices([])
        await launching
        expect(internals.discoveryComplete).toBe(true)
        expect(internals.signInFailure).toBe('rejected')

        await jest.advanceTimersByTimeAsync(60_000)

        expect(internals.signInFailure).toBeNull()
        await mockAPI.emit('shutdown')
      } finally {
        jest.useRealTimers()
      }
    })
  })
})

const sqlite = typeof process.getBuiltinModule === 'function'
  ? process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined
  : undefined
const describeWithSqlite = sqlite ? describe : describe.skip

describeWithSqlite('PagerDuty signals', () => {
  const { mkdtempSync, rmSync, existsSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  const { AuthenticationError } = require('../../src/errors') as typeof import('../../src/errors')
  const { PagerDutySignals } = require('../../src/pagerduty-signals') as typeof import('../../src/pagerduty-signals')
  const { CLOUD_OFFLINE_GRACE_MS } = require('../../src/platform/leviton-signals') as typeof import('../../src/platform/leviton-signals')

  const signalsConfig: LevitonConfig = { ...validConfig, pagerdutySignals: true }
  let storagePath: string
  let mocks: ReturnType<typeof setupMocks>

  /** Active flag per signal name, read through a separate connection. */
  const readActive = (): Record<string, number> => {
    const db = new sqlite!.DatabaseSync(join(storagePath, 'homebridge-pagerduty', 'signals-2026-10-24', 'signals.sqlite'))
    try {
      const rows = db.prepare('SELECT plugin, signal, active, severity FROM signals').all() as unknown as Array<{
        plugin: string
        signal: string
        active: number
        severity: string
      }>
      expect(rows.every(row => row.plugin === 'homebridge-myleviton' && row.severity === 'critical')).toBe(true)
      return Object.fromEntries(rows.map(row => [row.signal, row.active]))
    } finally {
      db.close()
    }
  }

  const launch = async (config: LevitonConfig) => {
    const platform = new LevitonDecoraSmartPlatform(mocks.mockLog, config, mocks.mockAPI)
    await mocks.mockAPI.emit('didFinishLaunching')
    return platform as unknown as {
      refreshToken: (fromRetry?: boolean) => Promise<unknown>
      signInRetryTimer: ReturnType<typeof setTimeout> | null
    }
  }

  beforeEach(() => {
    storagePath = mkdtempSync(join(tmpdir(), 'myleviton-platform-signals-'))
    mocks = setupMocks()
    mocks.mockAPI.user.storagePath.mockReturnValue(storagePath)
  })

  afterEach(async () => {
    await mocks.mockAPI.emit('shutdown')
    rmSync(storagePath, { recursive: true, force: true })
  })

  it('creates no store while the setting is off', async () => {
    await launch(validConfig)

    expect(existsSync(join(storagePath, 'homebridge-pagerduty'))).toBe(false)
    expect(mocks.mockLog).not.toHaveBeenCalledWith(expect.stringContaining('homebridge-pagerduty support is enabled'))
  })

  it('writes every signal at startup and closes the store on shutdown without clearing it', async () => {
    const closeSpy = jest.spyOn(PagerDutySignals.prototype, 'close')
    await launch(signalsConfig)

    expect(readActive()).toEqual({ 'auth-failed': 0, 'cloud-offline': 0 })
    const messages = mocks.mockLog.mock.calls.map(([message]) => String(message))
    const supportAt = messages.indexOf('homebridge-pagerduty support is enabled (cloud-offline, auth-failed)')
    const startingAt = messages.findIndex(message => message.includes('Starting My Leviton'))
    const connectingAt = messages.findIndex(message => message.includes('Connecting to My Leviton'))
    expect(supportAt).toBeGreaterThan(startingAt)
    expect(connectingAt).toBeGreaterThan(supportAt)

    await mocks.mockAPI.emit('shutdown')
    expect(closeSpy).toHaveBeenCalled()
    expect(readActive()).toEqual({ 'auth-failed': 0, 'cloud-offline': 0 })
  })

  it('turns on auth-failed, not cloud-offline, when Leviton rejects the sign-in at startup', async () => {
    mocks.mockClient.login.mockRejectedValue(new AuthenticationError('Unauthorized: Unauthorized'))
    await launch(signalsConfig)

    expect(readActive()).toEqual({ 'auth-failed': 1, 'cloud-offline': 0 })
  })

  it('turns on auth-failed when discovery is refused after a successful sign-in, and retries startup', async () => {
    mocks.mockClient.getResidentialPermissions.mockRejectedValue(new AuthenticationError('Forbidden: Forbidden'))
    await launch(signalsConfig)

    expect(mocks.mockLog).toHaveBeenCalledWith(expect.stringContaining('Trying again in'))
    expect(readActive()).toEqual({ 'auth-failed': 1, 'cloud-offline': 0 })
  })

  it('keeps auth-failed on through startup retries while discovery stays refused', async () => {
    jest.useFakeTimers()
    try {
      mocks.mockClient.getResidentialPermissions.mockRejectedValue(new AuthenticationError('Forbidden: Forbidden'))
      await launch(signalsConfig)
      expect(readActive()['auth-failed']).toBe(1)
      const writtenAt = (): number => {
        const db = new sqlite!.DatabaseSync(join(storagePath, 'homebridge-pagerduty', 'signals-2026-10-24', 'signals.sqlite'))
        try {
          const row = db.prepare("SELECT updated_at FROM signals WHERE signal = 'auth-failed'").get() as { updated_at: number }
          return row.updated_at
        } finally {
          db.close()
        }
      }
      const before = writtenAt()

      // The startup retry signs in fine and is refused again. The signal is not
      // turned off and back on in between (that would resolve and re-open the page).
      // The first startup signs in twice: the second token shows that the first
      // one was not the problem. The retry does not check that again.
      await jest.advanceTimersByTimeAsync(15_000)
      expect(mocks.mockClient.login).toHaveBeenCalledTimes(3)
      expect(readActive()['auth-failed']).toBe(1)
      expect(writtenAt()).toBe(before)

      // Once the account loads, it clears.
      mocks.mockClient.getResidentialPermissions.mockResolvedValue([{ residentialAccountId: 'account-123' }])
      await jest.advanceTimersByTimeAsync(30_000)
      expect(readActive()['auth-failed']).toBe(0)
      await mocks.mockAPI.emit('shutdown')
    } finally {
      jest.useRealTimers()
    }
  })

  it('follows a token refresh that is rejected and then accepted', async () => {
    const platform = await launch(signalsConfig)

    mocks.mockClient.login.mockRejectedValueOnce(new AuthenticationError('Unauthorized: Unauthorized'))
    await expect(platform.refreshToken()).rejects.toThrow('Unauthorized')
    expect(readActive()['auth-failed']).toBe(1)
    // While the retry is pending, nothing else signs in.
    await expect(platform.refreshToken()).rejects.toThrow('Leviton rejected the sign-in')
    expect(mocks.mockClient.login).toHaveBeenCalledTimes(2) // startup and the rejected refresh

    // Run the scheduled retry now.
    clearTimeout(platform.signInRetryTimer ?? undefined)
    platform.signInRetryTimer = null
    await platform.refreshToken(true)
    expect(readActive()['auth-failed']).toBe(0)
  })

  it('does not count a network failure, or the wait after it, as a rejected sign-in', async () => {
    const platform = await launch(signalsConfig)

    mocks.mockClient.login.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    await expect(platform.refreshToken()).rejects.toThrow('ECONNREFUSED')
    await expect(platform.refreshToken()).rejects.toThrow('Could not sign in')

    expect(readActive()['auth-failed']).toBe(0)
  })

  it('turns on cloud-offline when the cloud is unreachable for the grace period after launch', async () => {
    jest.useFakeTimers()
    try {
      mocks.mockClient.login.mockRejectedValue(new Error('connect ECONNREFUSED'))
      new LevitonDecoraSmartPlatform(mocks.mockLog, signalsConfig, mocks.mockAPI)
      // Not awaited: startup keeps retrying until the timers run.
      void mocks.mockAPI.emit('didFinishLaunching')

      await jest.advanceTimersByTimeAsync(CLOUD_OFFLINE_GRACE_MS)

      expect(readActive()).toEqual({ 'cloud-offline': 1 })
      const supportLines = mocks.mockLog.mock.calls.filter(
        ([message]) => String(message).includes('homebridge-pagerduty support is enabled'),
      )
      expect(supportLines).toHaveLength(1)
    } finally {
      await mocks.mockAPI.emit('shutdown')
      jest.useRealTimers()
    }
  })

  it('turns on cloud-offline when sign-in works but discovery keeps failing', async () => {
    jest.useFakeTimers()
    try {
      mocks.mockClient.getResidentialPermissions.mockRejectedValue(new Error('502 Bad Gateway'))
      new LevitonDecoraSmartPlatform(mocks.mockLog, signalsConfig, mocks.mockAPI)
      // Not awaited: startup keeps retrying until the timers run.
      void mocks.mockAPI.emit('didFinishLaunching')

      await jest.advanceTimersByTimeAsync(CLOUD_OFFLINE_GRACE_MS)

      // auth-failed is not written: the account has not loaded, so whether
      // Leviton refuses it is still unknown.
      expect(readActive()).toEqual({ 'cloud-offline': 1 })
    } finally {
      await mocks.mockAPI.emit('shutdown')
      jest.useRealTimers()
    }
  })

  it('clears auth-failed when a sign-in rejected at startup then works, before the account loads', async () => {
    jest.useFakeTimers()
    try {
      mocks.mockClient.login.mockRejectedValueOnce(new AuthenticationError('Unauthorized: Unauthorized'))
      mocks.mockClient.getResidentialPermissions.mockRejectedValue(new Error('502 Bad Gateway'))
      new LevitonDecoraSmartPlatform(mocks.mockLog, signalsConfig, mocks.mockAPI)
      // Not awaited: startup keeps retrying until the timers run.
      void mocks.mockAPI.emit('didFinishLaunching')
      await jest.advanceTimersByTimeAsync(1_000)
      expect(readActive()).toEqual({ 'auth-failed': 1, 'cloud-offline': 0 })

      // The sign-in retry after a minute works, and devices still do not load.
      await jest.advanceTimersByTimeAsync(60_000)
      expect(mocks.mockClient.login).toHaveBeenCalledTimes(2)
      expect(readActive()['auth-failed']).toBe(0)

      // The sign-in problem is over, so an outage that continues pages as cloud-offline.
      await jest.advanceTimersByTimeAsync(CLOUD_OFFLINE_GRACE_MS)
      expect(readActive()).toEqual({ 'auth-failed': 0, 'cloud-offline': 1 })
    } finally {
      await mocks.mockAPI.emit('shutdown')
      jest.useRealTimers()
    }
  })

  describe('after a restart with a page still open', () => {
    /** Leaves a signal active in the store, as the previous run would have. */
    const leaveActive = (signal: string) => {
      const previousRun = new PagerDutySignals({ plugin: 'homebridge-myleviton', storagePath, log: { warn: jest.fn() } })
      previousRun.write(signal, { active: true, severity: 'critical', summary: 'Left open by the previous run' })
      previousRun.close()
    }

    /** Every active value this run wrote for one signal, in order. */
    const writtenActive = (writeSpy: jest.SpyInstance, signal: string): boolean[] =>
      writeSpy.mock.calls
        .filter(([name]) => name === signal)
        .map(([, state]) => (state as { active: boolean }).active)

    it('does not write cloud-offline inactive when sign-in works but devices do not load', async () => {
      leaveActive('cloud-offline')
      const writeSpy = jest.spyOn(PagerDutySignals.prototype, 'write')
      mocks.mockClient.getResidentialPermissions.mockRejectedValue(new Error('502 Bad Gateway'))
      await launch(signalsConfig)

      expect(mocks.mockClient.login).toHaveBeenCalled()
      expect(writtenActive(writeSpy, 'cloud-offline')).not.toContain(false)
      expect(readActive()['cloud-offline']).toBe(1)
    })

    it('does not write auth-failed inactive before the account loads', async () => {
      leaveActive('auth-failed')
      const writeSpy = jest.spyOn(PagerDutySignals.prototype, 'write')
      mocks.mockClient.getResidentialPermissions.mockRejectedValue(new AuthenticationError('Forbidden: Forbidden'))
      await launch(signalsConfig)

      // Sign-in works and discovery is refused again: the page stays open,
      // with no resolve and re-open in between.
      expect(writtenActive(writeSpy, 'auth-failed')).toEqual([true])
      expect(readActive()['auth-failed']).toBe(1)
    })

    it('clears both signals once the account loads and the cloud answers', async () => {
      leaveActive('cloud-offline')
      leaveActive('auth-failed')
      await launch(signalsConfig)

      expect(readActive()).toEqual({ 'auth-failed': 0, 'cloud-offline': 0 })
    })
  })
})

describe('state from the device list at startup', () => {
  type Status = { power: 'ON' | 'OFF'; brightness?: number }
  interface Internals {
    discoveredStates: Map<string, { raw: unknown; requestedAt: number }>
    recordTrustedState: (id: string, state: Partial<Status>) => void
    getStatus: (device: { id: string; name: string }, fallback?: Status) => Promise<Status>
  }
  const device = { id: 'dev-1', name: 'Test Light' }

  afterEach(() => {
    jest.useRealTimers()
  })

  it('uses the listed record instead of a status request, once', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    const internals = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI) as unknown as Internals
    internals.discoveredStates.set('dev-1', { raw: { power: 'ON', brightness: 40 }, requestedAt: Date.now() })
    mockClient.getDeviceStatus.mockResolvedValue({ power: 'OFF', brightness: 0 })

    await expect(internals.getStatus(device)).resolves.toMatchObject({ power: 'ON', brightness: 40 })
    expect(mockClient.getDeviceStatus).not.toHaveBeenCalled()

    // A later setup reads Leviton again.
    await expect(internals.getStatus(device)).resolves.toMatchObject({ power: 'OFF' })
    expect(mockClient.getDeviceStatus).toHaveBeenCalledTimes(1)
  })

  it('keeps the listed level range, with the newer power and level, when an update arrived after the list', async () => {
    jest.useFakeTimers()
    const { mockLog, mockAPI } = setupMocks()
    const internals = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI) as unknown as Internals
    internals.discoveredStates.set('dev-1', {
      raw: { power: 'OFF', brightness: 40, minLevel: 10, maxLevel: 80 },
      requestedAt: Date.now(),
    })
    await jest.advanceTimersByTimeAsync(500)
    internals.recordTrustedState('dev-1', { power: 'ON', brightness: 60 })

    await expect(internals.getStatus(device)).resolves.toMatchObject({ power: 'ON', brightness: 60, minLevel: 10, maxLevel: 80 })
  })

  it('keeps the current value when a WebSocket update arrived after the list was requested', async () => {
    jest.useFakeTimers()
    const { mockLog, mockAPI, mockClient } = setupMocks()
    const internals = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI) as unknown as Internals
    internals.discoveredStates.set('dev-1', { raw: { power: 'ON' }, requestedAt: Date.now() })
    await jest.advanceTimersByTimeAsync(500)
    internals.recordTrustedState('dev-1', { power: 'OFF' })

    await expect(internals.getStatus(device, { power: 'OFF', brightness: 0 })).resolves.toMatchObject({ power: 'OFF' })
    expect(mockClient.getDeviceStatus).not.toHaveBeenCalled()
  })
})

describe('device list reads in polls', () => {
  // The device has no known residence (it was not in any list at startup), so
  // this also covers: no device is read on its own while a list fails.
  it('warns once when a residence list fails three polls in a row, reads no device on its own meanwhile, and says when it works again', async () => {
    const { mockLog, mockAPI, mockClient } = setupMocks()
    const internals = new LevitonDecoraSmartPlatform(mockLog, validConfig, mockAPI) as unknown as {
      currentLoginResponse: { id: string; userId: string; ttl: number }
      residenceId: string
      pollResidenceIds: string[]
      accessories: Array<{ context: { device: { id: string; name: string; model: string } } }>
      pollDevices: () => Promise<void>
    }
    internals.currentLoginResponse = { id: 'test-token', userId: 'user-123', ttl: -1 }
    internals.residenceId = '100'
    internals.pollResidenceIds = ['100']
    internals.accessories = [{ context: { device: { id: 'dev-1', name: 'Test Light', model: 'DW15S' } } }]
    mockClient.getDevices.mockRejectedValue(new Error('502 Bad Gateway'))
    const warnings = () => mockLog.mock.calls.filter(([message]) => String(message).includes('polls in a row'))

    await internals.pollDevices()
    await internals.pollDevices()
    expect(warnings()).toHaveLength(0)
    await internals.pollDevices()
    expect(warnings()).toHaveLength(1)
    expect(String(warnings()[0]?.[0])).toContain('Could not read the device list for residence 1 in 3 polls in a row')
    await internals.pollDevices()
    expect(warnings()).toHaveLength(1)
    expect(mockClient.getDeviceStatus).not.toHaveBeenCalled()

    mockClient.getDevices.mockResolvedValue([{ id: 'dev-1', power: 'ON' }])
    await internals.pollDevices()
    expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('The device list for residence 1 can be read again'))
  })
})

describe('Write budget, failed-write re-read, and reconnect resync', () => {
  const WRITE_BUDGET_MS = 8000
  const WRITE_FAILURE_RECHECK_MS = 3000
  const WRITE_COALESCE_MS = 50
  const EARLIER_WRITE_ECHO_MS = 11_000
  const device = { id: 'dev-1', name: 'Test Light', model: 'DW15S', serial: 'SERIAL-0001' }

  type PowerSetter = (value: boolean, callback: (err?: Error) => void) => Promise<void>
  type LevelSetter = (value: number, callback: (err?: Error) => void) => Promise<void>
  interface Internals {
    currentLoginResponse: { id: string; userId: string; ttl: number } | null
    residenceId: string | null
    isShuttingDown: boolean
    createPowerSetter: (d: typeof device) => PowerSetter
    createLevelSetter: (d: typeof device) => LevelSetter
    handleWsConnectionChange: (connected: boolean) => void
    pollDevices: () => Promise<void>
    cleanup: () => void
  }

  let mocks: ReturnType<typeof setupMocks>
  let internals: Internals
  let accessory: MockAccessory

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mocks = setupMocks()
    const platform = new LevitonDecoraSmartPlatform(mocks.mockLog, validConfig, mocks.mockAPI)
    accessory = mockAccessory(device)
    platform.configureAccessory(accessory)
    internals = platform as unknown as Internals
    internals.currentLoginResponse = { id: 'test-token', userId: 'user-123', ttl: -1 }
    internals.residenceId = 'residence-123'
  })

  afterEach(() => {
    internals.cleanup()
    jest.useRealTimers()
  })

  const loggedLines = (): string[] => mocks.mockLog.mock.calls.map(([message]) => String(message))
  const settle = async (pending: Promise<void>): Promise<void> => {
    await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)
    await pending
  }

  describe('a tap that Leviton confirms on the WebSocket', () => {
    type Reports = { handleWebSocketUpdate: (payload: Record<string, unknown>) => void; fetchAndApplyDeviceStatus: (d: typeof device) => Promise<void> }
    const reports = (): Reports => internals as unknown as Reports
    let sentSignal: AbortSignal | undefined

    beforeEach(() => {
      sentSignal = undefined
      // Every attempt gets no answer until it is cancelled.
      mocks.mockClient.setDeviceState.mockImplementation((_id: string, _token: string, _state: unknown, options: { signal: AbortSignal; onAttempt?: () => void }) => {
        sentSignal = options.signal
        options.onAttempt?.()
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            const reason: unknown = options.signal.reason
            reject(reason instanceof Error ? reason : new Error('aborted'))
          })
        })
      })
    })

    /** Leviton's echo of a command from an API client, as the WebSocket client parses it. */
    const echo = (fields: Record<string, unknown>): Record<string, unknown> =>
      ({ id: device.id, sender: 'cloud', hasClientId: true, ...fields })

    /** Waits out the tap's time limit, then gives its outcome. */
    const outcomeOf = async (tap: Promise<unknown>, callback: jest.Mock): Promise<unknown> => {
      await jest.advanceTimersByTimeAsync(WRITE_BUDGET_MS)
      await tap
      return callback.mock.calls[0]?.[0]
    }

    it('ends the tap as done on Leviton\'s echo of it, and cancels the request', async () => {
      const callback = jest.fn()
      const tap = internals.createPowerSetter(device)(true, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)
      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledTimes(1)

      reports().handleWebSocketUpdate(echo({ power: 'ON' }))
      await jest.advanceTimersByTimeAsync(0)
      await tap

      expect(callback).toHaveBeenCalledWith()
      expect(sentSignal?.aborted).toBe(true)
      expect(String((sentSignal?.reason as Error | undefined)?.message)).toContain('already reported')
      // The reason tells the client the stopped request did not fail, so diagnostics do not count it as an error.
      expect(sentSignal?.reason).toBeInstanceOf(AlreadyConfirmedError)
      // One attempt: the line shows only the time.
      expect(loggedLines().filter(line => line.includes('(HomeKit'))).toEqual([
        expect.stringMatching(/^Test Light: ON \(HomeKit \| \d+ms\)$/),
      ])
    })

    it('says at debug level that the WebSocket update ended the tap', async () => {
      const debugPlatform = new LevitonDecoraSmartPlatform(mocks.mockLog, { ...validConfig, loglevel: 'debug' }, mocks.mockAPI)
      debugPlatform.configureAccessory(mockAccessory(device))
      const debugInternals = debugPlatform as unknown as Internals
      debugInternals.currentLoginResponse = { id: 'test-token', userId: 'user-123', ttl: -1 }
      debugInternals.residenceId = 'residence-123'
      try {
        const tap = debugInternals.createPowerSetter(device)(true, jest.fn())
        await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)
        ;(debugInternals as unknown as Reports).handleWebSocketUpdate(echo({ power: 'ON' }))
        await jest.advanceTimersByTimeAsync(0)
        await tap

        expect(loggedLines()).toContain("Test Light: ON (HomeKit) ended on Leviton's WebSocket update: request cancelled")
      } finally {
        debugInternals.cleanup()
      }
    })

    it('shows the attempts, and ws confirmed, when an echo ends a tap whose request was sent again', async () => {
      // The client sent the request twice and is still waiting for an answer.
      mocks.mockClient.setDeviceState.mockImplementation((_id: string, _token: string, _state: unknown, options: { signal: AbortSignal; onAttempt?: () => void }) => {
        options.onAttempt?.()
        options.onAttempt?.()
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
      })
      const callback = jest.fn()
      const tap = internals.createPowerSetter(device)(true, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      reports().handleWebSocketUpdate(echo({ power: 'ON' }))
      await jest.advanceTimersByTimeAsync(0)
      await tap

      expect(callback).toHaveBeenCalledWith()
      expect(loggedLines()).toContainEqual(expect.stringMatching(/^Test Light: ON \(HomeKit \| \d+ms, 2 attempts, ws confirmed\)$/))
    })

    it('shows the attempts when a request sent again gets the answer', async () => {
      mocks.mockClient.setDeviceState.mockImplementation((_id: string, _token: string, _state: unknown, options: { onAttempt?: () => void }) => {
        options.onAttempt?.()
        options.onAttempt?.()
        return Promise.resolve({ power: 'ON', brightness: 50 })
      })

      await settle(internals.createPowerSetter(device)(true, jest.fn()))

      expect(loggedLines().filter(line => line.includes('(HomeKit'))).toEqual([
        expect.stringMatching(/^Test Light: ON \(HomeKit \| \d+ms, 2 attempts\)$/),
      ])
    })

    it('ends a tap with a level on a light that was off, on the echo that shows both', async () => {
      const callback = jest.fn()
      const tap = Promise.all([
        internals.createPowerSetter(device)(true, callback),
        internals.createLevelSetter(device)(30, callback),
      ])
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      reports().handleWebSocketUpdate(echo({ power: 'ON', brightness: 30 }))
      await jest.advanceTimersByTimeAsync(0)
      await tap

      expect(callback.mock.calls).toEqual([[], []])
      expect(loggedLines()).toContainEqual(expect.stringMatching(/^Test Light: ON 30% \(HomeKit \| \d+ms\)$/))
    })

    it('ends a tap with a level on a light that was on, once the level and power echoes have both come', async () => {
      const callback = jest.fn()
      const tap = Promise.all([
        internals.createPowerSetter(device)(true, callback),
        internals.createLevelSetter(device)(30, callback),
      ])
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      // Leviton echoes a level change to a light that is on as two updates.
      reports().handleWebSocketUpdate(echo({ brightness: 30 }))
      await jest.advanceTimersByTimeAsync(0)
      expect(callback).not.toHaveBeenCalled()
      reports().handleWebSocketUpdate(echo({ power: 'ON' }))
      await jest.advanceTimersByTimeAsync(0)
      await tap

      expect(callback.mock.calls).toEqual([[], []])
      expect(sentSignal?.aborted).toBe(true)
    })

    it('does not end the tap on the switch\'s own report, which can describe an earlier command', async () => {
      const callback = jest.fn()
      const tap = internals.createPowerSetter(device)(true, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      reports().handleWebSocketUpdate({ id: device.id, power: 'ON', sender: 'switch', changeReason: 3 })

      expect(await outcomeOf(tap, callback)).toBeInstanceOf(Error)
    })

    it('does not end the tap on an echo that shows a different state', async () => {
      const callback = jest.fn()
      const tap = internals.createPowerSetter(device)(true, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      reports().handleWebSocketUpdate(echo({ power: 'OFF' }))

      expect(await outcomeOf(tap, callback)).toBeInstanceOf(Error)
    })

    it('does not end a tap on an echo when another write to the light came just before it', async () => {
      // The first tap gets its answer; its echo is still on the way.
      mocks.mockClient.setDeviceState.mockResolvedValueOnce({ power: 'ON', brightness: 50 })
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      // The second tap gets no answer before the third one replaces it.
      const second = internals.createPowerSetter(device)(false, jest.fn())
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      const callback = jest.fn()
      const tap = internals.createPowerSetter(device)(true, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)
      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledTimes(3)
      // This echo may be the first tap's, so the third tap waits for its own answer.
      reports().handleWebSocketUpdate(echo({ power: 'ON' }))

      expect(await outcomeOf(Promise.all([tap, second]), callback)).toBeInstanceOf(Error)
    })

    it('ends a tap on its echo again once the earlier write is long enough ago', async () => {
      mocks.mockClient.setDeviceState.mockResolvedValueOnce({ power: 'ON', brightness: 50 })
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      await jest.advanceTimersByTimeAsync(EARLIER_WRITE_ECHO_MS)

      const callback = jest.fn()
      const tap = internals.createPowerSetter(device)(false, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)
      reports().handleWebSocketUpdate(echo({ power: 'OFF' }))
      await jest.advanceTimersByTimeAsync(0)
      await tap

      expect(callback).toHaveBeenCalledWith()
    })

    it('does not end the tap on a status read, even one requested after the tap was sent', async () => {
      mocks.mockClient.getDeviceStatus.mockResolvedValue({ power: 'ON', brightness: 50 })
      const callback = jest.fn()
      const tap = internals.createPowerSetter(device)(true, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      await reports().fetchAndApplyDeviceStatus(device)
      await jest.advanceTimersByTimeAsync(WRITE_BUDGET_MS)
      await tap

      expect(callback).toHaveBeenCalledWith(expect.any(Error))
    })

    it('does not end a level-only tap on an update that does not say the light is on', async () => {
      const callback = jest.fn()
      const tap = internals.createLevelSetter(device)(40, callback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      reports().handleWebSocketUpdate(echo({ brightness: 40 }))

      expect(await outcomeOf(tap, callback)).toBeInstanceOf(Error)
    })
  })

  describe('a write replaced by a newer one', () => {
    interface RunningWrite { replaced: Array<(err?: Error) => void>; replacedBy?: RunningWrite; outcome?: { error?: Error } }
    const passOutcomeOn = (from: RunningWrite, settles: Array<(err?: Error) => void>): void =>
      (internals as unknown as { passOutcomeOn: (f: RunningWrite, s: Array<(err?: Error) => void>) => void }).passOutcomeOn(from, settles)

    it('fails, rather than succeeds, when the newer write already succeeded', () => {
      const answer = jest.fn()
      passOutcomeOn({ replaced: [], replacedBy: { replaced: [], outcome: {} } }, [answer])

      expect(answer).toHaveBeenCalledWith(expect.any(Error))
    })

    it('waits for, and then gets, the outcome of the newest write in a chain', () => {
      const answer = jest.fn()
      const newest: RunningWrite = { replaced: [] }
      passOutcomeOn({ replaced: [], replacedBy: { replaced: [], replacedBy: newest } }, [answer])

      expect(answer).not.toHaveBeenCalled()
      expect(newest.replaced).toEqual([answer])
    })
  })

  describe('one request per HomeKit action', () => {
    it('sends On and Brightness from the same action as one request', async () => {
      const onCallback = jest.fn()
      const levelCallback = jest.fn()

      const writes = Promise.all([
        internals.createPowerSetter(device)(true, onCallback),
        internals.createLevelSetter(device)(30, levelCallback),
      ])
      await settle(writes.then(() => undefined))

      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledTimes(1)
      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledWith(
        device.id,
        'test-token',
        { power: 'ON', brightness: 30 },
        { signal: expect.any(AbortSignal), canRetry: expect.any(Function), attemptTimeoutMs: 2500, maxAttempts: 5, onAttempt: expect.any(Function) },
      )
      expect(onCallback).toHaveBeenCalledWith()
      expect(levelCallback).toHaveBeenCalledWith()
      expect(loggedLines().filter(line => line.includes('(HomeKit'))).toEqual([
        expect.stringMatching(/^Test Light: ON 30% \(HomeKit \| \d+ms\)$/),
      ])
    })

    it('sends OFF without the level, because a level turns the light on', async () => {
      const writes = Promise.all([
        internals.createLevelSetter(device)(0, jest.fn()),
        internals.createPowerSetter(device)(false, jest.fn()),
      ])
      await settle(writes.then(() => undefined))

      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledTimes(1)
      expect(mocks.mockClient.setDeviceState.mock.calls[0][2]).toEqual({ power: 'OFF' })
    })

    it('sends the latest value when one characteristic is written twice in the window', async () => {
      const writes = Promise.all([
        internals.createLevelSetter(device)(20, jest.fn()),
        internals.createLevelSetter(device)(45, jest.fn()),
      ])
      await settle(writes.then(() => undefined))

      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledTimes(1)
      expect(mocks.mockClient.setDeviceState.mock.calls[0][2]).toEqual({ brightness: 45 })
    })

    it('sends separate requests for writes further apart than the window', async () => {
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      await settle(internals.createLevelSetter(device)(60, jest.fn()))

      expect(mocks.mockClient.setDeviceState.mock.calls.map(call => call[2])).toEqual([
        { power: 'ON' },
        { brightness: 60 },
      ])
    })

    it('reports a failed request to every write it carried', async () => {
      mocks.mockClient.setDeviceState.mockRejectedValue(new Error('upstream 503'))
      const onCallback = jest.fn()
      const levelCallback = jest.fn()

      const writes = Promise.all([
        internals.createPowerSetter(device)(true, onCallback),
        internals.createLevelSetter(device)(30, levelCallback),
      ])
      await settle(writes.then(() => undefined))

      expect(onCallback).toHaveBeenCalledWith(expect.any(Error))
      expect(levelCallback).toHaveBeenCalledWith(expect.any(Error))
      expect(loggedLines().some(line => line.includes('Test Light: ON 30% (HomeKit) failed after'))).toBe(true)
    })

    it('fails waiting writes on shutdown without sending them', async () => {
      const callback = jest.fn()
      const pending = internals.createPowerSetter(device)(true, callback)

      internals.cleanup()
      await pending
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)

      expect(callback).toHaveBeenCalledWith(expect.any(Error))
      expect(mocks.mockClient.setDeviceState).not.toHaveBeenCalled()
    })

    it('aborts an in-flight write when a newer HomeKit command starts', async () => {
      let firstSignal: AbortSignal | undefined
      const firstCallback = jest.fn()
      const secondCallback = jest.fn()

      mocks.mockClient.setDeviceState.mockImplementation(
        (_id: string, _token: string, _state: object, options: { signal: AbortSignal }) => {
          if (!firstSignal) {
            firstSignal = options.signal
            return new Promise((_resolve, reject) => {
              options.signal.addEventListener('abort', () => {
                reject(options.signal.reason instanceof Error ? options.signal.reason : new Error('aborted'))
              })
            })
          }
          return Promise.resolve({})
        },
      )

      const first = internals.createPowerSetter(device)(true, firstCallback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)
      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledTimes(1)

      const second = internals.createPowerSetter(device)(false, secondCallback)
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS)
      await Promise.all([first, second])

      expect(firstSignal?.aborted).toBe(true)
      expect(firstCallback).toHaveBeenCalledWith()
      expect(secondCallback).toHaveBeenCalledWith()
      expect(mocks.mockClient.setDeviceState).toHaveBeenCalledTimes(2)
      expect(mocks.mockClient.setDeviceState.mock.calls[1][2]).toEqual({ power: 'OFF' })
      expect(loggedLines().some(line => line.includes('(HomeKit) failed after'))).toBe(false)
    })
  })

  it('fails a stalled write at the budget and aborts the request', async () => {
    let writeSignal: AbortSignal | undefined
    mocks.mockClient.setDeviceState.mockImplementation(
      (_id: string, _token: string, _state: object, options: { signal: AbortSignal }) => {
        writeSignal = options.signal
        return new Promise(() => {})
      },
    )
    const callback = jest.fn()

    const pending = internals.createPowerSetter(device)(true, callback)
    await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS + WRITE_BUDGET_MS - 1)
    expect(callback).not.toHaveBeenCalled()

    await jest.advanceTimersByTimeAsync(1)
    await pending

    expect(callback).toHaveBeenCalledWith(expect.any(Error))
    expect(callback.mock.calls[0][0].message).toContain(`${WRITE_BUDGET_MS}ms`)
    expect(writeSignal?.aborted).toBe(true)
    expect(loggedLines().some(line => line.includes('Test Light: ON (HomeKit) failed after'))).toBe(true)
  })

  it('reports success when the write finishes inside the budget', async () => {
    mocks.mockClient.setDeviceState.mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve({}), WRITE_BUDGET_MS - 1000)),
    )
    const callback = jest.fn()

    const pending = internals.createPowerSetter(device)(false, callback)
    await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS + WRITE_BUDGET_MS - 1000)
    await pending

    expect(callback).toHaveBeenCalledWith()
    await jest.advanceTimersByTimeAsync(WRITE_FAILURE_RECHECK_MS)
    expect(mocks.mockClient.getDeviceStatus).not.toHaveBeenCalled()
  })

  it('re-reads the device once after a failed write', async () => {
    mocks.mockClient.setDeviceState.mockRejectedValue(new Error('upstream 503'))
    const setter = internals.createPowerSetter(device)

    await settle(setter(true, jest.fn()))
    await settle(setter(true, jest.fn()))
    expect(mocks.mockClient.getDeviceStatus).not.toHaveBeenCalled()

    await jest.advanceTimersByTimeAsync(WRITE_FAILURE_RECHECK_MS)

    expect(mocks.mockClient.getDeviceStatus).toHaveBeenCalledTimes(1)
    // Polls failing in the same burst may hold the breaker open; this read must still go out.
    expect(mocks.mockClient.getDeviceStatus).toHaveBeenCalledWith(device.id, 'test-token', undefined, { bypassCircuitBreaker: true })
  })

  it('cancels a pending re-read on shutdown', async () => {
    mocks.mockClient.setDeviceState.mockRejectedValue(new Error('upstream 503'))
    await settle(internals.createPowerSetter(device)(true, jest.fn()))

    internals.cleanup()
    await jest.advanceTimersByTimeAsync(WRITE_FAILURE_RECHECK_MS)

    expect(mocks.mockClient.getDeviceStatus).not.toHaveBeenCalled()
  })

  describe('status reads that race a WebSocket update', () => {
    const push = (payload: object): void => {
      ;(internals as unknown as { handleWebSocketUpdate: (p: object) => void })
        .handleWebSocketUpdate({ id: device.id, ...payload })
    }
    const onUpdates = (): unknown[] =>
      accessory.getService().getCharacteristic().updateValue.mock.calls.map(([value]: [unknown]) => value)
    const holdStatus = (): ((status: object) => void) => {
      let release: (status: object) => void = () => {}
      mocks.mockClient.getDeviceStatus.mockImplementation(
        () => new Promise(resolve => { release = resolve }),
      )
      return status => release(status)
    }

    it('drops a read that a WebSocket update overtook', async () => {
      const release = holdStatus()
      const poll = internals.pollDevices()
      await jest.advanceTimersByTimeAsync(100)

      push({ power: 'OFF' })
      release({ power: 'ON' })
      await poll

      expect(onUpdates()).toEqual([false])
      expect(loggedLines().filter(line => line.includes(': ON'))).toEqual([])
    })

    it('drops a read within 60s of an update when the read disagrees with it', async () => {
      push({ power: 'OFF' })
      await jest.advanceTimersByTimeAsync(30_000)

      mocks.mockClient.getDeviceStatus.mockResolvedValue({ power: 'ON' })
      await internals.pollDevices()

      expect(onUpdates()).toEqual([false])
    })

    it('drops a read whose level disagrees with the last update', async () => {
      push({ power: 'ON' })
      push({ brightness: 40 })
      await jest.advanceTimersByTimeAsync(5_000)

      mocks.mockClient.getDeviceStatus.mockResolvedValue({ power: 'ON', brightness: 7 })
      await internals.pollDevices()

      expect(onUpdates()).toEqual([true, 40])
    })

    it('applies a read within 60s that agrees with the update', async () => {
      push({ power: 'OFF' })
      await jest.advanceTimersByTimeAsync(5_000)

      mocks.mockClient.getDeviceStatus.mockResolvedValue({ power: 'OFF' })
      await internals.pollDevices()

      expect(onUpdates()).toEqual([false, false])
    })

    it('applies a disagreeing read once 60s have passed since the update', async () => {
      push({ power: 'OFF' })
      await jest.advanceTimersByTimeAsync(60_001)

      mocks.mockClient.getDeviceStatus.mockResolvedValue({ power: 'ON' })
      await internals.pollDevices()

      expect(onUpdates()).toEqual([false, true])
    })
  })

  describe('poll interval', () => {
    const tick = async (seconds: number): Promise<void> => {
      await jest.advanceTimersByTimeAsync(seconds * 1000)
    }
    const polls = (): number => mocks.mockClient.getDevices.mock.calls.length

    beforeEach(() => {
      Object.assign(internals, { pollResidenceIds: ['100'], deviceResidence: new Map([[device.id, '100']]) })
      mocks.mockClient.getDevices.mockResolvedValue([{ ...device, power: 'OFF' }])
      ;(internals as unknown as { startPolling: () => void }).startPolling()
    })

    it('polls every 30s while the WebSocket is down', async () => {
      await tick(90)

      expect(polls()).toBe(3)
    })

    it('polls every 2 minutes while the WebSocket is connected and subscribed to every device', async () => {
      ;(internals as unknown as { subscribedDevices: Array<typeof device> }).subscribedDevices = [device]
      internals.handleWsConnectionChange(true)
      await tick(30)
      expect(polls()).toBe(1)

      await tick(90)
      expect(polls()).toBe(1)

      await tick(30)
      expect(polls()).toBe(2)
    })

    it('polls every 90s while the WebSocket is not subscribed to a device', async () => {
      internals.handleWsConnectionChange(true)
      await tick(30)
      expect(polls()).toBe(1)

      await tick(60)
      expect(polls()).toBe(1)

      await tick(30)
      expect(polls()).toBe(2)
    })

    it('goes back to 30s polls as soon as the WebSocket drops', async () => {
      internals.handleWsConnectionChange(true)
      await tick(30)
      internals.handleWsConnectionChange(false)
      await tick(30)

      expect(polls()).toBe(2)
    })
  })

  describe('change source labels', () => {
    type Push = {
      power?: string
      brightness?: number
      lastUpdated?: number
      sender?: 'cloud' | 'switch'
      changeReason?: number
      hasClientId?: boolean
    }
    const push = (update: Push): void => {
      ;(internals as unknown as { handleWebSocketUpdate: (p: object) => void })
        .handleWebSocketUpdate({ id: device.id, ...update })
    }
    const classify = (update: Push): string =>
      (internals as unknown as { classifyPush: (id: string, p: object, at: number) => string })
        .classifyPush(device.id, { id: device.id, ...update }, Date.now())
    const changeLines = (): string[] => loggedLines().filter(line => /^Test Light: (ON|OFF|\d+%)/.test(line))

    beforeEach(() => {
      const characteristic = accessory.getService().getCharacteristic() as MockCharacteristic
      characteristic.updateValue.mockImplementation((value: boolean | number) => {
        characteristic.value = value
        return characteristic
      })
    })

    it('labels a paddle press as At switch, with delivery time', () => {
      push({ power: 'ON', sender: 'switch', changeReason: 1, lastUpdated: Date.now() - 40 })

      expect(changeLines()).toEqual(['Test Light: ON (At switch | Delivery: 40ms)'])
    })

    it('labels a switch report without rssi or chgReason as At switch, not Leviton', () => {
      push({ power: 'ON', sender: 'switch' })

      expect(changeLines()).toEqual(['Test Light: ON (At switch)'])
    })

    it('labels a cloud command as Leviton, or Other API client when it has a client_id', () => {
      push({ power: 'ON', sender: 'cloud', lastUpdated: Date.now() - 45 })
      push({ power: 'OFF', sender: 'cloud', hasClientId: true })

      expect(changeLines()).toEqual([
        'Test Light: ON (Leviton app | Delivery: 45ms)',
        'Test Light: OFF (Other API client)',
      ])
    })

    it('labels changes from the switch timer and a schedule on the switch', async () => {
      push({ power: 'ON', sender: 'switch', changeReason: 5 })
      await jest.advanceTimersByTimeAsync(5000)
      push({ power: 'OFF', sender: 'switch', changeReason: 4 })

      expect(changeLines()).toEqual(['Test Light: ON (Switch schedule)', 'Test Light: OFF (Switch timer)'])
    })

    it('labels a command the switch applies on its own after a paddle press, in one line', async () => {
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      push({ power: 'OFF', sender: 'switch', changeReason: 1 })
      await jest.advanceTimersByTimeAsync(500)
      push({ power: 'ON', brightness: 30, sender: 'switch', changeReason: 3 })

      expect(changeLines()).toEqual(['Test Light: OFF (At switch)', 'Test Light: ON 30% (Switch applied command)'])
    })

    it('gives a switch confirmation within 3s of a cloud command that command\'s label', async () => {
      push({ power: 'ON', sender: 'cloud' })
      await jest.advanceTimersByTimeAsync(1000)
      push({ brightness: 7, sender: 'switch', changeReason: 3 })

      expect(changeLines()).toEqual(['Test Light: ON (Leviton app)', 'Test Light: 7% (Leviton app)'])
    })

    it('does not give a cloud command\'s label to a switch report that disagrees with it', async () => {
      push({ power: 'ON', sender: 'cloud' })
      await jest.advanceTimersByTimeAsync(1000)
      push({ power: 'OFF', sender: 'switch', changeReason: 3 })
      await jest.advanceTimersByTimeAsync(1000)
      push({ power: 'ON', sender: 'switch', changeReason: 1 })

      expect(changeLines()).toEqual([
        'Test Light: ON (Leviton app)',
        'Test Light: OFF (Switch applied command)',
        'Test Light: ON (At switch)',
      ])
    })

    it('gives a cloud command\'s label for 3s only', async () => {
      classify({ power: 'ON', sender: 'cloud', hasClientId: true })
      expect(classify({ brightness: 7, sender: 'switch' })).toBe('otherApiClient')

      await jest.advanceTimersByTimeAsync(3001)
      expect(classify({ brightness: 7, sender: 'switch' })).toBe('atSwitch')
    })

    it('labels a frame that shows no sender as Leviton app or switch', () => {
      expect(classify({ power: 'ON' })).toBe('levitonOrSwitch')
      expect(classify({ brightness: 40 })).toBe('levitonOrSwitch')
    })

    it('does not treat the echo of a HomeKit write as a command for the next switch report', async () => {
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      await jest.advanceTimersByTimeAsync(4000)
      push({ power: 'ON', sender: 'cloud', hasClientId: true })
      await jest.advanceTimersByTimeAsync(1001)

      expect(classify({ power: 'ON', sender: 'switch' })).toBe('atSwitch')
    })

    // In recorded captures, the switch's report after a cloud command carried
    // reason 3 or none, never a paddle or timer reason.
    it('logs a paddle press right after a HomeKit write, and the switch report after it', async () => {
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      await jest.advanceTimersByTimeAsync(4000)
      push({ power: 'OFF', sender: 'switch', changeReason: 1 })
      push({ power: 'ON', sender: 'switch', changeReason: 3 })

      expect(changeLines().filter(line => !line.includes('(HomeKit'))).toEqual([
        'Test Light: OFF (At switch)',
        'Test Light: ON (Switch applied command)',
      ])
    })

    it('logs a paddle press that comes while a HomeKit write is still running', async () => {
      mocks.mockClient.setDeviceState.mockImplementation(() => new Promise(() => {}))
      const pending = internals.createPowerSetter(device)(true, jest.fn())
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      await jest.advanceTimersByTimeAsync(1000)
      push({ power: 'OFF', sender: 'switch', changeReason: 1 })

      expect(changeLines()).toEqual(['Test Light: OFF (At switch)'])
      await jest.advanceTimersByTimeAsync(WRITE_BUDGET_MS)
      await pending
    })

    it('logs the switch report after a paddle press that came while a HomeKit write was running', async () => {
      mocks.mockClient.setDeviceState.mockImplementation(
        () => new Promise(resolve => setTimeout(() => resolve({ power: 'ON' }), 1000)),
      )
      const pending = internals.createPowerSetter(device)(true, jest.fn())
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      await jest.advanceTimersByTimeAsync(500)
      push({ power: 'OFF', sender: 'switch', changeReason: 1 })
      await jest.advanceTimersByTimeAsync(1000)
      await pending
      push({ power: 'ON', sender: 'switch', changeReason: 3 })

      expect(changeLines().filter(line => !line.includes('(HomeKit'))).toEqual([
        'Test Light: OFF (At switch)',
        'Test Light: ON (Switch applied command)',
      ])
    })

    it('still treats a cloud update right after a HomeKit write as its echo after a paddle press', async () => {
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      push({ power: 'OFF', sender: 'switch', changeReason: 1 })
      push({ power: 'ON', sender: 'cloud', hasClientId: true })

      expect(changeLines().filter(line => !line.includes('(HomeKit'))).toEqual(['Test Light: OFF (At switch)'])
    })

    it('treats switch reports as echoes again once a new HomeKit write starts', async () => {
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      push({ power: 'OFF', sender: 'switch', changeReason: 1 })
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      push({ power: 'OFF', sender: 'switch' })

      expect(changeLines().filter(line => !line.includes('(HomeKit'))).toEqual(['Test Light: OFF (At switch)'])
    })

    it('still does not log a switch report without a paddle reason right after a HomeKit write', async () => {
      await settle(internals.createPowerSetter(device)(true, jest.fn()))
      ;(accessory.getService().getCharacteristic() as MockCharacteristic).value = true
      await jest.advanceTimersByTimeAsync(4000)
      push({ power: 'OFF', sender: 'switch' })
      push({ power: 'ON', sender: 'switch', changeReason: 3 })

      expect(changeLines().filter(line => !line.includes('(HomeKit'))).toEqual([])
    })

    it('omits delivery time when lastUpdated is in the future or over 60s old', () => {
      push({ power: 'ON', sender: 'switch', lastUpdated: Date.now() + 500 })
      push({ power: 'OFF', sender: 'switch', lastUpdated: Date.now() - 61_000 })

      expect(changeLines()).toEqual(['Test Light: ON (At switch)', 'Test Light: OFF (At switch)'])
    })

    it('labels a change found by the status read as Plugin poll', async () => {
      mocks.mockClient.getDeviceStatus.mockImplementation(
        () => new Promise(resolve => setTimeout(() => resolve({ power: 'ON' }), 250)),
      )
      const poll = internals.pollDevices()
      await jest.advanceTimersByTimeAsync(250)
      await poll

      expect(changeLines()).toEqual(['Test Light: ON (Plugin poll)'])
    })
  })

  describe('external-change logging around HomeKit writes', () => {
    const externalLines = (): string[] => loggedLines().filter(line => /: (ON|OFF|\d+%) \((?!HomeKit)/.test(line))
    const hangSetPower = (): void => {
      mocks.mockClient.setDeviceState.mockImplementation(() => new Promise(() => {}))
    }

    it('logs a change with no HomeKit write with its source', () => {
      ;(internals as unknown as { handleWebSocketUpdate: (p: object) => void })
        .handleWebSocketUpdate({ id: device.id, power: 'ON', sender: 'cloud' })

      expect(externalLines()).toEqual(['Test Light: ON (Leviton app)'])
    })

    it('does not log the echo of a write that is still running past 5s', async () => {
      hangSetPower()
      const pending = internals.createPowerSetter(device)(true, jest.fn())
      await jest.advanceTimersByTimeAsync(6000)

      ;(internals as unknown as { handleWebSocketUpdate: (p: object) => void })
        .handleWebSocketUpdate({ id: device.id, power: 'ON' })

      expect(externalLines()).toEqual([])
      await jest.advanceTimersByTimeAsync(WRITE_BUDGET_MS)
      await pending
    })

    it('does not log the re-read after a write that hit the budget', async () => {
      hangSetPower()
      const pending = internals.createPowerSetter(device)(true, jest.fn())
      await jest.advanceTimersByTimeAsync(WRITE_COALESCE_MS + WRITE_BUDGET_MS)
      await pending

      await jest.advanceTimersByTimeAsync(WRITE_FAILURE_RECHECK_MS)

      expect(mocks.mockClient.getDeviceStatus).toHaveBeenCalledTimes(1)
      expect(externalLines()).toEqual([])
    })
  })

  it('polls immediately when the WebSocket reconnects after a drop', async () => {
    internals.handleWsConnectionChange(true)
    await jest.advanceTimersByTimeAsync(0)
    expect(mocks.mockClient.getDeviceStatus).not.toHaveBeenCalled()

    internals.handleWsConnectionChange(false)
    internals.handleWsConnectionChange(true)
    await jest.advanceTimersByTimeAsync(0)

    expect(mocks.mockClient.getDeviceStatus).toHaveBeenCalledWith(device.id, 'test-token')
  })

  it('polls immediately after a deliberate reconnect too, and does not count it as a drop', async () => {
    const counted = internals as unknown as { notePushInterrupted: () => void; diagnostics: { wsReconnects: number } }
    internals.handleWsConnectionChange(true)
    counted.notePushInterrupted()
    internals.handleWsConnectionChange(true)
    await jest.advanceTimersByTimeAsync(0)

    expect(mocks.mockClient.getDeviceStatus).toHaveBeenCalledTimes(1)
    expect(counted.diagnostics.wsReconnects).toBe(0)
  })

  it('queues one resync when a reconnect lands during a running poll', async () => {
    let finishPoll: (() => void) | undefined
    const pollDevices = jest.fn()
      .mockImplementationOnce(() => new Promise<void>(resolve => { finishPoll = resolve }))
      .mockResolvedValue(undefined)
    internals.pollDevices = pollDevices

    internals.handleWsConnectionChange(false)
    internals.handleWsConnectionChange(true)
    internals.handleWsConnectionChange(false)
    internals.handleWsConnectionChange(true)
    expect(pollDevices).toHaveBeenCalledTimes(1)

    finishPoll?.()
    await jest.advanceTimersByTimeAsync(0)

    expect(pollDevices).toHaveBeenCalledTimes(2)
  })
})

describe('debug lines for device updates', () => {
  const device = { id: 'dev-1', name: 'Test Light', model: 'DW15S', serial: 'SERIAL-0001' }
  interface Internals {
    currentLoginResponse: { id: string; userId: string; ttl: number } | null
    residenceId: string | null
    handleWebSocketUpdate: (payload: object) => void
    pollDevices: () => Promise<void>
    cleanup: () => void
  }

  let mocks: ReturnType<typeof setupMocks>
  let internals: Internals

  beforeEach(() => {
    jest.clearAllMocks()
    mocks = setupMocks()
    const platform = new LevitonDecoraSmartPlatform(mocks.mockLog, { ...validConfig, loglevel: 'debug' }, mocks.mockAPI)
    const accessory = mockAccessory(device)
    const characteristic = accessory.getService().getCharacteristic() as MockCharacteristic
    characteristic.updateValue.mockImplementation((value: boolean | number) => {
      characteristic.value = value
      return characteristic
    })
    platform.configureAccessory(accessory)
    internals = platform as unknown as Internals
    internals.currentLoginResponse = { id: 'test-token', userId: 'user-123', ttl: -1 }
    internals.residenceId = 'residence-123'
  })

  afterEach(() => internals.cleanup())

  const updateLines = (): string[] => mocks.mockLog.mock.calls
    .map(([message]) => String(message))
    .filter(line => /^(Poll|WebSocket): /.test(line))

  it('labels a WebSocket update and leaves out missing values', () => {
    internals.handleWebSocketUpdate({ id: device.id, power: 'ON' })

    expect(updateLines()).toEqual(['WebSocket: Test Light (dev-1): ON'])
  })

  it('logs a status read only when it changes something', async () => {
    mocks.mockClient.getDeviceStatus.mockResolvedValue({ power: 'ON' })
    await internals.pollDevices()
    await internals.pollDevices()

    expect(updateLines()).toEqual(['Poll: Test Light (dev-1): ON'])
  })
})
