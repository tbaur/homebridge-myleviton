# homebridge-myleviton — Detailed Documentation

Advanced documentation for power users, developers, and troubleshooting.

## Table of Contents

- [Architecture](#architecture)
- [Full Configuration Reference](#full-configuration-reference)
- [Device Support Details](#device-support-details)
- [How It Works](#how-it-works)
- [Advanced Troubleshooting](#advanced-troubleshooting)
- [Performance & Reliability](#performance--reliability)
- [Running as Child Bridge](#running-as-child-bridge)
- [Development](#development)
- [API Reference](#api-reference)

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      Homebridge                             │
├─────────────────────────────────────────────────────────────┤
│  homebridge-myleviton (TypeScript)                          │
│  ├── src/platform.ts - LevitonDecoraSmartPlatform           │
│  │   ├── Device discovery & accessory management            │
│  │   ├── HomeKit characteristic handlers                    │
│  │   └── Accessory cache & cleanup                          │
│  ├── src/api/client.ts - Leviton API Client                 │
│  │   ├── Authentication & token refresh                     │
│  │   ├── REST API calls (HTTPS)                             │
│  │   └── Rate limiting, caching, circuit breaker            │
│  └── src/api/websocket.ts - WebSocket client                │
│      └── Real-time device updates                           │
├─────────────────────────────────────────────────────────────┤
│  Supporting Modules (src/)                                  │
│  ├── api/     Rate limiter, circuit breaker, cache, queue   │
│  ├── utils/   Validators, sanitizers, retry, logger         │
│  ├── errors/  Structured error hierarchy                    │
│  └── types/   TypeScript definitions                        │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
              ┌─────────────────────────┐
              │   my.leviton.com API    │
              │   (Cloud Service)       │
              └─────────────────────────┘
```

## Full Configuration Reference

```json
{
  "platforms": [
    {
      "platform": "MyLevitonDecoraSmart",
      "name": "My Leviton",
      "email": "user@example.com",
      "password": "yourpassword",
      "loglevel": "info",
      "pollInterval": 30,
      "connectionTimeout": 10000,
      "excludedModels": [],
      "excludedSerials": [],
      "removeMissingDevices": true,
      "structuredLogs": false,
      "connectivitySensor": false,
      "connectivitySensorName": "Leviton Cloud",
      "diagnosticsInterval": 0,
      "pagerdutySignals": false
    }
  ]
}
```

### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `platform` | string | — | **Required.** Must be `"MyLevitonDecoraSmart"` |
| `name` | string | `"My Leviton"` | **Required.** Plugin instance name shown in Homebridge logs. The settings page fills it in; a hand-written `config.json` must include it, or the plugin does not start. |
| `email` | string | — | **Required.** My Leviton account email |
| `password` | string | — | **Required** unless `MYLEVITON_PASSWORD` is set. A value entered here is stored in `config.json`. The environment variable is used in memory only and is not written back into that file. |
| `loglevel` | string | `"info"` | Logging verbosity: `debug`, `info`, `warn`, `error` |
| `pollInterval` | number | `30` | Seconds between state checks while the WebSocket is down (min 10, max 3600) |
| `connectedPollInterval` | number | `120` | Seconds between state checks while the WebSocket is connected and covers every device (min 10, max 3600, never shorter than `pollInterval`) |
| `connectionTimeout` | number | `10000` | Timeout in ms for sign-in, reads and the WebSocket (min 5000, max 60000). HomeKit writes always wait up to 2.5 s per attempt |
| `excludedModels` | string[] | `[]` | Device model numbers to exclude |
| `excludedSerials` | string[] | `[]` | Device serial numbers to exclude |
| `removeMissingDevices` | boolean | `true` | Remove the HomeKit accessory of a device that is no longer in your My Leviton account. See step 5 under [How It Works](#how-it-works). |
| `structuredLogs` | boolean | `false` | Output logs as JSON for log aggregation tools |
| `connectivitySensor` | boolean | `false` | Expose a HomeKit contact sensor reporting Leviton cloud reachability |
| `connectivitySensorName` | string | `"Leviton Cloud"` | Display name for the connectivity sensor |
| `diagnosticsInterval` | number | `0` | Diagnostics heartbeat interval in seconds. `0` disables diagnostics; otherwise `30`–`3600`. Logs/JSON only — never exposed in HomeKit. See [Diagnostics](#diagnostics-optional). |
| `pagerdutySignals` | boolean | `false` | Write `cloud-offline` and `auth-failed` to homebridge-pagerduty's signal store. See [PagerDuty Signals](#pagerduty-signals-optional). |

### Example: Exclude Specific Devices

```json
{
  "platform": "MyLevitonDecoraSmart",
  "name": "My Leviton",
  "email": "user@example.com",
  "password": "yourpassword",
  "excludedModels": ["DW15P"],
  "excludedSerials": ["ABC123456"]
}
```

---

## Device Support Details

### Dimmers

| Model | Name | HomeKit Features |
|-------|------|------------------|
| DW6HD | Decora Smart 600W Dimmer | On/Off, Brightness (1-100%) |
| D26HD | Decora Smart 600W Dimmer | On/Off, Brightness |
| DW1KD | Decora Smart 1000W Dimmer | On/Off, Brightness |
| DW3HL | Decora Smart 300W Dimmer | On/Off, Brightness |
| D23LP | Decora Smart Low Voltage Dimmer | On/Off, Brightness |
| DWVAA | Decora Smart Voice Dimmer | On/Off, Brightness |
| D2ELV | Decora Smart ELV/LED Phase Selectable Dimmer | On/Off, Brightness |
| D2710 | Decora Smart 0-10V Dimmer | On/Off, Brightness |
| DN6HD | Decora Smart 600W Dimmer (2nd Gen) | On/Off, Brightness (1-100%) |

### Motion Sensor Dimmers

| Model | Name | HomeKit Features |
|-------|------|------------------|
| D2MSD | Decora Motion Sensor Dimmer | Dimmer + Motion Sensor (separate services) |

### Switches

| Model | Name | HomeKit Features |
|-------|------|------------------|
| DW15S | Decora Smart 15A Switch | On/Off |
| D215S | Decora Smart 15A Switch | On/Off |
| D315S | Decora Smart 15A Switch | On/Off |

### Outlets

| Model | Name | HomeKit Features |
|-------|------|------------------|
| DW15P | Decora Smart Plug-in Outlet | On/Off |
| DW15A | Decora Smart In-Wall Outlet | On/Off |
| DW15R | Decora Smart Tamper-Resistant Outlet | On/Off |
| D215P | Decora Smart Plug-in Switch | On/Off |
| D215O | Decora Smart Outdoor Plug-in Switch | On/Off |

### Fans

| Model | Name | HomeKit Features |
|-------|------|------------------|
| DW4SF | Decora Smart Fan Controller | On/Off, continuous speed (0–100%) |
| D24SF | Decora Smart Fan Controller (2nd Gen) | On/Off, continuous speed (0–100%) |

---

## How It Works

### Authentication Flow

1. Plugin authenticates with My Leviton API using email/password
2. Receives an access token (with TTL provided by the API)
3. Automatically refreshes token before expiration
4. On 401 errors, attempts re-authentication and retries once

### Device Discovery

Homebridge shows cached accessories in Home before the plugin has signed in. Each one gets its handlers right away. Its state from before the restart is not shown: Home shows No Response for it until Leviton reports it, normally within a few seconds. A change made during startup is not lost: it waits for the sign-in, within the same 8-second limit as any write, and is sent to Leviton. If sign-in does not finish in time (for example, Leviton is unreachable), Home shows No Response and the log says `not signed in to My Leviton yet`.

1. Authenticates with the My Leviton API
2. Loads **all** residential permissions and merges devices (deduped by id)
3. For each permission: residential account → its primary residence plus every residence listed for the account → `iotSwitches`. A residence shared with you directly (a permission with a residence and no account) is not read, so its devices are not in HomeKit.
4. Creates HomeKit accessories for supported, non-excluded devices. Each accessory's starting state comes from the same device list, so startup sends no request per device. Button controllers (DW4BC) have no state to show, so they are skipped and any cached accessory for one is removed.
5. Handles cached accessories whose device is no longer in the account. Removing an accessory also removes it from its room, scenes and automations in Home, so the plugin is careful:
   - The first time a device is missing, its accessory is kept and marked with the time. The log names it.
   - At a later startup, if the device has been missing for at least 24 hours, the accessory is removed. If the device comes back first, the mark is cleared.
   - At most 3 accessories are removed at one startup. If more are due, none are removed and the log names them, so a bad answer from Leviton cannot empty your home.
   - Nothing is marked or removed unless every account, residence list and device list loaded and was well formed, every residence listed at least one device, every permission named an account or a residence, each account's residence list included its primary residence, and no residence is shared with you directly. Otherwise the cached accessories are kept, and the log says how many were kept and why. An account with a residence that has no devices therefore never removes accessories automatically; delete the empty residence in the My Leviton app, or remove accessories in the Homebridge settings. The same goes for an account that also has a residence shared with it directly, because a missing device may have moved there.
   - An accessory that is marked missing shows No Response in Home and is not polled.
   - An accessory kept because the discovery was incomplete is still polled, and shows No Response until a poll or a later discovery reads it. If Leviton does not know the device (its read answers 404), polling it stops until the next startup.
   - A device listed without an id or serial (including a serial of only spaces) makes the discovery incomplete; it never becomes a new accessory.
   - A device whose serial changed but whose id did not keeps its accessory, so its rooms and scenes stay.
   - An accessory whose saved details in the Homebridge cache are damaged is found again by its UUID, which was made from the device's serial, and its details are filled in again. Until then it shows No Response, a change from HomeKit fails, and the log says so once. It is never removed because of the damage.
   - A device that Leviton marks `deleted` counts as missing.
   - With `removeMissingDevices` set to `false`, nothing is ever removed; the log names accessories that have been missing for over 24 hours so you can remove them yourself.
6. Subscribes WebSocket only to controllable (non-excluded, non-stateless) devices
7. Runs again when part of the account did not load (a timeout, a network error, a 5xx, a 429 or an answer that cannot be read), or when Leviton listed no devices at all: after 15 seconds, then twice as long each time, up to every 5 minutes, until everything has loaded. What did load works in the meantime. The log says so once, at the first failure. When Leviton refuses a request (401 or 403), the plugin signs in once more and repeats it, because Leviton may have ended the session. An account or residence that Leviton still refuses with the new session, or does not know (404), is not a reason to run again. New devices in it appear after a later startup. The polls keep asking for the device list of a residence that is refused, so the accessories you already have from it work again soon after Leviton stops refusing it.

### Real-Time Updates

1. Establishes WebSocket connection to My Leviton
2. Subscribes to all device state changes
3. Instantly updates HomeKit when device state changes
4. Auto-reconnects with exponential backoff on disconnect
5. Polling runs continuously as a safety net (also refreshing motion/occupancy): every `connectedPollInterval` seconds (default 120) while the WebSocket is connected, and every `pollInterval` seconds (default 30) while it is down. After a reconnect, a planned one for a new token included, every device is read once right away, and once more a minute later, because the first read can still show the state from before a change made during the drop. When one of those two reads fails, polls run every `pollInterval` seconds until one works, although the WebSocket is connected. They do the same for about 4 minutes when a list leaves a device out. For a device that the WebSocket is not subscribed to (one in a residence that has not loaded, or an accessory kept from the cache), or whose list Leviton refuses or no longer knows, they run just often enough for its state to stay known when one read fails: every 90 seconds with the default intervals. Each poll reads each residence's device list once, so a home with 50 devices needs one request per poll, not 50. If a list cannot be read, its devices keep what Home shows until the next poll, and no device is read on its own in that poll, unless a residence is shared with you directly and Leviton refuses or does not know the list; after 3 polls in a row the log warns once. An accessory kept from the cache whose device was in no list at startup is read on its own when every list was read, also every 90 seconds with the default intervals. While Leviton refuses that read, the time doubles after each further refusal, up to 30 minutes. A read that fails in any other way does not make it longer. A device that has left its residence's list is not read on its own; its state is used again as soon as a list has it.
6. Leviton's status reads can return a device's old state for a while after a change (the single-device read for about 30 seconds), with a timestamp that does not show it. For 60 seconds after a WebSocket update or a HomeKit write that Leviton confirmed, a status read that disagrees with it is dropped, so a stale read cannot undo the change; the device is read once more just after those 60 seconds, so a real change whose WebSocket update was missed shows at most about a minute late. A read for a device with a HomeKit write still running is dropped too, a read after a failed write is accepted when it shows what the write asked for, unless the switch has reported a change of its own since, and a power or level that is not valid is never applied. A change that the switch makes itself while a HomeKit write waits for Leviton's answer, such as a paddle press, is newer than the write, so Home shows what the switch reported. A press that Leviton reports late, after a write that was sent later, does not count as newer: the plugin compares how long the report took with the report before it, so a clock that is a few seconds off does not matter. With `loglevel: debug`, each dropped read logs `Ignored status read for …`.
7. Each close line says how long the connection lasted, for example `WebSocket closed: 1006 (connection dropped) after 3h 12m`. Each connection looks up every address of `my.leviton.com`. If Leviton's load balancer addresses differ from the last connection, the plugin logs `Load balancer addresses changed: 203.0.113.21, 203.0.113.22 (was 203.0.113.10, 203.0.113.11)` and connects to the new addresses. With `loglevel: debug`, each connection also logs `WebSocket server: <address> (DNS: <addresses>)`.

### Change Log Lines

Each state change is logged with where it came from:

```text
Zone One: ON (HomeKit | 520ms)
Zone One: ON 30% (HomeKit | 2614ms, 2 attempts, ws confirmed)
Zone One: OFF (At switch | Delivery: 43ms)
Zone One: ON 30% (Switch applied command | Delivery: 48ms)
Zone One: ON (Leviton app | Delivery: 42ms)
Zone One: ON (Other API client | Delivery: 45ms)
Zone One: OFF (Plugin poll)
```

A change to both power and brightness (or fan speed) is logged as one line.

| Label | Meaning |
|-------|---------|
| `HomeKit` | A write sent by this plugin. When one HomeKit action sets both power and brightness (or fan speed), the plugin sends them to Leviton in one request. A newer write for the same device cancels an older one that is still in flight or waiting to retry, so a late retry cannot undo it. HomeKit then gets the newer write's result for both. `2 attempts` means the request had to be sent again. `ws confirmed` means no answer came, and Leviton's WebSocket update confirmed the write instead. A failed write logs `Zone One: ON (HomeKit) failed after …`. |
| `At switch` | The switch reported a change of its own, such as a paddle press. Changes from a Leviton schedule can also show this label. |
| `Switch applied command` | The switch reported that it applied a command from the cloud, and no cloud command for it arrived in the 3 seconds before. Seen right after a paddle press, it means the switch applied its last cloud command again; see [A light turns back on](KNOWN-ISSUES.md#a-light-turns-back-on-after-you-turn-it-off-at-the-switch). |
| `Switch timer` | The switch's auto-off timer turned it off. |
| `Switch schedule` | A schedule stored on the switch changed it. |
| `Leviton app` | A command sent through Leviton's cloud, such as the My Leviton app, the web app, or a scene. |
| `Other API client` | A command written by another program that uses the Leviton API, not this plugin. |
| `Leviton app or switch` | The message did not show whether the cloud or the switch sent it. |
| `Plugin poll` | A change found by the regular status read rather than a WebSocket update. |

The plugin tells the cloud's messages from the switch's by their fields. A cloud command has zeroed daylight-saving fields, plus a `client_id` when an API client sent it. A switch report has the residence's daylight-saving dates, and usually its signal strength (`rssi`) and a change reason (`chgReason`). When the switch confirms a cloud command within 3 seconds and agrees with it, the confirmation gets the command's label. With `loglevel: debug`, each `Device update:` line shows the `sender` and `changeReason` the plugin read.

The time after `HomeKit` runs from the start of the write to Leviton's answer, or to the WebSocket update that confirmed it, whichever came first. `Delivery` is the time from Leviton's `lastUpdated` on the change to the moment the plugin received it. The plugin leaves `Delivery` out when that time is missing, negative, or over 60 seconds. Echoes of a HomeKit write within 5 seconds are not logged again. A change that the switch reports as its own, such as a paddle press or its timer, is always logged, and so is every later change that the switch reports, until the next HomeKit write.

### When Home Shows No Response

Home shows a device's state only while the plugin knows that it is current. Otherwise it shows No Response, so an old state never looks like a live one and an automation does not act on it. The accessory, its room, its scenes and its automations stay as they are.

| Home shows No Response | Until |
|---|---|
| After Homebridge starts, for every device | Leviton reports the device, normally within a few seconds |
| After a start with a password that Leviton rejects, or with settings that are not valid | The settings are fixed and Homebridge is restarted, or Leviton accepts the password at a later try |
| When the WebSocket does not cover the device and no read of it has worked for about 4 minutes | The device is read again |
| When a device is missing from your My Leviton account | It is back, or its accessory is removed |
| When the Homebridge cache no longer says which device an accessory is | Leviton lists the device, normally within a few seconds after a start |
| After a change from HomeKit that was sent and failed, unless the switch has reported a different state since | The device is read again, normally 3 seconds later |
| For a motion sensor, when Leviton has not said whether there is motion | Leviton reports it |

The WebSocket covers a device when it is subscribed to the device and the device was read, or sent an update, after it became ready. After a reconnect, only a read at least a minute later counts, because an earlier one can miss a change made just before it. From then on it would deliver every change, so the state stays current for as long as the connection lasts. It says nothing about a change made before it was ready.

The time is 4 minutes, or two polls (`pollInterval`) and 30 seconds if that is longer. It runs from the last read of the device or, for a device that the WebSocket covered, from the last thing the WebSocket received, whichever is later. A brief drop, a reconnect, a token refresh and single failed polls therefore do not show in Home. While polling works, every value stays current. When the WebSocket comes back, a device needs a read that works after that minute; if none does within the time, Home shows No Response, because a change made during the drop was never delivered.

A device that disappears from its residence's list while Homebridge runs shows No Response after the same 4 minutes, so one list that leaves it out by mistake changes nothing.

Homebridge keeps every accessory in its own cache. Older versions of the plugin also wrote `.homebridge-myleviton-state.json` in the Homebridge storage directory; it was not needed, and the plugin now deletes it at startup.

### Connectivity Sensor (optional)

When `connectivitySensor` is enabled, the plugin publishes a dedicated HomeKit contact sensor (separate from any device):

- **Contact detected** = the plugin can reach the Leviton cloud
- **Contact not detected** = connectivity is currently lost (also reflected via `StatusFault`)

State is driven by two signals combined with **OR** logic: the WebSocket connection callback (immediate, on authenticate/disconnect) and the polling loop, which doubles as a REST reachability heartbeat each cycle. The sensor reports **online** while the WebSocket is connected, and for a while after it last received something or after a request that read or controlled a device last succeeded: twice the connected poll interval, at most 4 minutes (the default), and never less than two polls while the WebSocket is down. A sign-in alone does not count. This means a brief WebSocket drop and reconnect does not flip the sensor, and a real outage turns it offline within about 4 minutes. After a restart it has the same time to connect, so a restart does not flip it either; if Leviton cannot be reached or rejects the password, it then reports offline. The sensor itself never shows No Response, and it reports offline at once when the plugin's settings are not valid. Transitions are logged (`connectivity lost` / `connectivity restored`) so you can alert or build Home automations on loss of connectivity. Disabling the option removes the sensor on the next restart.

### PagerDuty Signals (optional)

This plugin can page through [homebridge-pagerduty](https://github.com/tbaur/homebridge-pagerduty) when something needs attention. It needs Node 22.13 or later.

1. Turn on **Send Signals to PagerDuty** (`pagerdutySignals`) in this plugin's settings, under **Advanced Options**.
2. Restart Homebridge.
3. In homebridge-pagerduty's settings, allow homebridge-myleviton to page, save, and restart Homebridge again. [Signals from other plugins](https://github.com/tbaur/homebridge-pagerduty/blob/main/docs/SIGNALS.md#let-a-plugin-page) explains each step and what else you can set for each signal.

Each condition below then opens a PagerDuty alert while it is present, and resolves it when it clears.

| Signal | Severity | Active when |
| --- | --- | --- |
| `cloud-offline` | critical | The connectivity check has reported the Leviton cloud unreachable for 5 minutes. With default settings the check reports it about 4 minutes after the last contact with Leviton, so a page comes about 9 minutes into an outage |
| `auth-failed` | critical | Leviton rejected the sign-in or account access, at startup or on a token refresh |

How the signals behave:

- While `auth-failed` is active, `cloud-offline` stays off, so one cause sends one page. Neither signal needs the HomeKit connectivity sensor.
- `cloud-offline` uses the same online/offline check as the connectivity sensor, but it turns on only after that check has reported offline for 5 minutes in a row. homebridge-pagerduty has no delay of its own, so this keeps short Leviton outages from paging anyone. It clears as soon as the cloud is reachable again. The 5 minutes start at launch, so a Homebridge start during an outage also pages. A sign-in that works does not stop the clock. If the plugin signs in but still cannot load your devices, it pages.
- `auth-failed` turns on when Leviton answers a sign-in with 401 or 403, or with an unusable login response. At startup it also turns on for a 401 or 403 from any discovery request. After a rejected sign-in the plugin tries to sign in again after 1 minute, then twice as long each time, up to every 30 minutes, so Leviton does not see repeated failed sign-ins. After a 401 or 403 from discovery, startup is retried like any other failure, and `auth-failed` stays on until the account loads. A sign-in that fails any other way (timeout, network error, 5xx) does not count; sign-in is tried again after 15 seconds, then twice as long each time, up to every 5 minutes. After any failed sign-in, the plugin keeps sending requests with its current token until it expires (tokens last 60 days), and Leviton accepts or refuses each one; a refused request fails (No Response). If the WebSocket stops accepting the token, it pauses until a sign-in works. It clears after the next successful sign-in. If it was already on when Homebridge started, it clears only once the account loads, because until then Leviton may still refuse the account.
- Both signals are written once their state is known, and again whenever it changes. Shutdown never clears them; the next startup writes the current state.
- At startup the plugin logs one line, `homebridge-pagerduty support is enabled (cloud-offline, auth-failed)`, after it starts and before it connects. The line is logged once, including when sign-in then fails, and it is not logged when the setting is off.
- The store needs `node:sqlite` (Node 22.13 or later). On an older Node the plugin logs one warning and keeps running without signals.

### Diagnostics (optional)

Set `diagnosticsInterval` to a value between `30` and `3600` seconds to turn on an opt-in diagnostics subsystem. It is **off by default** (`0`) and is **logs/JSON only — nothing is ever exposed in HomeKit**. Credentials are never logged (the token appears only as `expiresInSec`), and the heartbeat reads in-memory state only — it never makes a network call.

It pairs naturally with `structuredLogs: true`, which renders each report as a JSON object for log-aggregation tools.

```json
{
  "platform": "MyLevitonDecoraSmart",
  "name": "My Leviton",
  "email": "user@example.com",
  "password": "yourpassword",
  "structuredLogs": true,
  "diagnosticsInterval": 300
}
```

#### Channels

Each channel logs a human-readable line plus, when `structuredLogs` is enabled, a JSON object. All channels are gated behind `diagnosticsInterval > 0`.

| `msg` | Level | When | Counter semantics |
|-------|-------|------|-------------------|
| `health` | info, or warn when health flips from healthy to degraded | Every `diagnosticsInterval` seconds | Per-interval **deltas** |
| `diagnostics.start` | info | At boot (after discovery) | Session **cumulative** + redacted config echo |
| `diagnostics.stop` | info | At shutdown | Session **cumulative** + redacted config echo |

Counters (`reconnects`, `trips`, `throttled`, `refreshes`, polling `ok`/`failed`, api `requests`/`errors`, and the whole `activity` group) are **per-interval deltas** in a `health` heartbeat and **session-cumulative totals** in the `diagnostics.start` / `diagnostics.stop` snapshots. Everything else is an absolute gauge.

#### Health rollup

Health is `degraded` (otherwise `healthy`) if any of the following hold, and each active cause is listed in `reasons`:

| Reason | Condition |
|--------|-----------|
| `circuitBreakerOpen` | Several Leviton requests failed recently (the circuit breaker is open); requests continue |
| `webSocketDown` | The WebSocket has been disconnected for more than 60s |
| `apiErrorRateHigh` | Recent API error rate exceeds 50% (with a minimum sample size) |
| `tokenRefreshFailing` | The last sign-in failed; it is tried again on a schedule while requests keep using the current token |

#### JSON field groups

| Group | Fields | Kind |
|-------|--------|------|
| `lifecycle` | `health`, `reasons`, `uptimeSec`, `pluginVersion` | gauges |
| `devices` | `cloud`, `total`, `on`, `byType{}`, `stateless`, `excluded` | gauges |
| `websocket` | `state`, `lastEventAgeSec`, `subscribed` (gauges); `reconnects` (delta) | mixed |
| `circuitBreaker` | `state`, `lastTripAt` (gauges); `trips` (delta) | mixed |
| `rateLimiter` | `available` (gauge); `throttled` (delta) | mixed |
| `cache` | `size` (gauge); `hitRate` (computed over the interval from hit/miss deltas) | mixed |
| `polling` | `cadenceSec`, `lastDurationMs` (gauges); `ok`, `failed` (deltas) | mixed |
| `token` | `expiresInSec`, `lastRefreshAt` (gauges); `refreshes` (delta) | mixed |
| `api` | `p50Ms`, `p95Ms` (gauges over a bounded recent-latency window); `requests`, `errors` (deltas) | mixed |
| `activity` | `commandsSent`, `externalChanges`, `externalChangesBySource` (`atSwitch`, `switchCommand`, `switchTimer`, `switchSchedule`, `leviton`, `levitonOrSwitch`, `otherApiClient`, `pluginPoll`), `retries` | deltas |

Device counts: `cloud`, `stateless`, and `excluded` are included in structured JSON (`devices` group) and in the one-time discovery log at startup; the human-readable diagnostics line shows only the live `on/total` gauge. At discovery, `cloud` counts all devices returned by the API; `total` is the controllable HomeKit accessory count (excludes connectivity sensor and stateless controllers); `stateless` and `excluded` are breakdown counters from the last discovery pass.

> `reasons` is an array of cause codes (empty when healthy) in both the structured JSON and the `DiagnosticsSnapshot` type. The human-readable line shows the same causes in brackets, for example `Health: degraded [circuitBreakerOpen]`. That line is logged once per interval. The interval where health flips from healthy to degraded is a warning; later degraded heartbeats stay at info until it recovers.

#### Example heartbeat (structured)

```json
{
  "timestamp": "2026-06-14T12:00:00.000Z",
  "level": "info",
  "message": "Health: healthy | devices 1/3 on | ws connected | api p50 82ms p95 240ms (req 12, err 0)",
  "msg": "health",
  "health": "healthy",
  "reasons": [],
  "uptimeSec": 3600,
  "pluginVersion": "3.7.0",
  "devices": { "cloud": 5, "total": 3, "on": 1, "byType": { "dimmer": 2, "switch": 1 }, "stateless": 1, "excluded": 0 },
  "websocket": { "state": "connected", "lastEventAgeSec": 4, "subscribed": 3, "reconnects": 0 },
  "circuitBreaker": { "state": "CLOSED", "lastTripAt": null, "trips": 0 },
  "rateLimiter": { "available": 300, "throttled": 0 },
  "cache": { "size": 3, "hitRate": 0.82 },
  "polling": { "cadenceSec": 30, "lastDurationMs": 120, "ok": 10, "failed": 0 },
  "token": { "expiresInSec": 86200, "lastRefreshAt": null, "refreshes": 0 },
  "api": { "p50Ms": 82, "p95Ms": 240, "requests": 12, "errors": 0 },
  "activity": {
    "commandsSent": 2,
    "externalChanges": 1,
    "externalChangesBySource": { "atSwitch": 1, "switchCommand": 0, "switchTimer": 0, "switchSchedule": 0, "leviton": 0, "levitonOrSwitch": 0, "otherApiClient": 0, "pluginPoll": 0 },
    "retries": 0
  }
}
```

The boot/shutdown snapshots use the same shape with cumulative counters plus a redacted `config` echo (e.g. `diagnosticsInterval`, `pollInterval`, `structuredLogs`, exclusion counts — never the email, password, or token).

---

## Advanced Troubleshooting

### Debug Mode

Enable verbose logging:

```json
{
  "platform": "MyLevitonDecoraSmart",
  "name": "My Leviton",
  "email": "...",
  "password": "...",
  "loglevel": "debug"
}
```

Debug lines appear in the normal Homebridge log with a `[debug]` prefix. Homebridge's own debug mode (`-D`) is not needed.

Debug logs show:
- API requests and responses
- WebSocket connection events
- Device discovery details
- Characteristic set operations
- Status reads dropped because a newer WebSocket update arrived (`Ignored status read for …`)

No log line shows the ids of your account, your person record or your residences. The log numbers accounts and residences instead, in the order that Leviton lists them, and shows `***` for an id in a request address. Device names and device numbers do appear.

### Common Issues

#### "No devices found"

1. Verify credentials work in My Leviton app
2. Check devices are online in My Leviton app
3. Ensure devices are associated with your account
4. Check for `excludedModels`/`excludedSerials` in config

#### "Could not sign in to My Leviton"

The sign-in failed without an answer about the password, for example a timeout, a network error or a 5xx from Leviton. The plugin keeps sending requests with its current token until it expires, and Leviton accepts or refuses each one. With no token (for example at startup), HomeKit changes fail at once (No Response) until the next attempt works. Sign-in is tried again after 15 seconds, then twice as long each time, up to every 5 minutes, and the log says `Sign-in to My Leviton works again` when it does. If this lasts, check the Homebridge host's internet connection and whether the My Leviton app works.

#### "Leviton rejected the sign-in"

While Leviton rejects the email and password, sign-in is tried again after 1 minute, then less often, up to every 30 minutes. The plugin keeps sending requests with its current token until it expires, and Leviton accepts or refuses each one. If Leviton no longer accepts the token, HomeKit changes fail (No Response) until the password in the plugin settings is fixed. If you changed the password in the My Leviton app, update it in the plugin settings and restart Homebridge. If the rejection was temporary on Leviton's side, the plugin recovers by itself at the next retry.

1. Double-check email and password
2. Try logging out/in on My Leviton app
3. Enter the password exactly as you type it in the My Leviton app. Do not URL-encode special characters: the plugin sends the password as typed.
4. Ensure no MFA/2FA is enabled on account

#### "WebSocket disconnected"

- This is normal; plugin auto-reconnects
- Check firewall allows `wss://my.leviton.com`
- If frequent, check internet stability

#### Devices show No Response

1. Look for `Could not sign in`, `rejected the sign-in` or `Could not read the device list` in the log
2. Check that the My Leviton app works
3. See [When Home Shows No Response](#when-home-shows-no-response) for each case

#### Devices show wrong state

1. Control device from My Leviton app to sync
2. Restart Homebridge to force full refresh

### Log Locations

| Platform | Location |
|----------|----------|
| Homebridge UI | Logs tab |
| macOS | `~/.homebridge/homebridge.log` |
| Linux | `journalctl -u homebridge` |
| Docker | `docker logs homebridge` |

---

## Performance & Reliability

### Built-in Protections

| Feature | Description |
|---------|-------------|
| **Automatic Retry** | Transient network/5xx errors retried with exponential backoff (auth/429 surface immediately) |
| **Self-Healing Startup** | Discovery retries with backoff after a transient boot-time outage, also when only part of the account loaded |
| **Rate Limiting** | 300 writes/minute to prevent API throttling |
| **Response Caching** | 2-second TTL reduces redundant API calls |
| **Request Deduplication** | Identical concurrent requests share one API call |
| **Circuit Breaker** | Tracks when Leviton requests start failing and logs it (`Leviton requests failing`) and when they work again. It never stops a request: polls, discovery and HomeKit writes keep going |
| **Account Isolation** | Each client owns its circuit breaker, rate limiter, and cache |
| **Auto-Reconnect** | WebSocket reconnects with exponential backoff |
| **Token Refresh** | Proactive token refresh before expiration |
| **Connectivity Sensor** | Optional HomeKit contact sensor surfaces cloud reachability for alerting |

### Resource Cleanup

On shutdown, the plugin:
- Closes all WebSocket connections
- Clears all timers and intervals
- Fails HomeKit changes that are still waiting, so none is reported as done

---

## Running as Child Bridge

For improved stability, run as a child bridge:

1. In Homebridge UI, go to **Plugins**
2. Click the wrench icon on `homebridge-myleviton`
3. Enable **Child Bridge**
4. Restart Homebridge

Benefits:
- Plugin crashes don't affect other plugins
- Separate HomeKit bridge = independent pairing
- Can restart plugin without restarting Homebridge

---

## Development

### Prerequisites

- Node.js 22, 24, or 26
- npm 9+

### Setup

```bash
git clone https://github.com/tbaur/homebridge-myleviton.git
cd homebridge-myleviton
npm install
npm run build
```

### Commands

| Command | Description |
|---------|-------------|
| `npm run build` | Compile TypeScript to dist/ |
| `npm test` | Run all tests |
| `npm run lint` | Check code style |
| `npm run lint:fix` | Auto-fix style issues |

### Project Structure

```
homebridge-myleviton/
├── src/                  # TypeScript source
│   ├── index.ts          # Homebridge entry point
│   ├── platform.ts       # Platform plugin
│   ├── api/              # API client & utilities
│   ├── utils/            # General utilities
│   ├── errors/           # Error classes
│   └── types/            # Type definitions
├── dist/                 # Compiled JavaScript
├── tests/
│   └── unit/*.test.ts    # Unit tests
└── config.schema.json    # Homebridge UI config schema
```

### Testing

```bash
# All tests
npm test

# With coverage
npm test -- --coverage

# Specific test file
npm test -- tests/unit/cache.test.ts
```

Coverage threshold: 80% (statements, branches, functions, lines)

---

## API Reference

### LevitonDecoraSmartPlatform

Main platform class registered with Homebridge.

**Constructor:**
- `log` — Homebridge logger
- `config` — Platform config from config.json
- `api` — Homebridge API

**Key methods** (internal, listed to help you find your way in the code):
- `validateConfig()` — Validates required config fields
- `discoverDevices()` — Fetches the device list from every residence
- `addAccessory(device)` — Creates HomeKit accessory for device

### Leviton API Client

Handles all communication with My Leviton cloud.

**Key Methods:**
- `login(email, password)` — Authenticate and get session token
- `getResidentialPermissions(personId, token)` — List residential account permissions
- `getResidentialAccount(accountId, token)` — Get account and primary residence id
- `getResidences(residenceObjectId, token)` — v2 residences fallback
- `getDevices(residenceId, token)` — Fetch devices (`iotSwitches`)
- `getDeviceStatus(deviceId, token)` — Read power, brightness, motion, occupancy
- `setDeviceState(deviceId, token, { power, brightness })` — Set power, level, or both in one request (used for HomeKit writes)
- `setPower(deviceId, token, power)` — Turn device on/off
- `setBrightness(deviceId, token, brightness)` — Set dimmer level

Token refresh is handled by the platform (`LevitonDecoraSmartPlatform`), not the client.
Real-time updates use `LevitonWebSocket` (separate module), not client methods.

---

## License

Copyright 2026 tbaur

Licensed under the Apache License, Version 2.0. See [LICENSE](../LICENSE) file for details.

