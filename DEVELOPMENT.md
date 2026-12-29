# Development Guide

Developer documentation for homebridge-myleviton.

## Architecture Overview

```
┌───────────────────────────────────────────────────────────┐
│                      Homebridge                           │
│  ┌─────────────────────────────────────────────────────┐  │
│  │           src/platform.ts (Platform)                │  │
│  │  • LevitonDecoraSmartPlatform class                 │  │
│  │  • Device discovery & accessory management          │  │
│  │  • HomeKit service setup (Lightbulb, Fan, etc.)     │  │
│  │  • Characteristic handlers (set power/brightness)    │  │
│  └──────────────────────┬──────────────────────────────┘  │
│                         │                                 │
│  ┌──────────────────────▼──────────────────────────────┐  │
│  │          src/api/client.ts (API Client)             │  │
│  │  • Leviton cloud API interaction                    │  │
│  │  • Rate limiting, caching, circuit breaker          │  │
│  └──────────────────────┬──────────────────────────────┘  │
│                         │                                 │
│  ┌──────────────────────▼──────────────────────────────┐  │
│  │        src/api/websocket.ts (WebSocket)             │  │
│  │  • Real-time device updates                         │  │
│  │  • Auto-reconnection with backoff                   │  │
│  └─────────────────────────────────────────────────────┘  │
│                                                           │
└─────────────────────────┬─────────────────────────────────┘
                          │
              ┌───────────▼───────────┐
              │   my.leviton.com      │
              │   • REST API          │
              │   • WebSocket         │
              └───────────────────────┘
```

## File Structure

```
homebridge-myleviton/
├── src/                  # TypeScript source (compiled to dist/)
│   ├── index.ts          # Homebridge entry point
│   ├── platform.ts       # Platform plugin (HomeKit integration)
│   ├── platform/         # Device model registry (single source of truth)
│   │   └── device-models.ts
│   ├── types/            # Type definitions
│   ├── errors/           # Structured error hierarchy
│   ├── api/              # API client components
│   │   ├── client.ts     # HTTP client with rate limiting, caching
│   │   ├── websocket.ts  # WebSocket client with auto-reconnect
│   │   ├── rate-limiter.ts
│   │   ├── circuit-breaker.ts
│   │   ├── cache.ts
│   │   └── request-queue.ts
│   ├── diagnostics/      # Opt-in health/activity diagnostics
│   │   └── collector.ts  # DiagnosticsCollector (heartbeats, snapshots, rollup)
│   └── utils/            # Utility functions
│       ├── validators.ts
│       ├── sanitizers.ts
│       ├── retry.ts
│       └── logger.ts
├── dist/                 # Compiled JavaScript (auto-generated)
├── tests/
│   ├── setup.js          # Jest setup
│   ├── unit/             # Unit tests (coverage includes platform.ts)
│   │   └── *.test.ts
│   ├── integration/      # Scenario tests against the fake Leviton server (no live API)
│   └── support/          # The fake Leviton server and test helpers
├── probes/               # Cloud probes and release checks; not published (see probes/README.md)
│   ├── lib/              # Shared code: options, sign-in, requests, redaction, output
│   └── release/          # Fault run and shadow upgrade
├── config.schema.json    # Homebridge UI configuration schema
├── package.json          # Dependencies and scripts
├── tsconfig.json         # TypeScript configuration (builds src)
├── tsconfig.test.json    # Strict type check of src and tests; used by Jest and ESLint
├── probes/tsconfig.json  # Strict type check of the probes (JavaScript with // @ts-check)
├── jest.config.js        # Test configuration
├── eslint.config.js      # Linting rules (flat config, type-aware)
└── docs/                 # Additional documentation
```

## Core Components

### src/platform.ts - Platform Plugin

The main Homebridge platform implementation.

**Key Class: `LevitonDecoraSmartPlatform`**

```typescript
// Lifecycle
constructor(log, config, api)     // Initialize platform
initialize()                       // Called on didFinishLaunching
rediscover()                      // Runs discovery again after a partial one
cleanup()                         // Called on shutdown

// Device Management
discoverDevices()                 // Discover devices from API
addAccessory(device)              // Register device with Homebridge
configureAccessory(accessory)     // Restore cached accessory
setupService(accessory)           // Configure HomeKit service

// Service Setup (by device type — token is in-memory, not passed to setup methods)
setupLightbulbService(accessory, device)
setupFanService(accessory, device)
setupBasicService(accessory, device, ServiceType)
setupMotionDimmerService(accessory, device)

// Characteristic Handlers (state is pushed via updateValue; reads are answered from memory)
createPowerSetter(device)
createLevelSetter(device)
answerReads(characteristic, device, field)  // The value, or No Response when it is not current
isStateCurrent(deviceId, field)   // Whether Leviton reported it in this run and recently enough
isCoveredByPush(deviceId, reportedAt) // Whether the WebSocket would have delivered any change since

// Real-time Updates
handleWebSocketUpdate(payload)    // WebSocket update handler
classifyPush(deviceId, payload, receivedAt) // Source label for a WebSocket update
applyDeviceUpdate(payload, origin, reportedAt) // Apply a push or status read and log its source
isStaleStatus(deviceId, requestedAt, status) // Drop a status read older than the last push
```

Change sources come from the fields of each WebSocket message. A cloud command has `client_id` (API clients only) and zeroed `dstStart`/`dstEnd`. A switch report has `rssi`, `chgReason`, or a non-zero `dstStart`, and often all three. `websocket.ts` passes on who sent the message (`sender`), the switch's `chgReason` (`changeReason`), and whether a `client_id` was present (`hasClientId`), never the `client_id` value. `lastUpdated` gives the delivery time. `classifyPush` in `platform.ts` turns these into a label. See "Change Log Lines" in `docs/README-DETAILED.md` for the labels.

**Device models** live in `src/platform/device-models.ts` (imported by the platform):

```typescript
// See device-models.ts — DIMMER_MODELS, OUTLET_MODELS, FAN_MODELS, etc.
```

### src/api/client.ts - API Client

Handles all communication with the Leviton cloud.

**Key Class: `LevitonApiClient`**

| Method | Purpose |
|--------|---------|
| `login(email, password)` | Authenticate and get token |
| `getResidentialPermissions(personId, token)` | Get account permissions |
| `getResidentialAccount(accountId, token)` | Get residence info |
| `getDevices(residenceId, token)` | Fetch all devices |
| `getDeviceStatus(deviceId, token)` | Get device state |
| `setDeviceState(deviceId, token, { power, brightness })` | Set power, level, or both in one request (used for HomeKit writes) |
| `setPower(deviceId, token, power)` | Turn device on/off |
| `setBrightness(deviceId, token, brightness)` | Set dimmer level |

### src/api/websocket.ts - WebSocket Client

Real-time device updates with auto-reconnection.

**Key Class: `LevitonWebSocket`**

| Method | Purpose |
|--------|---------|
| `connect()` | Establish WebSocket connection |
| `close()` | Close connection |
| `updateLoginResponse(loginResponse)` | Update auth after token refresh |
| `forceReconnect()` | Close and reconnect (e.g. after token refresh) |
| `pause()` | Close and stay disconnected until `forceReconnect()` (used while Leviton rejects the sign-in) |
| `isConnected` | Whether the socket is open (getter); can be true before Leviton sends `ready` |
| `getStatus()` | Connection state for diagnostics |

### src/ - TypeScript Modules

Reusable utility modules with full type safety.

**Error Hierarchy** (`src/errors/`):
```typescript
LevitonError (base)
├── AuthenticationError
├── RateLimitError
├── NetworkError
│   └── TimeoutError
├── ApiParseError
├── ApiResponseError
├── ConfigurationError
└── ValidationError
```

**API Components** (`src/api/`):
- `client.ts` - HTTP client with retry, rate limiting, circuit breaker
- `websocket.ts` - WebSocket with auto-reconnection
- `rate-limiter.ts` - Token bucket algorithm
- `circuit-breaker.ts` - Failure protection
- `cache.ts` - TTL/LRU response cache
- `request-queue.ts` - Shares one in-flight request among callers asking for the same resource

**Diagnostics** (`src/diagnostics/`):
- `collector.ts` - `DiagnosticsCollector`: opt-in (`diagnosticsInterval`) health heartbeats (per-interval deltas + gauges), cumulative boot/shutdown snapshots, p50/p95 API latency, and degraded/recovered health rollup. Logs/JSON only; never surfaced in HomeKit.

**Utilities** (`src/utils/`):
- `validators.ts` - Input validation
- `sanitizers.ts` - Security sanitization
- `retry.ts` - Exponential backoff with jitter
- `logger.ts` - Structured logging

## Development Workflow

### Setup

```bash
git clone https://github.com/tbaur/homebridge-myleviton.git
cd homebridge-myleviton
npm install
```

### Build TypeScript

```bash
npm run build           # Compile once
npm run build:watch     # Watch mode
npm run clean           # Remove dist/
```

### Running Tests

```bash
npm test              # Run all tests with coverage
npm run test:unit     # Run TypeScript unit tests only
npm run test:watch    # Watch mode
npm run lint          # ESLint check, with type-aware rules
npm run lint:fix      # Auto-fix lint issues
npm run typecheck     # Strict type check of src and tests
```

### Test Structure

Tests are fully mocked - no real API calls:

```javascript
// tests/setup.js - Validates test environment
if (process.env.NODE_ENV !== 'test') {
  throw new Error('Tests must run in test environment')
}

// Homebridge mocks
const mockService = { Switch: 'Switch', Lightbulb: 'Lightbulb', ... }
const mockCharacteristic = { On: 'On', Brightness: 'Brightness', ... }

// Timer mocking for clean test exit
global.testIntervals = []
const originalSetInterval = global.setInterval
global.setInterval = (fn, delay) => {
  const id = originalSetInterval(fn, delay)
  global.testIntervals.push(id)
  return id
}
```

### Coverage Thresholds

```javascript
// jest.config.js
coverageThreshold: {
  global: {
    branches: 80,
    functions: 80,
    lines: 80,
    statements: 80,
  },
}
```

## Adding New Device Support

The model lists live in `src/platform/device-models.ts`. A model that is in none of them is still exposed as a switch, and the plugin logs `Unknown device model '<model>' for <name>: treating it as a switch` at every startup.

1. **Add the model to the list for its type** in `src/platform/device-models.ts`:

```typescript
// Dimmers: On/Off and Brightness (Lightbulb service)
export const DIMMER_MODELS = [..., 'NEW_MODEL']

// Outlets: On/Off (Outlet service)
export const OUTLET_MODELS = [..., 'NEW_MODEL']

// Switches: On/Off (Switch service)
export const SWITCH_MODELS = [..., 'NEW_MODEL']
```

Fans go in `FAN_MODELS` and motion sensor dimmers in `MOTION_DIMMER_MODELS`. A device with no on/off state, such as a button controller, goes in `CONTROLLER_MODELS`: the plugin discovers it but does not add it to HomeKit.

2. **If the device needs a new service type**, add a setup method in `src/platform.ts`, modeled on `setupBasicService()`:

```typescript
private async setupNewService(accessory: PlatformAccessory, device: DeviceInfo, readStatus = true): Promise<void> {
  const serviceName = this.getHapDeviceName(device)
  const existingService = this.getServiceOfType(accessory, hap.Service.NewType)
  const cachedStatus = existingService ? this.getCurrentServiceStatus(existingService) : undefined
  const status = await this.getStatus(device, cachedStatus, readStatus)
  const service = existingService || accessory.addService(hap.Service.NewType, serviceName)
  this.syncServiceName(service, serviceName)

  // Reads are answered from memory: the value is kept current by WebSocket + polling via updateValue()
  const char = service.getCharacteristic(hap.Characteristic.X)
  this.answerReads(char, device, 'x')
  char.removeAllListeners('set')
  char.on('set', this.createXSetter(device))
  // Only what Leviton reported: never push a default for a part that is not known
  if (status.x !== undefined) {
    char.updateValue(status.x)
  }
}
```

Add the new part to `StateField` and `noteStateReport()`, and the service to `attachCachedReadHandlers()` and `attachCachedWriteHandlers()`, which cover an accessory from the cache until discovery has run.

3. **Route the new service type** in `setupService()` in `src/platform.ts`. Also add it to `DeviceType` in `src/types/index.ts` and to `deviceTypeForModel()` in `src/platform/device-models.ts`, which diagnostics use to count devices by type.

```typescript
} else if (NEW_DEVICE_MODELS.includes(model)) {
  await this.setupNewService(accessory, device, readStatus)
}
```

4. **Update the tests** in `tests/unit/platform.test.ts`. The routing tests read the model lists from `device-models.ts`, so a new model in an existing list gets its routing test with no change. Update the expected list in the "Device model constants" tests. A new service type needs its own routing test.

5. **Update the documentation**:
   - `README.md` supported devices table
   - `docs/FEATURES.md` device list
   - `docs/README-DETAILED.md` device tables

6. **Rebuild `dist/`**: run `npm run build` and commit the changed files under `dist/` in the same branch. The plugin runs from `dist/`, and CI fails when `dist/` does not match `src/` (see [RELEASING.md](RELEASING.md)).

## Code Style

### ESLint Rules

- `no-var` - Use `const`/`let`
- `prefer-const` - Use `const` when not reassigned
- `prefer-arrow-callback` - Arrow functions for callbacks
- `no-unused-vars` - Prefix unused with `_`

### Conventions

```javascript
// Constants at top of file
const SOME_CONSTANT = 'value'

// Classes use PascalCase
class MyClass {}

// Functions/methods use camelCase
function myFunction() {}

// Private methods prefixed with _
_privateMethod() {}

// JSDoc for public APIs
/**
 * Description
 * @param {string} param - Description
 * @returns {Promise<Object>}
 */
```

## Debugging

### Enable Debug Logs

```json
{
  "platforms": [{
    "platform": "MyLevitonDecoraSmart",
    "loglevel": "debug"
  }]
}
```

### Structured Logging

For log aggregation tools:

```json
{
  "structuredLogs": true
}
```

Output format:
```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","message":"..."}
```

### Common Issues

| Issue | Debug Steps |
|-------|-------------|
| Devices not discovered | Check `loglevel: debug`, verify credentials |
| WebSocket disconnects | Check network, review reconnection logs |
| Rate limiting | Reduce polling, check for loops |
| Circuit breaker open | API may be down, wait for reset |

## Pre-Release Testing

### Fault run and shadow upgrade

For a change to how the plugin handles cloud failures, or to its accessories, two tools in [probes/release](probes/README.md#release-tools) check the candidate on a real Homebridge before it ships:

- `npm run fault-run -- --duration 2h` runs Homebridge with the plugin against the fake Leviton server, with injected failures: 502 bursts, WebSocket drops and revoked tokens. It checks that HomeKit agrees with every switch after each quiet period, and that every write HomeKit reports as done reached the switch. Nothing leaves the machine.
- `npm run shadow-upgrade` runs a throwaway Homebridge that is never paired, with the released version and then the candidate, against the real account. It checks that the upgrade keeps every accessory's UUID, name, category and services.

### Probes

The probes in [probes/](probes/README.md) measure how the My Leviton cloud behaves from your own network: availability, load balancer failures, retries, data freshness, sign-in and the WebSocket.

### Install from GitHub

```bash
# Install directly from GitHub
sudo npm install -g github:tbaur/homebridge-myleviton

# Or specific branch/commit
sudo npm install -g github:tbaur/homebridge-myleviton#main
```

### Install from Local Clone

```bash
cd /tmp
git clone https://github.com/tbaur/homebridge-myleviton.git
cd homebridge-myleviton
npm run build  # Compile TypeScript
sudo npm install -g .
```

### Validation Checklist

Before restart:
```bash
# Backup config
cp ~/.homebridge/config.json ~/.homebridge/config.json.backup
```

After restart, verify:

| Check | How |
|-------|-----|
| Plugin loads | Look for "MyLevitonDecoraSmart" in logs |
| Devices discovered | Device names appear in logs |
| Accessories persist | Same devices in Home app, same rooms |
| Controls work | Toggle a light on/off |
| WebSocket connects | "Socket" messages in debug logs |

### Rollback

```bash
# Uninstall GitHub version
sudo npm uninstall -g homebridge-myleviton

# Reinstall stable npm version
sudo npm install -g homebridge-myleviton@3.0.0
```

## CI/CD

### GitHub Actions

`.github/workflows/test.yml` runs on push/PR (see the workflow for the current Node.js matrix):
- TypeScript compilation, and a check that the committed `dist/` matches it
- Linting (type-aware)
- Strict type check of src, tests and probes (`npm run typecheck`)
- Tests with coverage
- Security audit

### Release Process

Releases are automated with release-please and published from CI. See [RELEASING.md](RELEASING.md).

## Dependencies

### Runtime
- `ws` - WebSocket client for real-time updates

### Development
- `typescript` - TypeScript compiler
- `ts-jest` - TypeScript Jest transformer
- `@types/node` - Node.js type definitions
- `@types/jest` - Jest type definitions
- `@types/ws` - WebSocket type definitions
- `jest` - Testing framework
- `eslint` - Linting
- `globals` - ESLint globals

## Resources

- [Homebridge Plugin Development](https://developers.homebridge.io/)
- [HomeKit Accessory Protocol](https://developer.apple.com/homekit/)

