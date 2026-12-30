# Features

**homebridge-myleviton**

## Core Features

- ✅ Finds the devices in your My Leviton account by itself
- ✅ Shows changes right away, through a live WebSocket connection
- ✅ As a safety net, polls the state of every device, motion and occupancy included, with one request per residence for all its devices (by default every 30s while the WebSocket is down, configurable)
- ✅ Takes each device's state at startup from the device list, so it doesn't send a request for each device
- ✅ Repeats a request that failed with a network or 5xx error, and waits longer each time
- ✅ Tries discovery again if Leviton can't be reached at startup, or if only part of the account loaded
- ✅ Sends at most 300 changes a minute
- ✅ Keeps the answer to a single-device read for 2s
- ✅ Sends one request when the same device is read twice at the same time
- ✅ Waits at most 10s for an answer from the API (by default)
- ✅ Finishes a change from HomeKit within 8s (HomeKit's limit is 9s), and reads the device again if the change failed
- ✅ Reads every device again right after the WebSocket reconnects
- ✅ Logs when requests to Leviton start failing and when they work again, and keeps sending them (circuit breaker)
- ✅ Gives each account its own circuit breaker, rate limiter, and cache
- ✅ Takes the accessories from Homebridge's own cache at startup, and shows No Response until Leviton reports their state
- ✅ Shows No Response instead of an old state once Leviton has been out of reach for about 4 minutes
- ✅ Optional: a HomeKit contact sensor that shows whether the Leviton cloud can be reached
- ✅ Optional: signals for homebridge-pagerduty (`cloud-offline` and `auth-failed`)
- ✅ Optional: diagnostics, with a regular health line, a summary at startup and shutdown, and one warning when health becomes degraded. They only go to the log, as text or JSON
- ✅ Optional: the log as JSON
- ✅ Gets a new token before the old one expires, and when Leviton answers 401 or 403
- ✅ Works with Homebridge v2.0 and later
- ✅ Works with Node.js 22, 24 and 26

## Supported Devices

| Type | Models |
|------|--------|
| **Dimmers** | DW6HD, D26HD, DN6HD, DW1KD, DW3HL, D23LP, DWVAA, D2ELV, D2710 |
| **Motion Sensor Dimmers** | D2MSD (dimmer + motion sensor in HomeKit) |
| **Outlets** | DW15P, DW15A, DW15R, D215P, D215O |
| **Fans** | DW4SF, D24SF |
| **Switches** | DW15S, D215S, D315S |
| **Controllers** | DW4BC (skipped, because there's no state to control) |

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

- A full set of unit tests (the coverage includes `platform.ts`, see the `npm test` report)
- No ESLint warnings
- TypeScript strict mode
- Full JSDoc documentation
