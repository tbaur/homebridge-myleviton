# Development Guide

This page is for people who want to change the code of homebridge-myleviton.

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

This is the main part of the plugin, the Homebridge platform.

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

The plugin works out where a change came from by looking at the fields of each WebSocket message:

- A cloud command has a `client_id` (only if an API client sent it), and its `dstStart`/`dstEnd` are zero.
- A switch report has `rssi`, `chgReason`, or a non-zero `dstStart`, and often all three.

`websocket.ts` passes on who sent the message (`sender`), the switch's `chgReason` (`changeReason`), and whether there was a `client_id` (`hasClientId`), but never the `client_id` value itself. `lastUpdated` gives the delivery time. `classifyPush` in `platform.ts` turns all of this into a label. See "Change Log Lines" in `docs/README-DETAILED.md` for the labels.

The **device models** are in `src/platform/device-models.ts`, and the platform imports them:

```typescript
// See device-models.ts — DIMMER_MODELS, OUTLET_MODELS, FAN_MODELS, etc.
```

### src/api/client.ts - API Client

Everything that goes to or comes from the Leviton cloud over REST goes through this client.

**Key Class: `LevitonApiClient`**

| Method | Purpose |
|--------|---------|
| `login(email, password)` | Sign in and get a token |
| `getResidentialPermissions(personId, token)` | Get the account permissions |
| `getResidentialAccount(accountId, token)` | Get the residence info of an account |
| `getDevices(residenceId, token)` | Get all devices of a residence |
| `getDeviceStatus(deviceId, token)` | Get the state of a device |
| `setDeviceState(deviceId, token, { power, brightness })` | Set power, level, or both in one request (used for HomeKit writes) |
| `setPower(deviceId, token, power)` | Turn a device on or off |
| `setBrightness(deviceId, token, brightness)` | Set the dimmer level |

### src/api/websocket.ts - WebSocket Client

Gets live updates about devices, and reconnects by itself.

**Key Class: `LevitonWebSocket`**

| Method | Purpose |
|--------|---------|
| `connect()` | Open the WebSocket connection |
| `close()` | Close the connection |
| `updateLoginResponse(loginResponse)` | Use the new sign-in after a token refresh |
| `forceReconnect()` | Close and reconnect (for example after a token refresh) |
| `pause()` | Close and stay disconnected until `forceReconnect()` (used when Leviton doesn't accept the token and the next sign-in fails too) |
| `isConnected` | Whether the socket is open (getter). It can be true before Leviton sends `ready` |
| `getStatus()` | The connection state, for diagnostics |

### src/ - TypeScript Modules

Modules that the rest of the code shares, all fully typed.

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
- `client.ts` - HTTP client with retries, rate limiting, and a circuit breaker
- `websocket.ts` - WebSocket that reconnects by itself
- `rate-limiter.ts` - Limits how many writes go out per minute
- `circuit-breaker.ts` - Keeps track of whether requests are failing
- `cache.ts` - Response cache with TTL/LRU
- `request-queue.ts` - Lets callers that ask for the same resource share one request that's already on its way

**Diagnostics** (`src/diagnostics/`):
- `collector.ts` - `DiagnosticsCollector`, which only reports something when you set `diagnosticsInterval`. It makes the regular health lines (deltas per interval, plus gauges), the start and stop lines with totals, and the p50/p95 API latency, and it decides whether health is degraded or has recovered. All of it only goes to the log, as text or JSON, and never to HomeKit.

**Utilities** (`src/utils/`):
- `validators.ts` - Checks input
- `sanitizers.ts` - Removes private data
- `retry.ts` - Retries with exponential backoff and jitter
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

No test calls the real API. The unit tests use mocks, and the integration tests use a fake Leviton server on your own machine. This is a simplified version of `tests/setup.js`:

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

The model lists are in `src/platform/device-models.ts`. If a model is in none of them, the plugin still shows it as a switch, and logs `Unknown device model '<model>' for <name>: treating it as a switch` at every startup.

1. **Add the model to the list for its type** in `src/platform/device-models.ts`:

```typescript
// Dimmers: On/Off and Brightness (Lightbulb service)
export const DIMMER_MODELS = [..., 'NEW_MODEL']

// Outlets: On/Off (Outlet service)
export const OUTLET_MODELS = [..., 'NEW_MODEL']

// Switches: On/Off (Switch service)
export const SWITCH_MODELS = [..., 'NEW_MODEL']
```

Fans go in `FAN_MODELS`, and motion sensor dimmers in `MOTION_DIMMER_MODELS`. A device with no on/off state, such as a button controller, goes in `CONTROLLER_MODELS`. The plugin finds such a device but doesn't add it to HomeKit.

2. **If the device needs a new service type**, add a setup method in `src/platform.ts`. Use `setupBasicService()` as the model:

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

Add the new part to `StateField` and `noteStateReport()`. Add the service to `attachCachedReadHandlers()` and `attachCachedWriteHandlers()`, which take care of an accessory from the cache until discovery has run.

3. **Route the new service type** in `setupService()` in `src/platform.ts`. Also add it to `DeviceType` in `src/types/index.ts`, and to `deviceTypeForModel()` in `src/platform/device-models.ts`. The diagnostics use those to count devices by type.

```typescript
} else if (NEW_DEVICE_MODELS.includes(model)) {
  await this.setupNewService(accessory, device, readStatus)
}
```

4. **Update the tests** in `tests/unit/platform.test.ts`. The routing tests read the model lists from `device-models.ts`, so you don't have to change them when you add a model to an existing list. Update the expected list in the "Device model constants" tests. A new service type needs its own routing test.

5. **Update the docs**:
   - The supported devices table in `README.md`
   - The device list in `docs/FEATURES.md`
   - The device tables in `docs/README-DETAILED.md`

6. **Rebuild `dist/`**: run `npm run build`, and commit the changed files under `dist/` in the same branch. The plugin runs from `dist/`, and CI fails when `dist/` doesn't match `src/` (see [RELEASING.md](RELEASING.md)).

## Code Style

### ESLint Rules

- `no-var`: use `const`/`let`
- `prefer-const`: use `const` for a variable that you don't reassign
- `no-unused-vars`: start the name of an unused variable with `_`

ESLint doesn't check `prefer-arrow-callback`, but please use arrow functions for callbacks.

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

For log tools that read JSON:

```json
{
  "structuredLogs": true
}
```

A line then looks like this:
```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","message":"..."}
```

### Common Issues

| Issue | Debug Steps |
|-------|-------------|
| Devices not discovered | Set `loglevel: debug`, and check the email and password |
| WebSocket disconnects | Check the network, and look at the reconnect lines in the log |
| Rate limiting | Look for a loop that sends too many writes, because the plugin's own limit only counts writes. If Leviton itself answers 429, poll less often |
| Circuit breaker open | Leviton may be down. The plugin keeps sending requests, and the circuit breaker closes once they work again |

## Pre-Release Testing

### Fault run and shadow upgrade

If you change how the plugin handles cloud failures, or change its accessories, two tools in [probes/release](probes/README.md#release-tools) check your version on a real Homebridge before it ships:

- `npm run fault-run -- --duration 2h` runs Homebridge with the plugin against the fake Leviton server, and causes failures on purpose: bursts of 502s, WebSocket drops, and revoked tokens. It checks that HomeKit agrees with every switch after each quiet period, and that every write that HomeKit reports as done reached the switch. Nothing leaves the machine.
- `npm run shadow-upgrade` runs a throwaway Homebridge that's never paired, first with the released version and then with yours, against the real account. It checks that the upgrade keeps the UUID, name, category, and services of every accessory.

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

Before you restart:
```bash
# Backup config
cp ~/.homebridge/config.json ~/.homebridge/config.json.backup
```

After you restart, check these:

| Check | How |
|-------|-----|
| The plugin loads | Look for "MyLevitonDecoraSmart" in the log |
| The plugin found your devices | Their names appear in the log |
| The accessories are still there | The Home app has the same devices in the same rooms |
| The controls work | Turn a light on and off |
| The WebSocket connects | There are "Socket" messages in the debug log |

### Rollback

```bash
# Uninstall GitHub version
sudo npm uninstall -g homebridge-myleviton

# Reinstall stable npm version
sudo npm install -g homebridge-myleviton@3.0.0
```

## CI/CD

### GitHub Actions

`.github/workflows/test.yml` runs on every push to `main` and on every pull request (the workflow has the current list of Node.js versions):
- Compiles the TypeScript, and checks that the committed `dist/` matches it
- Runs the linter (type-aware)
- Runs the strict type check of src, tests, and probes (`npm run typecheck`)
- Runs the tests with coverage
- Runs a security audit

### Release Process

release-please makes the releases, and CI publishes them. See [RELEASING.md](RELEASING.md).

## Dependencies

### Runtime
- `ws` - WebSocket client for live updates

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

