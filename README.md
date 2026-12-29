# homebridge-myleviton

[![Tests](https://github.com/tbaur/homebridge-myleviton/actions/workflows/test.yml/badge.svg)](https://github.com/tbaur/homebridge-myleviton/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/homebridge-myleviton?style=flat-square)](https://www.npmjs.com/package/homebridge-myleviton)
[![npm downloads](https://img.shields.io/npm/dt/homebridge-myleviton?style=flat-square)](https://www.npmjs.com/package/homebridge-myleviton)
[![Node.js](https://img.shields.io/badge/node-22%20%7C%7C%2024%20%7C%7C%2026-green)](https://nodejs.org)
[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-myleviton.json&style=flat)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![Homebridge](https://img.shields.io/badge/homebridge-2.x-purple)](https://homebridge.io)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Control your **My Leviton Decora Smart** WiFi devices through Apple HomeKit using Homebridge.

## Features

### Device Control
- **Automatic Discovery** — Instantly finds all devices from your My Leviton account
- **Full Dimmer Support** — On/off and brightness control (1-100%)
- **Fan Speed Control** — Continuous rotation speed via HomeKit slider (0–100%)
- **Switches & Outlets** — On/off control for all switch and outlet types
- **Motion Sensors** — D2MSD motion dimmers expose both dimmer and motion sensor

### Reliability
- **Real-Time Updates** — Instant state sync via WebSocket
- **Automatic State Sync** — Re-reads every device's state as a safety net, in one request per home: every 30 seconds while the live connection is down, every 2 minutes while it is up, and every 90 seconds when it leaves a device out (also refreshes motion/occupancy)
- **Automatic Retry** — Transient network and 5xx errors are retried with exponential backoff
- **Self-Healing Startup** — Retries device discovery after a transient outage at boot, also when only part of your account loaded, instead of waiting for a restart
- **Rate Limiting** — Prevents API throttling (300 requests/minute)
- **Circuit Breaker** — Notices when Leviton requests start failing and logs it, and when they work again; requests keep going, because during a load balancer burst about half still succeed
- **Auto-Reconnect** — Automatically recovers from connection issues, then re-reads device state to catch changes made while disconnected
- **Bounded Writes** — HomeKit commands finish within 8 seconds with the real result, with up to 5 attempts in that time, each waiting up to 2.5 seconds; Home never shows a change that Leviton didn't confirm
- **Account Isolation** — Each configured account has its own circuit breaker, rate limiter, and cache
- **No Stale State** — Home shows No Response, not an old state, until Leviton has reported a device after a restart, and again once a device has had neither a live connection nor a working check for about 4 minutes. Rooms, scenes and automations stay as they are
- **Token Auto-Refresh** — Refreshes tokens so you stay signed in
- **Connectivity Sensor** *(optional)* — Exposes a HomeKit contact sensor that reports whether the plugin can reach the Leviton cloud, so you can alert or automate on outages
- **Diagnostics** *(optional)* — Opt-in health/activity heartbeat, boot/shutdown snapshots, and degraded/recovered transitions logged to Homebridge (logs/JSON only, never in HomeKit)
- **PagerDuty Signals** *(optional)* — Pages through [homebridge-pagerduty](https://github.com/tbaur/homebridge-pagerduty) when the Leviton cloud stays unreachable or Leviton rejects the sign-in. See [setup](docs/README-DETAILED.md#pagerduty-signals-optional)

### Quality
- **Tested** — Unit and integration tests, with coverage reported by `npm test` (includes `platform.ts`)
- **Child Bridge Support** — Run as isolated bridge for maximum stability
- **Flexible Logging** — Debug, info, warn, error levels + JSON structured logs
- **No Analytics** — Zero tracking or data collection
- **Well Documented** — Detailed docs for users and developers

## Quick Start

### 1. Install

**Homebridge UI** (recommended):  
Plugins → Search `homebridge-myleviton` → Install

**Command line:**
```bash
npm install -g homebridge-myleviton
```

### 2. Configure

Add to your Homebridge config:

```json
{
  "platforms": [
    {
      "platform": "MyLevitonDecoraSmart",
      "name": "My Leviton",
      "email": "user@example.com",
      "password": "yourpassword"
    }
  ]
}
```

### 3. Restart Homebridge

Your devices will appear in the Home app automatically.

## Supported Devices

| Type | Examples |
|------|----------|
| **Dimmers** | DW6HD, D26HD, DN6HD, DW1KD, DW3HL, D23LP, DWVAA, D2ELV, D2710 |
| **Switches** | DW15S, D215S, D315S |
| **Outlets** | DW15P, DW15A, DW15R, D215P, D215O |
| **Fans** | DW4SF, D24SF |
| **Motion Dimmers** | D2MSD |

## Configuration Options

`name` is required and identifies this plugin instance in logs. The settings page fills in "My Leviton"; a hand-written `config.json` must include `name`, or the plugin does not start.

| Option | Required | Description |
|--------|:--------:|-------------|
| `name` | ✓ | Plugin instance name shown in Homebridge logs |
| `email` | ✓ | My Leviton account email |
| `password` | ✓* | My Leviton account password. Leave empty if `MYLEVITON_PASSWORD` is set |
| `loglevel` | | `debug`, `info` (default), `warn`, `error` |
| `pollInterval` | | Seconds between state checks while the live connection is down (default: 30) |
| `connectedPollInterval` | | Seconds between state checks while the live connection is up (default: 120) |
| `connectionTimeout` | | Timeout in ms for sign-in, reads and the WebSocket (default: 10000). HomeKit writes always wait up to 2.5 s per attempt |
| `excludedModels` | | Device models to skip, e.g. `["DW15P"]` |
| `excludedSerials` | | Device serials to skip |
| `removeMissingDevices` | | Remove the HomeKit accessory of a device that left your My Leviton account, once it has been missing at two startups at least 24 hours apart (default: on). If more than 3 are due at one startup, none are removed and the log names them |
| `structuredLogs` | | Output logs as JSON for log aggregation tools |
| `connectivitySensor` | | Expose a HomeKit contact sensor for Leviton cloud reachability (default: off) |
| `connectivitySensorName` | | Name for the connectivity sensor (default: "Leviton Cloud") |
| `diagnosticsInterval` | | Seconds between diagnostics health heartbeats in the logs; `0` disables (default), else `30`–`3600` |
| `pagerdutySignals` | | Send alert conditions to homebridge-pagerduty (default: off). See [PagerDuty Signals](docs/README-DETAILED.md#pagerduty-signals-optional) |

\* Leave the password field empty when `MYLEVITON_PASSWORD` is set. The environment variable is used in memory and is not written into `config.json`.

## Not Working?

1. **Check credentials** — Must match the My Leviton app exactly
2. **Check device status** — Devices must be online in My Leviton app
3. **Enable debug logs** — Set `"loglevel": "debug"` and restart
4. **Restart Homebridge** — Required after any config change

## Security

Leviton's API has no OAuth or scoped tokens, so this plugin needs your **actual My Leviton account password**. Homebridge stores plugin config in plain text, which means a password entered in the settings page lives unencrypted in `config.json` on the Homebridge host — this is a Homebridge limitation, not something the plugin can encrypt away (the process needs the cleartext to log in).

What this means for you:

- **Secure the Homebridge host.** Anyone who can read files on it can read a password stored in `config.json`. Use disk encryption and restrict OS accounts where practical.
- **Prefer `MYLEVITON_PASSWORD`.** Set that environment variable and leave the password field empty. The plugin uses it in memory and does not copy it onto the Homebridge config object, so a later settings save cannot write it into `config.json`.
- **Consider a dedicated Leviton account** for HomeKit so the bridge isn't holding your primary credentials.
- **Scrub before sharing.** When posting logs or sharing backups, redact both `config.json` and `~/.homebridge/accessories/cachedAccessories`.

The plugin itself talks to Leviton over TLS only (`https`/`wss`), redacts passwords, tokens, and emails from its logs, leaves out the ids of your account and residences, and does not persist the auth token to disk. In the Homebridge accessory cache it keeps only each device's id, name, serial number, model, manufacturer and firmware version. Leviton's device record also holds your home's location, each switch's network addresses and its Matter setup codes; none of those are saved. Any that an older version saved are removed from the cache file at the next startup; Homebridge's backup copy of that file (`accessories/.cachedAccessories.bak`) still holds them until the startup after that, and backups made earlier keep them.

## Requirements

- Homebridge 2.x
- Node.js 22, 24, or 26
- My Leviton account with registered devices

## More Info

- [Details](docs/README-DETAILED.md)
- [Report Issues](https://github.com/tbaur/homebridge-myleviton/issues)
- [Changelog](CHANGELOG.md)

## Trademarks

homebridge-myleviton is an independent project. It is not affiliated with or endorsed by Leviton. Leviton, Decora, Decora Smart, and My Leviton are trademarks of Leviton Manufacturing Co., Inc.

## License

Copyright 2026 tbaur

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) file for details.
