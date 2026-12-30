# homebridge-myleviton

[![Tests](https://github.com/tbaur/homebridge-myleviton/actions/workflows/test.yml/badge.svg)](https://github.com/tbaur/homebridge-myleviton/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/homebridge-myleviton?style=flat-square)](https://www.npmjs.com/package/homebridge-myleviton)
[![npm downloads](https://img.shields.io/npm/dt/homebridge-myleviton?style=flat-square)](https://www.npmjs.com/package/homebridge-myleviton)
[![Node.js](https://img.shields.io/badge/node-22%20%7C%7C%2024%20%7C%7C%2026-green)](https://nodejs.org)
[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-myleviton.json&style=flat)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![Homebridge](https://img.shields.io/badge/homebridge-2.x-purple)](https://homebridge.io)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Control your **My Leviton Decora Smart** Wi-Fi devices with Apple HomeKit, through Homebridge.

## Features

### Device Control
- **Automatic Discovery:** finds the devices in your My Leviton account by itself
- **Full Dimmer Support:** on, off, and brightness from 1 to 100%
- **Fan Speed Control:** set the speed with the slider in HomeKit, from 0 to 100%
- **Switches & Outlets:** on and off, for all switch and outlet types
- **Motion Sensors:** a D2MSD motion dimmer shows up in HomeKit as both a dimmer and a motion sensor

### Reliability
- **Real-Time Updates:** the plugin has a live connection (WebSocket) to Leviton, so Home shows a change right away
- **Automatic State Sync:** as a safety net, the plugin also reads the state of every device again, motion and occupancy included, with one request per home. It does that every 30 seconds while the live connection is down, every 2 minutes while it's up, and every 90 seconds when the live connection leaves a device out
- **Automatic Retry:** if a request fails because of a network problem or a 5xx error from Leviton, the plugin tries again, and waits longer each time
- **Self-Healing Startup:** if Leviton can't be reached when Homebridge starts, or only part of your account loads, the plugin keeps trying until it works. You don't have to restart
- **Rate Limiting:** the plugin sends at most 300 changes a minute, so that Leviton doesn't start refusing them
- **Circuit Breaker:** the plugin logs when requests to Leviton start failing, and when they work again. It keeps sending requests in the meantime, because about half of them still succeed while Leviton's load balancer has a burst of failures
- **Auto-Reconnect:** if the live connection drops, the plugin reconnects by itself, then reads every device again to catch what changed in the meantime
- **Bounded Writes:** a change you make in HomeKit finishes within 8 seconds, with the real result. In that time, the plugin tries up to 5 times and waits up to 2.5 seconds for each answer. Home never shows a change that Leviton didn't confirm
- **Account Isolation:** each account you configure has its own circuit breaker, rate limiter, and cache
- **No Stale State:** after a restart, Home shows No Response for a device until Leviton has reported it, and not an old state. It shows No Response again once a device has had neither a live connection nor a working check for about 4 minutes. Your rooms, scenes, and automations stay as they are
- **Token Auto-Refresh:** the plugin gets a new token before the old one expires, so you stay signed in
- **Connectivity Sensor** *(optional)*: adds a HomeKit contact sensor that shows whether the plugin can reach the Leviton cloud, so you can set up an alert or an automation for outages
- **Diagnostics** *(optional)*: logs a regular health line, a summary when the plugin starts and stops, and a warning when its health becomes degraded. This only goes to the log, as text or JSON, and never to HomeKit
- **PagerDuty Signals** *(optional)*: pages you through [homebridge-pagerduty](https://github.com/tbaur/homebridge-pagerduty) when the Leviton cloud stays out of reach, or when Leviton rejects the sign-in. See [how to set it up](docs/README-DETAILED.md#pagerduty-signals-optional)

### Quality
- **Tested:** there are unit and integration tests, and `npm test` reports the coverage, `platform.ts` included
- **Child Bridge Support:** you can run the plugin in its own bridge, which is the most stable way
- **Flexible Logging:** there are four levels (debug, info, warn, error), and JSON logs if you want them
- **No Analytics:** the plugin doesn't track you or collect data
- **Well Documented:** there are detailed docs for users and developers

## Quick Start

### 1. Install

**Homebridge UI** (recommended):  
Open Plugins, search for `homebridge-myleviton`, and install it.

**Command line:**
```bash
npm install -g homebridge-myleviton
```

### 2. Configure

Add this to your Homebridge config:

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

`name` is required. It's the name you see in the Homebridge log. The settings page fills in "My Leviton". If you write `config.json` by hand, you have to include `name`, or the plugin doesn't start.

| Option | Required | Description |
|--------|:--------:|-------------|
| `name` | ✓ | The name you see in the Homebridge log |
| `email` | ✓ | The email of your My Leviton account |
| `password` | ✓* | The password of your My Leviton account. Leave it empty if `MYLEVITON_PASSWORD` is set |
| `loglevel` | | `debug`, `info` (default), `warn`, `error` |
| `pollInterval` | | Seconds between state checks while the live connection is down (default: 30) |
| `connectedPollInterval` | | Seconds between state checks while the live connection is up (default: 120) |
| `connectionTimeout` | | How long to wait, in ms, for sign-in, reads, and the WebSocket (default: 10000). A change from HomeKit always waits up to 2.5 s per attempt |
| `excludedModels` | | Device models to leave out of HomeKit, such as `["DW15P"]` |
| `excludedSerials` | | Serial numbers of devices to leave out of HomeKit |
| `removeMissingDevices` | | Removes the HomeKit accessory of a device that left your My Leviton account, once it's been missing at two startups at least 24 hours apart (default: on). If more than 3 are due at one startup, the plugin removes none of them and names them in the log |
| `structuredLogs` | | Writes the log as JSON, for log tools |
| `connectivitySensor` | | Adds a HomeKit contact sensor that shows whether the plugin can reach the Leviton cloud (default: off) |
| `connectivitySensorName` | | The name of the connectivity sensor (default: "Leviton Cloud") |
| `diagnosticsInterval` | | Seconds between health lines in the log. `0` turns them off (default). Otherwise use `30`–`3600` |
| `pagerdutySignals` | | Sends alert conditions to homebridge-pagerduty (default: off). See [PagerDuty Signals](docs/README-DETAILED.md#pagerduty-signals-optional) |

\* Leave the password field empty when `MYLEVITON_PASSWORD` is set. The plugin only keeps that variable in memory and doesn't write it into `config.json`.

## Not Working?

1. **Check your email and password.** They have to match the ones in the My Leviton app exactly
2. **Check the device.** It has to be online in the My Leviton app
3. **Turn on debug logs.** Set `"loglevel": "debug"` and restart Homebridge
4. **Restart Homebridge.** You have to do that after every change to the config

## Security

Leviton's API has no OAuth and no tokens with limited access, so this plugin needs your **actual My Leviton account password**. Homebridge stores plugin settings in plain text, so a password you enter in the settings page sits unencrypted in `config.json` on your Homebridge machine. That's a limitation of Homebridge. The plugin can't solve it with encryption, because it needs the real password to sign in.

What you can do:

- **Secure the Homebridge machine.** Anyone who can read its files can read a password in `config.json`. Where you can, use disk encryption and limit who has an account on it.
- **Prefer `MYLEVITON_PASSWORD`.** Set that environment variable and leave the password field empty. The plugin keeps it in memory and doesn't copy it into the Homebridge config, so saving the settings later can't write it into `config.json`.
- **Consider a separate Leviton account** for HomeKit, so that Homebridge doesn't hold the password of your main account.
- **Remove private data before you share.** Before you post a log or share a backup, take out passwords, tokens, and anything else that's private. In a backup, check both `config.json` and `~/.homebridge/accessories/cachedAccessories`.

The plugin always uses TLS (`https`/`wss`) when it talks to Leviton. It removes passwords, tokens, and emails from its logs, leaves out the ids of your account and residences, and doesn't save the auth token to disk.

In the Homebridge accessory cache, the plugin only keeps each device's id, name, serial number, model, manufacturer, and firmware version. Leviton's device record also holds your home's location, each switch's network addresses, and its Matter setup codes. The plugin doesn't save any of those.

If an older version saved some of them, the plugin removes them from the cache file at the next startup. Homebridge's backup copy of that file (`accessories/.cachedAccessories.bak`) still has them until the startup after that, and any backup you made earlier keeps them.

## Requirements

- Homebridge 2.x
- Node.js 22, 24, or 26
- A My Leviton account with your devices in it

## More Info

- [Details](docs/README-DETAILED.md)
- [Report Issues](https://github.com/tbaur/homebridge-myleviton/issues)
- [Changelog](CHANGELOG.md)

## Trademarks

homebridge-myleviton is an independent project. It is not affiliated with or endorsed by Leviton. Leviton, Decora, Decora Smart, and My Leviton are trademarks of Leviton Manufacturing Co., Inc.

## License

Copyright 2026 tbaur

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) file for details.
