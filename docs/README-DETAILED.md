# homebridge-myleviton — Detailed Documentation

This page is for power users, developers, and anyone who's trying to find out what's wrong.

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
| `platform` | string | none | **Required.** Must be `"MyLevitonDecoraSmart"` |
| `name` | string | `"My Leviton"` | **Required.** The name you see in the Homebridge log. The settings page fills it in. If you write `config.json` by hand, you have to include it, or the plugin doesn't start. |
| `email` | string | none | **Required.** The email of your My Leviton account |
| `password` | string | none | **Required** unless `MYLEVITON_PASSWORD` is set. Homebridge stores a password you enter here in `config.json`. The plugin only keeps the environment variable in memory and doesn't write it into that file. |
| `loglevel` | string | `"info"` | How much the plugin logs: `debug`, `info`, `warn`, `error` |
| `pollInterval` | number | `30` | Seconds between state checks while the WebSocket is down (min 10, max 3600) |
| `connectedPollInterval` | number | `120` | Seconds between state checks while the WebSocket is connected and covers every device (min 10, max 3600, never shorter than `pollInterval`) |
| `connectionTimeout` | number | `10000` | How long to wait, in ms, for sign-in, reads, and the WebSocket (min 5000, max 60000). A change from HomeKit always waits up to 2.5 s per attempt |
| `excludedModels` | string[] | `[]` | Device models to leave out of HomeKit |
| `excludedSerials` | string[] | `[]` | Serial numbers of devices to leave out of HomeKit |
| `removeMissingDevices` | boolean | `true` | Removes the HomeKit accessory of a device that's no longer in your My Leviton account. See step 5 under [How It Works](#how-it-works). |
| `structuredLogs` | boolean | `false` | Writes the log as JSON, for log tools |
| `connectivitySensor` | boolean | `false` | Adds a HomeKit contact sensor that shows whether the plugin can reach the Leviton cloud |
| `connectivitySensorName` | string | `"Leviton Cloud"` | The name of the connectivity sensor |
| `diagnosticsInterval` | number | `0` | Seconds between health lines in the log. `0` turns diagnostics off. Otherwise use `30`–`3600`. Diagnostics only go to the log, as text or JSON, and never to HomeKit. See [Diagnostics](#diagnostics-optional). |
| `pagerdutySignals` | boolean | `false` | Writes `cloud-offline` and `auth-failed` to homebridge-pagerduty's signal store. See [PagerDuty Signals](#pagerduty-signals-optional). |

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

1. The plugin signs in to the My Leviton API with your email and password
2. It gets an access token, and the API says how long that token lasts
3. It gets a new token before the old one expires
4. If Leviton answers a request with 401 or 403, the plugin signs in again and repeats the request once

### Device Discovery

Homebridge shows the accessories from its cache in Home before the plugin has signed in. The plugin takes over each one right away, but it doesn't show the state from before the restart. Home shows No Response for the accessory until Leviton reports its state, normally within a few seconds.

If you change something during startup, that change isn't lost. It waits for the sign-in, within the same 8-second limit as any other change, and then goes to Leviton. If the sign-in doesn't finish in time (for example, because Leviton can't be reached), Home shows No Response and the log says `not signed in to My Leviton yet`.

This is how the plugin finds your devices:

1. It signs in to the My Leviton API.
2. It loads **all** residential permissions and merges their devices, so a device that shows up twice (with the same id) counts once.
3. For each permission, it goes from the residential account to the account's primary residence, plus every residence listed for the account, and reads the devices in each one (`iotSwitches`). It doesn't read a residence that's shared with you directly (a permission with a residence and no account), so the devices there aren't in HomeKit.
4. It creates a HomeKit accessory for each supported device that you haven't excluded. The starting state of each accessory comes from the same device list, so startup doesn't send a request for each device. Button controllers (DW4BC) have no state to show, so the plugin skips them, and removes the accessory if there's one in the cache.
5. It handles accessories in the cache whose device is no longer in your account. Removing an accessory also removes it from its room, scenes, and automations in Home, so the plugin is careful:
   - The first time a device is missing, the plugin keeps the accessory and marks it with the time. The log names it.
   - At a later startup, if the device has been missing for at least 24 hours, the plugin removes the accessory. If the device comes back first, the plugin clears the mark.
   - The plugin removes at most 3 accessories at one startup. If more are due, it removes none of them and names them in the log, so a bad answer from Leviton can't empty your home.
   - The plugin only marks or removes an accessory when everything below is true. If anything isn't, it keeps the accessories in the cache, and the log says how many it kept and why.
     - Every account, residence list, and device list loaded and was well formed.
     - Every residence listed at least one device.
     - Every permission named an account or a residence.
     - Each account's residence list included its primary residence.
     - No residence is shared with you directly.
   - So if your account has a residence with no devices, the plugin never removes a missing device's accessory by itself. Delete the empty residence in the My Leviton app, or remove accessories in the Homebridge settings. The same goes for an account that also has a residence shared with it directly, because a missing device may have moved there.
   - An accessory that's marked as missing shows No Response in Home, and the plugin doesn't poll it.
   - The plugin still polls an accessory that it kept because the discovery was incomplete. The accessory shows No Response until a poll or a later discovery reads it. If Leviton doesn't know the device (the read gets a 404), the plugin stops polling it until the next startup.
   - If a device is listed without an id or serial (or with a serial of only spaces), the discovery counts as incomplete. Such a device never becomes a new accessory.
   - If the serial of a device changed but its id didn't, the device keeps its accessory, so its rooms and scenes stay.
   - If the saved details of an accessory in the Homebridge cache are damaged, the plugin finds the accessory again by its UUID, which was made from the device's serial, and fills in the details again. Until then, the accessory shows No Response, a change from HomeKit fails, and the log says so once. The plugin never removes an accessory because of the damage.
   - A device that Leviton marks as `deleted` counts as missing.
   - If you set `removeMissingDevices` to `false`, the plugin never removes an accessory because its device is missing. The log names the accessories that have been missing for over 24 hours, so you can remove them yourself.
6. It only subscribes the WebSocket to devices that you can control (not excluded, and not button controllers).
7. It runs discovery again when part of the account didn't load (because of a timeout, a network error, a 5xx, a 429, or an answer that can't be read), or when Leviton listed no devices at all. It does that after 15 seconds, then waits twice as long each time, up to 5 minutes, until everything has loaded. What did load works in the meantime. The log only mentions the retry once, at the first failure.
   - If Leviton refuses a request (401 or 403), the plugin signs in once more and repeats it, because Leviton may have ended the session.
   - If Leviton still refuses an account or residence with the new session, or doesn't know it (404), that's no reason to run discovery again. New devices in it appear after a later startup.
   - The polls keep asking for the device list of a residence that Leviton refuses. So the accessories you already have from it work again soon after Leviton stops refusing it.

### Real-Time Updates

1. The plugin opens a WebSocket connection to My Leviton.
2. It subscribes to all device state changes.
3. It updates HomeKit as soon as the state of a device changes.
4. If the connection drops, it reconnects by itself, and waits longer after each try.
5. It also polls all the time as a safety net, motion and occupancy included. Each poll reads each residence's device list once, so a home with 50 devices needs one request per poll, not 50. How often it polls depends on the situation:
   - While the WebSocket is down, it polls every `pollInterval` seconds (default 30).
   - While the WebSocket is connected, it polls every `connectedPollInterval` seconds (default 120).
   - After a reconnect, including a planned one for a new token, it reads every device once right away, and once more a minute later, because the first read can still show the state from before a change made during the drop. If one of those two reads fails, it polls every `pollInterval` seconds until one works, although the WebSocket is connected.
   - When a list leaves a device out, it also polls every `pollInterval` seconds, for about 4 minutes.
   - Some devices need extra polls, because the WebSocket isn't subscribed to them (their residence hasn't loaded, or the accessory was kept from the cache), or because Leviton refuses their list or no longer knows it. For those, the plugin polls just often enough to still know the state when one read fails. With the default intervals, that's every 90 seconds.

   When a poll can't read something:
   - If the plugin can't read a list, Home keeps showing the same state for the devices on that list until the next poll. The plugin doesn't read any device on its own in that poll, unless a residence is shared with you directly and Leviton refuses or doesn't know the list. After 3 polls in a row, the log warns once.
   - The plugin reads an accessory on its own if it was kept from the cache and its device was in no list at startup. It only does that when it could read every list. With the default intervals, that's every 90 seconds too. While Leviton refuses that read, the time doubles after each further refusal, up to 30 minutes. A read that fails in any other way doesn't make it longer.
   - If a device has left its residence's list, the plugin doesn't read it on its own. It uses the device's state again as soon as a list has it.
6. It protects a change from old answers. After a change, Leviton's status reads can return a device's old state for a while (the single-device read for about 30 seconds), and the timestamp in the answer doesn't show that the state is old.
   - For 60 seconds after a WebSocket update, or after a HomeKit change that Leviton confirmed, the plugin drops a status read that disagrees with it, so an old answer can't undo the change. It reads the device once more just after those 60 seconds. So if the WebSocket update for a real change was missed, you see that change at most about a minute late.
   - The plugin also drops a read of a device while a HomeKit change to that device is still running.
   - It accepts a read after a failed HomeKit change when the read shows what the change asked for, unless the switch has reported a change of its own since.
   - It never applies a power or level that isn't valid.
   - If the switch itself changes while a HomeKit change waits for Leviton's answer, for example because somebody pressed the paddle, that's newer than the HomeKit change, so Home shows what the switch reported.
   - If Leviton reports a press late, after a HomeKit change that was sent later, the press doesn't count as newer. The plugin compares how long the report took with the report before it, so it doesn't matter if a clock is a few seconds off.
   - With `loglevel: debug`, the plugin logs `Ignored status read for …` for each read that it drops.
7. When a connection closes, the log line says how long the connection lasted, for example `WebSocket closed: 1006 (connection dropped) after 3h 12m`. For each connection, the plugin looks up every address of `my.leviton.com`. If the addresses of Leviton's load balancer are different from the last connection, the plugin logs `Load balancer addresses changed: 203.0.113.21, 203.0.113.22 (was 203.0.113.10, 203.0.113.11)` and connects to the new addresses. With `loglevel: debug`, each connection also logs `WebSocket server: <address> (DNS: <addresses>)`.

### Change Log Lines

Each time the state of a device changes, the log says where the change came from:

```text
Zone One: ON (HomeKit | 520ms)
Zone One: ON 30% (HomeKit | 2614ms, 2 attempts, ws confirmed)
Zone One: OFF (At switch | Delivery: 43ms)
Zone One: ON 30% (Switch applied command | Delivery: 48ms)
Zone One: ON (Leviton app | Delivery: 42ms)
Zone One: ON (Other API client | Delivery: 45ms)
Zone One: OFF (Plugin poll)
```

A change to both power and brightness (or fan speed) is one line in the log.

| Label | Meaning |
|-------|---------|
| `HomeKit` | A change that this plugin sent. If one HomeKit action sets both power and brightness (or fan speed), the plugin sends them to Leviton in one request. A newer change to the same device cancels an older one that's still on its way or waiting for a retry, so a late retry can't undo it. HomeKit then gets the result of the newer change for both. `2 attempts` means the plugin had to send the request again. `ws confirmed` means no answer came, and Leviton's WebSocket update confirmed the change instead. A failed change logs `Zone One: ON (HomeKit) failed after …`. |
| `At switch` | The switch reported a change of its own, such as a paddle press. A change from a Leviton schedule can have this label too. |
| `Switch applied command` | The switch reported that it applied a command from the cloud, but no cloud command for it arrived in the 3 seconds before. If you see this right after a paddle press, the switch repeated its last cloud command. See [A light turns back on](KNOWN-ISSUES.md#a-light-turns-back-on-after-you-turn-it-off-at-the-switch). |
| `Switch timer` | The switch's auto-off timer turned it off. |
| `Switch schedule` | A schedule stored on the switch changed it. |
| `Leviton app` | A command that came through Leviton's cloud, for example from the My Leviton app, the web app, or a scene. |
| `Other API client` | A command from another program that uses the Leviton API, not from this plugin. |
| `Leviton app or switch` | The message didn't show whether the cloud or the switch sent it. |
| `Plugin poll` | A change that the regular status read found, and not a WebSocket update. |

The plugin looks at the fields of a message to tell whether the cloud or the switch sent it:

- In a cloud command, the daylight-saving fields are zero. If an API client sent it, there's a `client_id` too.
- A switch report has the residence's daylight-saving dates, and usually its signal strength (`rssi`) and a change reason (`chgReason`).

When the switch confirms a cloud command within 3 seconds and agrees with it, the confirmation gets the label of the command. With `loglevel: debug`, each `Device update:` line shows the `sender` and `changeReason` that the plugin read.

The time after `HomeKit` runs from the start of the change to Leviton's answer, or to the WebSocket update that confirmed it, whichever came first. `Delivery` is the time from Leviton's `lastUpdated` on the change to the moment the plugin received it. The plugin leaves `Delivery` out when that time is missing, negative, or over 60 seconds.

The plugin doesn't log the echo of a HomeKit change again if it comes within 5 seconds. It always logs a change that the switch reports as its own, such as a paddle press or its timer. After such a change, it also logs every later change that the switch reports, until the next HomeKit change.

### When Home Shows No Response

Home only shows the state of a device while the plugin knows that the state is current. Otherwise it shows No Response, so an old state never looks like a live one, and an automation doesn't act on it. The accessory, its room, its scenes, and its automations stay as they are.

| Home shows No Response | Until |
|---|---|
| After Homebridge starts, for every device | Leviton reports the device, normally within a few seconds |
| After a start with a password that Leviton rejects, or with settings that aren't valid | You fix the settings and restart Homebridge, or Leviton accepts the password at a later try |
| When the WebSocket doesn't cover the device and no read of it has worked for about 4 minutes | The plugin can read the device again |
| When a device is missing from your My Leviton account | It's back, or the plugin removes its accessory |
| When the Homebridge cache no longer says which device an accessory is | Leviton lists the device, normally within a few seconds after a start |
| After a change from HomeKit that was sent and failed, unless the switch has reported a different state since | The plugin reads the device again, normally 3 seconds later |
| For a motion sensor, when Leviton hasn't said whether there's motion | Leviton reports it |

The WebSocket covers a device when two things are true: the WebSocket is subscribed to the device, and the plugin has read the device or received an update for it since the WebSocket became ready. After a reconnect, a read only counts if it's at least a minute later, because an earlier read can miss a change made just before the reconnect. From then on, the WebSocket would deliver every change, so the state stays current for as long as the connection lasts. The WebSocket says nothing about a change made before it was ready.

The time in the table is 4 minutes, or two polls (`pollInterval`) and 30 seconds if that's longer. It starts at the last read of the device or, if the WebSocket covered the device, at the last thing the WebSocket received, whichever is later.

That's why you don't see a brief drop, a reconnect, a token refresh, or a single failed poll in Home. While polling works, every value stays current. When the WebSocket comes back, a device needs a read that works after that first minute. If there's none within the time, Home shows No Response, because Leviton never delivered the changes made during the drop.

If a device disappears from its residence's list while Homebridge is running, it shows No Response after the same 4 minutes. So if one list leaves it out by mistake, nothing changes.

Homebridge keeps every accessory in its own cache. Older versions of the plugin also wrote a file called `.homebridge-myleviton-state.json` in the Homebridge storage directory. The plugin didn't need it, and now deletes it at startup.

### Connectivity Sensor (optional)

If you turn on `connectivitySensor`, the plugin adds a HomeKit contact sensor that's separate from your devices:

- **Contact detected** = the plugin can reach the Leviton cloud
- **Contact not detected** = the plugin can't reach it right now (`StatusFault` shows this too)

Two things tell the plugin that it can reach the cloud, and **either one** is enough: the WebSocket connection, which reports at once when it connects or drops, and the polls, which show in each cycle whether REST can be reached.

The sensor reports **online** while the WebSocket is connected. It also stays online for a while after the WebSocket last received something, or after a request that read or controlled a device last worked. That time is twice the connected poll interval, but at most 4 minutes (the default), and never less than two polls at the interval for when the WebSocket is down. A sign-in alone doesn't count.

So a brief WebSocket drop and reconnect doesn't change the sensor, and a real outage turns it offline within about 4 minutes. After a restart, the plugin has the same time to connect, so a restart doesn't change the sensor either. If Leviton can't be reached or rejects the password, the sensor then reports offline.

The sensor itself never shows No Response, and it reports offline at once when the plugin's settings aren't valid. The plugin logs each change (`connectivity lost` / `connectivity restored`), so you can set up an alert or a Home automation for when the connection is lost. If you turn the option off, the plugin removes the sensor at the next restart.

### PagerDuty Signals (optional)

This plugin can page you through [homebridge-pagerduty](https://github.com/tbaur/homebridge-pagerduty) when something needs your attention. That needs Node 22.13 or later.

1. Turn on **Send Signals to PagerDuty** (`pagerdutySignals`) in this plugin's settings, under **Advanced Options**.
2. Restart Homebridge.
3. In homebridge-pagerduty's settings, allow homebridge-myleviton to page, save, and restart Homebridge again. [Signals from other plugins](https://github.com/tbaur/homebridge-pagerduty/blob/main/docs/SIGNALS.md#let-a-plugin-page) explains each step, and what else you can set for each signal.

Each condition in this table then opens a PagerDuty alert when it starts, and resolves the alert when it's over:

| Signal | Severity | Active when |
| --- | --- | --- |
| `cloud-offline` | critical | The connectivity check has said for 5 minutes that the Leviton cloud can't be reached. With the default settings, the check says so about 4 minutes after the last contact with Leviton, so you get a page about 9 minutes into an outage |
| `auth-failed` | critical | Leviton rejected the sign-in or the access to your account, at startup or on a token refresh |

How the signals behave:

- While `auth-failed` is active, `cloud-offline` stays off, so you get one page for one cause. Neither signal needs the HomeKit connectivity sensor.
- `cloud-offline` uses the same online/offline check as the connectivity sensor, but it only turns on after that check has reported offline for 5 minutes in a row. homebridge-pagerduty has no delay of its own, so this keeps short Leviton outages from paging anyone.
  - It clears as soon as the cloud can be reached again.
  - The 5 minutes start when Homebridge starts, so you also get a page if Homebridge starts during an outage.
  - A sign-in that works doesn't stop the clock. If the plugin signs in but still can't load your devices, you get a page.
- `auth-failed` turns on when Leviton answers a sign-in with 401 or 403, or with a login response that the plugin can't use. At startup, it also turns on when Leviton answers 401 or 403 to the first discovery request, which asks what your account has access to.
  - After a rejected sign-in, the plugin tries to sign in again after 1 minute, then waits twice as long each time, up to 30 minutes, so Leviton doesn't see repeated failed sign-ins.
  - After a 401 or 403 from discovery, the plugin repeats startup as it does after any other failure, and `auth-failed` stays on until the account loads.
  - A sign-in that fails in any other way (a timeout, a network error, a 5xx) doesn't turn it on. The plugin tries to sign in again after 15 seconds, then waits twice as long each time, up to 5 minutes.
  - After any failed sign-in, the plugin keeps sending requests with its current token until the token expires (tokens last 60 days), and Leviton accepts or refuses each one. A refused request fails (No Response). If the WebSocket stops accepting the token, the plugin pauses the WebSocket until a sign-in works.
  - `auth-failed` clears after the next successful sign-in. If it was already on when Homebridge started, it only clears once the account loads, because until then Leviton may still refuse the account.
- The plugin writes both signals once it knows their state, and again whenever that changes. Shutting down Homebridge never clears them. The next startup writes the current state.
- At startup, the plugin logs one line, `homebridge-pagerduty support is enabled (cloud-offline, auth-failed)`, before it connects. You see it once, even if the sign-in then fails. You don't see it when the setting is off.
- The signal store needs `node:sqlite` (Node 22.13 or later). On an older Node, the plugin logs one warning and keeps running without signals.

### Diagnostics (optional)

To turn on diagnostics, set `diagnosticsInterval` to a value between `30` and `3600` seconds. Diagnostics are **off by default** (`0`), and they **only go to the log, as text or JSON. Nothing shows up in HomeKit**. They never contain your credentials (all you see of the token is `expiresInSec`). The regular health line, also called the heartbeat, only reads what's already in memory, so it never makes a network call.

This works well together with `structuredLogs: true`, which writes each report as a JSON object for log tools.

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

Each channel logs a plain-text line. When `structuredLogs` is on, that line is part of a JSON object with all the fields. The channels only log something when `diagnosticsInterval > 0`.

| `msg` | Level | When | What the counters show |
|-------|-------|------|-------------------|
| `health` | info, or warn when health changes from healthy to degraded | Every `diagnosticsInterval` seconds | **Deltas**: what was added since the last health line |
| `diagnostics.start` | info | At startup (after discovery) | **Totals** for the session, plus the config without private data |
| `diagnostics.stop` | info | At shutdown | **Totals** for the session, plus the config without private data |

These are the counters: `reconnects`, `trips`, `throttled`, `refreshes`, polling `ok`/`failed`, api `requests`/`errors`, and the whole `activity` group. In a `health` line, they show **what was added since the last health line** (the delta). In `diagnostics.start` / `diagnostics.stop`, they show **the totals for the session**. Everything else is a gauge, which shows the value at that moment.

#### Health rollup

Health is `degraded` if any of these is true, and `healthy` otherwise. `reasons` lists each cause that's active:

| Reason | Condition |
|--------|-----------|
| `circuitBreakerOpen` | Several Leviton requests failed recently (the circuit breaker is open). The plugin keeps sending requests |
| `webSocketDown` | The WebSocket has been disconnected for more than 60s |
| `apiErrorRateHigh` | More than 50% of the recent API requests failed (the plugin only checks this once there are enough of them) |
| `tokenRefreshFailing` | The last sign-in failed. The plugin tries again on a schedule, and keeps using the current token in the meantime |

#### JSON field groups

| Group | Fields | Kind |
|-------|--------|------|
| `lifecycle` | `health`, `reasons`, `uptimeSec`, `pluginVersion` | gauges |
| `devices` | `cloud`, `total`, `on`, `byType{}`, `stateless`, `excluded` | gauges |
| `websocket` | `state`, `lastEventAgeSec`, `subscribed` (gauges); `reconnects` (delta) | mixed |
| `circuitBreaker` | `state`, `lastTripAt` (gauges); `trips` (delta) | mixed |
| `rateLimiter` | `available` (gauge); `throttled` (delta) | mixed |
| `cache` | `size` (gauge); `hitRate` (worked out from the hits and misses in the interval) | mixed |
| `polling` | `cadenceSec`, `lastDurationMs` (gauges); `ok`, `failed` (deltas) | mixed |
| `token` | `expiresInSec`, `lastRefreshAt` (gauges); `refreshes` (delta) | mixed |
| `api` | `p50Ms`, `p95Ms` (gauges over a limited number of recent requests); `requests`, `errors` (deltas) | mixed |
| `activity` | `commandsSent`, `externalChanges`, `externalChangesBySource` (`atSwitch`, `switchCommand`, `switchTimer`, `switchSchedule`, `leviton`, `levitonOrSwitch`, `otherApiClient`, `pluginPoll`), `retries` | deltas |

What the device counts mean:

- `cloud` is every device that the API returned at discovery.
- `total` is the number of HomeKit accessories that you can control. The connectivity sensor and button controllers don't count.
- `stateless` and `excluded` say how many devices the last discovery left out for each reason.

You find `cloud`, `stateless`, and `excluded` in the JSON (in the `devices` group) and in the discovery line that the plugin logs once at startup. The plain-text diagnostics line only shows the live `on/total` gauge.

> `reasons` is a list of cause codes, both in the JSON and in the `DiagnosticsSnapshot` type. It's empty when the plugin is healthy. The plain-text line shows the same causes in brackets, for example `Health: degraded [circuitBreakerOpen]`. The plugin logs that line once per interval. It's a warning in the interval where health changes from healthy to degraded. The degraded lines after that are info, until the plugin recovers.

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

The start and stop lines have the same shape, with totals in the counters. They also have a `config` group without private data. It holds settings such as `diagnosticsInterval`, `pollInterval`, and `structuredLogs`, and the number of exclusions, but never the email, password, or token.

---

## Advanced Troubleshooting

### Debug Mode

To see more in the log, set `loglevel` to `debug`:

```json
{
  "platform": "MyLevitonDecoraSmart",
  "name": "My Leviton",
  "email": "...",
  "password": "...",
  "loglevel": "debug"
}
```

Debug lines appear in the normal Homebridge log with `[debug]` in front. You don't need Homebridge's own debug mode (`-D`).

The debug log shows:
- API requests and responses
- WebSocket connection events
- Details about device discovery
- Changes that HomeKit sends
- Status reads that the plugin dropped because a newer WebSocket update arrived (`Ignored status read for …`)

No log line shows the ids of your account, your person record, or your residences. The log numbers accounts and residences instead, in the order that Leviton lists them, and shows `***` for an id in a request address. Device names and device numbers do appear.

### Common Issues

#### "No devices found"

1. Make sure that you can sign in to the My Leviton app with the same email and password
2. Check that your devices are online in the My Leviton app
3. Make sure that the devices belong to your account
4. Check `excludedModels`/`excludedSerials` in your config

#### "Could not sign in to My Leviton"

The sign-in failed, but Leviton didn't say that the password is wrong. The cause was, for example, a timeout, a network error, or a 5xx from Leviton.

The plugin keeps sending requests with its current token until the token expires, and Leviton accepts or refuses each one. If there's no token (for example at startup), HomeKit changes fail at once (No Response) until the next attempt works.

The plugin tries to sign in again after 15 seconds, then waits twice as long each time, up to 5 minutes. When it works, the log says `Sign-in to My Leviton works again`. If the problem lasts, check the internet connection of your Homebridge machine, and check whether the My Leviton app works.

#### "Leviton rejected the sign-in"

While Leviton rejects your email and password, the plugin tries to sign in again after 1 minute, then less often, up to every 30 minutes. It keeps sending requests with its current token until the token expires, and Leviton accepts or refuses each one. If Leviton no longer accepts the token, HomeKit changes fail (No Response) until you fix the password in the plugin settings.

If you changed the password in the My Leviton app, update it in the plugin settings and restart Homebridge. If the rejection was temporary on Leviton's side, the plugin recovers by itself at the next try.

1. Check your email and password again
2. Try signing out of the My Leviton app and back in
3. Enter the password exactly as you type it in the My Leviton app. Don't URL-encode special characters, because the plugin sends the password as you typed it.
4. Make sure that MFA/2FA isn't turned on for the account

#### "WebSocket disconnected"

- This is normal, and the plugin reconnects by itself
- Check that your firewall allows `wss://my.leviton.com`
- If it happens often, check whether your internet connection is stable

#### Devices show No Response

1. Look for `Could not sign in`, `rejected the sign-in` or `Could not read the device list` in the log
2. Check that the My Leviton app works
3. See [When Home Shows No Response](#when-home-shows-no-response) for each case

#### Devices show wrong state

1. Control the device from the My Leviton app, so that its state syncs
2. Restart Homebridge, so that the plugin reads everything again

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
| **Automatic Retry** | After a network or 5xx error, the plugin repeats the request and waits longer each time. It doesn't do this after a 401, 403, or 429 |
| **Self-Healing Startup** | If Leviton can't be reached at startup, or only part of the account loaded, the plugin tries discovery again and waits longer each time |
| **Rate Limiting** | The plugin sends at most 300 writes a minute, so that Leviton doesn't start refusing them |
| **Response Caching** | The plugin keeps the answer to a single-device read for 2 seconds, so it sends fewer API calls |
| **Request Deduplication** | If the same device is read twice at the same time, both reads share one API call |
| **Circuit Breaker** | The plugin notices when requests to Leviton start failing and logs it (`Leviton requests failing`), and logs it when they work again. This never stops a request: polls, discovery, and HomeKit changes keep going |
| **Account Isolation** | Each client has its own circuit breaker, rate limiter, and cache |
| **Auto-Reconnect** | The WebSocket reconnects by itself, and waits longer after each try |
| **Token Refresh** | The plugin gets a new token before the old one expires |
| **Connectivity Sensor** | An optional HomeKit contact sensor shows whether the cloud can be reached, so you can set up alerts |

### Resource Cleanup

When Homebridge shuts down, the plugin:
- Closes all WebSocket connections
- Stops all timers and intervals
- Fails HomeKit changes that are still waiting, so none of them is reported as done

---

## Running as Child Bridge

The plugin is more stable if you run it as a child bridge:

1. In the Homebridge UI, go to **Plugins**
2. Click the wrench icon on `homebridge-myleviton`
3. Turn on **Child Bridge**
4. Restart Homebridge

What you get:
- If the plugin crashes, your other plugins keep running
- The plugin has its own HomeKit bridge, which you pair separately
- You can restart the plugin without restarting Homebridge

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

Coverage has to be at least 80% (statements, branches, functions, lines).

---

## API Reference

### LevitonDecoraSmartPlatform

The main platform class, which the plugin registers with Homebridge.

**Constructor:**
- `log`: the Homebridge logger
- `config`: the platform config from config.json
- `api`: the Homebridge API

**Key methods** (these are internal, and listed to help you find your way in the code):
- `validateConfig()`: checks the required config fields
- `discoverDevices()`: gets the device list from every residence
- `addAccessory(device)`: creates the HomeKit accessory for a device

### Leviton API Client

Handles everything that goes to and comes from the My Leviton cloud.

**Key Methods:**
- `login(email, password)`: sign in and get a session token
- `getResidentialPermissions(personId, token)`: list the residential account permissions
- `getResidentialAccount(accountId, token)`: get an account and the id of its primary residence
- `getResidences(residenceObjectId, token)`: list every residence of an account (v2)
- `getDevices(residenceId, token)`: get the devices (`iotSwitches`)
- `getDeviceStatus(deviceId, token)`: read power, brightness, motion, occupancy
- `setDeviceState(deviceId, token, { power, brightness })`: set power, level, or both in one request (used for HomeKit writes)
- `setPower(deviceId, token, power)`: turn a device on or off
- `setBrightness(deviceId, token, brightness)`: set the dimmer level

The platform (`LevitonDecoraSmartPlatform`) refreshes the token, not the client.
Live updates come from `LevitonWebSocket` (a separate module), not from the client.

---

## License

Copyright 2026 tbaur

Licensed under the Apache License, Version 2.0. See [LICENSE](../LICENSE) file for details.

