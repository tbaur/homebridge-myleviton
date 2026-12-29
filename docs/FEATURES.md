# Features

**homebridge-myleviton**

## Core Features

- ✅ Automatic device discovery from My Leviton cloud
- ✅ Real-time WebSocket updates for instant state sync
- ✅ Polling safety net (30s default, configurable), one request per residence for all its devices — also refreshes motion/occupancy
- ✅ Startup takes each device's state from the device list, with no request per device
- ✅ Automatic retry of transient network/5xx errors with exponential backoff
- ✅ Self-healing startup that retries discovery after a transient boot-time outage, also when only part of the account loaded
- ✅ Rate limiting for write operations (300/min)
- ✅ Response caching (2s TTL)
- ✅ Request deduplication
- ✅ API request timeouts (10s)
- ✅ HomeKit writes bounded at 8s (under HomeKit's 9s limit), with a device re-read after a failed write
- ✅ Immediate state resync after a WebSocket reconnect
- ✅ Circuit breaker that logs when Leviton requests start failing and recover, without stopping requests
- ✅ Per-account isolation of circuit breaker, rate limiter, and cache
- ✅ Accessories come from Homebridge's own cache at startup, and show No Response until Leviton reports their state
- ✅ No Response instead of an old state once Leviton has been out of reach for about 4 minutes
- ✅ Optional cloud-connectivity status sensor (HomeKit contact sensor)
- ✅ Optional homebridge-pagerduty signals (`cloud-offline` and `auth-failed`)
- ✅ Optional diagnostics subsystem (health heartbeat, boot/shutdown snapshots, one warning when health becomes degraded — logs/JSON only)
- ✅ Structured JSON logging (optional)
- ✅ Token auto-refresh before expiry and on 401
- ✅ Homebridge v2.0+ support
- ✅ Node.js 22, 24 and 26 support

## Supported Devices

| Type | Models |
|------|--------|
| **Dimmers** | DW6HD, D26HD, DN6HD, DW1KD, DW3HL, D23LP, DWVAA, D2ELV, D2710 |
| **Motion Sensor Dimmers** | D2MSD (dimmer + motion sensor in HomeKit) |
| **Outlets** | DW15P, DW15A, DW15R, D215P, D215O |
| **Fans** | DW4SF, D24SF |
| **Switches** | DW15S, D215S, D315S |
| **Controllers** | DW4BC (skipped - no controllable state) |

## Architecture

```
homebridge-myleviton/
├── src/
│   ├── index.ts          # Homebridge entry point
│   ├── platform.ts       # Platform plugin (device discovery, HomeKit services)
│   ├── api/              # API client, cache, rate-limiter, circuit-breaker, websocket
│   ├── utils/            # Validators, sanitizers, retry, logger
│   ├── errors/           # Structured error hierarchy
│   └── types/            # TypeScript type definitions
├── dist/                 # Compiled JavaScript (auto-generated)
└── tests/
    └── unit/*.test.ts    # Unit tests (coverage includes platform.ts)
    └── integration/      # Smoke tests (no live API)
```

## Quality

- Comprehensive unit test suite (coverage includes `platform.ts`; see the `npm test` report)
- ESLint with zero warnings
- TypeScript strict mode
- Full JSDoc documentation
