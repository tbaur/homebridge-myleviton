# Known Issues

**homebridge-myleviton**

This document describes **expected, Leviton-side behavior** that can look like a plugin problem but is usually harmless. It also explains what the plugin does about each case and when you should follow up.

For configuration, diagnostics fields, and general troubleshooting, see [README-DETAILED.md](README-DETAILED.md).

---

## Summary

| Issue | Typical log / signal | Action needed? |
|---------|---------------------|----------------|
| WebSocket **502 Bad Gateway** | `WebSocket error: Unexpected server response: 502` | Usually **no** — auto-reconnects |
| WebSocket disconnect / 1006 | `WebSocket closed: 1006 (connection dropped)` | Usually **no** — auto-reconnects |
| Slow write warning | `The write handler for the characteristic 'On' ... was slow to respond!` | Usually **no** — see [Slow write warnings](#slow-write-warnings) |
| Light turns back on after a paddle press | `Switch applied command` right after `At switch` | **Sometimes** — see [Light turns back on](#a-light-turns-back-on-after-you-turn-it-off-at-the-switch) |
| Single REST error in diagnostics | `api ... err 1` with `health: healthy` | Usually **no** — see [Silent API errors](#silent-api-errors-in-diagnostics) |
| Sustained cloud outage | `No Response` in Home after about 4 minutes, connectivity sensor open | **Yes** — investigate / open an issue |
| Sign-in failure | `Could not sign in to My Leviton` | Usually **no** — retried after 15 seconds, up to every 5 minutes |
| Auth failure | `Leviton rejected the sign-in` | **Yes** — check credentials |

---

## Leviton cloud endpoint flakiness

The plugin talks to Leviton's cloud at `https://my.leviton.com` (REST) and `wss://my.leviton.com/socket/websocket` (real-time push). That infrastructure occasionally returns transient errors — **502 Bad Gateway**, connection drops, and brief backend unavailability — even when your network and Homebridge setup are fine.

This is a **server-side** limitation. The plugin cannot prevent Leviton from returning 502s. It is built to tolerate them:

- **WebSocket:** automatic reconnect with exponential backoff, then indefinite long-tail retry; every device is re-read right after a reconnect
- **REST:** automatic retry for transient network/5xx errors; polling every 30s (default) as a safety net when push is down
- **Startup:** discovery retries after transient boot-time outages, also when only part of the account loaded, instead of waiting for a restart

If devices stay responsive in Home and reconnect lines appear after errors, you are seeing normal self-healing behavior. When neither the WebSocket nor a status read covers a device for about 4 minutes, Home shows No Response instead of an old state. It ends by itself when the devices can be read again.

---

## WebSocket 502 Bad Gateway

### What you see

```
[myleviton] WebSocket error: Unexpected server response: 502
```

Often followed by:

```
[myleviton] WebSocket reconnecting in 1s (1/10)
...
[myleviton] WebSocket authenticated and ready
```

This pattern is reported by multiple users (see [issue #37](https://github.com/tbaur/homebridge-myleviton/issues/37)).

### What it means

A **502 Bad Gateway** is returned by Leviton's load balancer or gateway during the WebSocket **upgrade handshake**. Their backend was briefly unavailable when the plugin tried to connect. This is **not** caused by your Homebridge config, firewall (assuming REST already works), or credentials.

The `ws` library surfaces the failed handshake as an `error` event; the plugin logs it at **error** level, then the connection `close` handler schedules a reconnect.

### What the plugin does

1. Logs the error once for that failed attempt
2. Reconnects with exponential backoff: 1s → 2s → 4s … capped at **60s**. The backoff resets only after the server sends `ready`, so a server that accepts the connection and then drops it keeps backing off.
3. After **10** quick attempts, continues retrying every **60s** indefinitely (long-tail retry)
4. Keeps **REST polling** (default every **30s**) so HomeKit state stays current while push reconnects
5. Re-reads every device as soon as the WebSocket reconnects, so changes made during the drop show up within seconds instead of at the next poll, and once more a minute later, because Leviton's answers can lag a change
6. Does not report the cloud as offline for the deliberate reconnect after a token refresh, and re-reads every device after it too

### When to ignore it

- A few 502s per day, each followed by `WebSocket authenticated and ready`
- Devices remain controllable in Home (maybe a few seconds slower without push)
- Optional connectivity sensor (if enabled) stays closed through brief reconnects

### When to follow up

Open or update a [GitHub issue](https://github.com/tbaur/homebridge-myleviton/issues) if you see:

- Accessories stuck **No Response** for many minutes
- `WebSocket unavailable after 10 attempts` **and** no recovery for an extended period
- `WebSocket auth failed` (different root cause — credentials, not 502)

Include a log excerpt from a few minutes before the error through successful reconnect (or sustained failure).

---

## Other transient WebSocket events

These are also common on Leviton's endpoint and handled the same way (reconnect + REST fallback):

| Event | Example log | Notes |
|-------|-------------|-------|
| Normal remote close | `WebSocket closed: 1000 (normal closure)` | Reconnect scheduled |
| Connection dropped | `WebSocket closed: 1006 (connection dropped)` | The server or a proxy ended the connection without a close frame; reconnect scheduled |
| Silent connection | `WebSocket silent for 61s; reconnecting` | Nothing arrived for two 30s ping cycles; the plugin closes the socket and reconnects |
| Connection timeout | `WebSocket connection timeout` | No response within `connectionTimeout` (default 10s); reconnect scheduled |
| Never ready | `WebSocket not ready in time: reconnecting` | The socket opened but Leviton did not finish sign-in within `connectionTimeout`; reconnect scheduled |
| Auth close | `WebSocket auth failed: 1008 .... Trying again in 60 seconds.` | Leviton refused the token on the socket. The plugin retries every 60s and reconnects right away after the next token refresh. Only the first one in a row is a warning |
| Token not accepted | `WebSocket not ready in time` twice, then `WebSocket did not accept the token: signing in again` | Leviton goes silent on a token it no longer accepts instead of closing. After 2, 4, 8… such connections in a row the plugin signs in again, unless it signed in within the last 5 minutes |
| Token refresh reconnect | `WebSocket authenticated and ready` with no close line before it | Deliberate reconnect after token refresh; not an outage |

Ensure your network allows outbound **HTTPS/WSS** to `my.leviton.com` if disconnects are constant (not occasional).

---

## Slow write warnings

### What you see

```
This plugin slows down Homebridge. The write handler for the characteristic 'On' on the accessory '<name>' was slow to respond!
```

Often near WebSocket `1006` drops, and followed by a normal result line:

```
[myleviton] <name>: OFF (HomeKit | 4200ms)
```

### What it means

Every on/off or brightness change from HomeKit is sent to Leviton's cloud, and the plugin waits for Leviton to confirm it before it answers HomeKit. Homebridge logs this warning when the answer takes more than 3 seconds. When Leviton's cloud is slow, the warning appears even though the plugin is working correctly.

The plugin does not answer HomeKit before Leviton confirms the change. If it did, the warning would go away, but Home could show a light as on when the light is off.

### What the plugin does

1. Finishes every write within **8 seconds**, below HomeKit's 9-second limit, so HomeKit always gets the real result
2. Gives each attempt **2.5 seconds**. An attempt that gets no answer, a network error or a 5xx is sent again after a short pause (250 ms, then twice as long each time), up to 5 attempts as long as they fit in the 8 seconds. During a load balancer burst about half of requests fail, so a second or third attempt usually gets through. A slow attempt that Leviton applies after all means the switch gets the same command twice. When somebody changes the switch to something else in those same few seconds, the command is not sent again, so it does not undo that: the write fails, and Home shows what the switch reported. Only a change made at the switch after the HomeKit change does this, not the late report of an earlier one, and not the echo of an earlier HomeKit change.
3. Never holds a write back because other requests failed: during a load balancer burst about half of requests still succeed
4. Counts a write as done as soon as Leviton's echo of the command on the WebSocket shows the requested state, even when the answer to the request itself is late. When a request had to be sent again, the log then says `<name>: ON 30% (HomeKit | 2614ms, 2 attempts, ws confirmed)`. Leviton can echo a change with a level as two updates, and the write is done once both have come. The switch's own reports never count, because they can come many seconds later and describe an earlier command. A status read never counts either, because Leviton's REST answers can lag the switch by seconds. A write that starts within 11 seconds of another write to the same light waits for Leviton's answer, because the echo it sees may be the earlier write's.
5. If Leviton has not confirmed the change within 8 seconds, cancels the request and reports a failure; Home shows No Response until the device is read again, because Leviton may have applied the change (a change that was never sent leaves the state as it was), and the log shows `<name>: ON (HomeKit) failed after ...`
6. Re-reads that device **3 seconds** after a failed write, because Leviton sometimes applies a change after the request failed
7. During startup, waits for the sign-in to My Leviton before sending a write, within the same 8 seconds; if the sign-in does not finish, the write fails with `not signed in to My Leviton yet`

### When to ignore it

- Occasional warnings that line up with WebSocket drops or other signs of Leviton slowness
- The `(HomeKit | ...)` line or the next state update shows the device in the state you asked for

### When to follow up

- Most writes are slow for hours, or most writes fail
- Home shows a state that does not match the device for longer than one poll interval

---

## A light turns back on after you turn it off at the switch

### What you see

```
[myleviton] Zone One: OFF (At switch | Delivery: 45ms)
[myleviton] Zone One: ON (Switch applied command | Delivery: 48ms)
```

The light comes back on within about 2 seconds after the paddle turned it off. Nothing sent a command to it at that moment: with `loglevel: debug`, there is no `sender=cloud` update for the switch and no HomeKit write to it before the return.

### What it means

The switch applies the last command that it got from Leviton's cloud again. The light comes back at the level that command set, even when the command is many minutes old. In logs so far, this happened only when the light had last been turned on from the cloud (for example by a HomeKit automation), never when it had been turned on at the paddle. It does not happen every time, and some switches do it while others in the same home do not. Sending power and level in one request, which the plugin does, does not prevent it. The cause is inside Leviton's switch or cloud.

The switch sometimes reports the return without a change reason. The log then labels it `At switch`.

### What the plugin does

1. Shows the state that the switch reports, so Home shows the light on again
2. Labels the return `Switch applied command`, so the log shows that the switch turned the light back on, not an app or an automation
3. Does not turn the light off again by itself

### When to follow up

If it keeps happening on a switch, report it to Leviton support. Set `loglevel` to `debug` and include the `Device update:` lines around a return: they show `sender=switch changeReason=1` for the paddle press, then `sender=switch changeReason=3` for the return, with no `sender=cloud` update between them.

---

## Silent API errors in diagnostics

### What you see

With `diagnosticsInterval` enabled, a health heartbeat may show a small error count with otherwise healthy status:

```
[myleviton] Health: healthy | devices 12/40 on | ws connected | api p50 350ms p95 520ms (req 38, err 1)
```

No matching **warn** or **error** line appears in the log at default `loglevel: "info"`.

### What it means

The `err` counter tracks **failed logical REST requests** (after retries are exhausted): timeouts, network blips, Leviton 5xx responses, or an answer that cannot be parsed. A HomeKit change that Leviton's WebSocket update confirms before its request is answered is not an error, even though the plugin stops that request. Each poll reads one device list per residence: about 30 an hour per residence while the WebSocket is connected (the default `connectedPollInterval` of 120 seconds), and 120 an hour while it is down. Each reconnect adds two requests per residence. A device that is read on its own adds about 40 an hour, and makes the lists about 40 an hour too. Each HomeKit change adds one request. An occasional error among them is an isolated transient failure.

Each poll reads each residence's device list once. A list that cannot be read is logged at **`debug`** only:

```
Could not read the device list for residence 1: <reason>
```

The log numbers your residences in the order that Leviton lists them; it never shows their ids. At the default **info** log level, those lines are hidden — so diagnostics can report `err 1` while the main log looks clean. If the same residence's list fails in 3 polls in a row, a **warn** line says so once, and an info line says when it can be read again. A device that is read on its own (an accessory kept from the cache that was not in any list at startup) logs `Polling skipped for <device name>: <reason>` at debug instead.

### What the plugin does

- Keeps the state in Home on a poll failure (does not push stale/fallback values), and does not fall back to reading each device on its own while a list fails. Home shows No Response only for a device that the WebSocket does not cover and that no read has reached for about 4 minutes (see [When Home Shows No Response](README-DETAILED.md#when-home-shows-no-response))
- Retries transient errors automatically (network, timeout, 5xx)
- Next poll cycle usually succeeds; health stays **healthy** unless error rate crosses thresholds (see [README-DETAILED.md](README-DETAILED.md#diagnostics))

### How to see the underlying error

Set `"loglevel": "debug"` in your platform config and reproduce or wait for the next poll failure. The `Could not read the device list ...` line (or `Polling skipped for ...` for a device read on its own) includes the sanitized error (timeout, 5xx, network, etc.).

---

## Diagnostics vs logs

| Signal | Where | Typical use |
|--------|-------|-------------|
| `WebSocket error: ... 502` | Homebridge log (`error`) | Visible at default log level |
| `Health: ... err N` | Diagnostics heartbeat (`diagnosticsInterval` > 0) | Aggregate REST failures per interval |
| `Could not read the device list ...` | Homebridge log (`debug`; `warn` after 3 polls in a row) | Per-residence poll failure detail |
| `Polling skipped for ...` | Homebridge log (`debug` only) | Failure detail for a device read on its own |

Enable `"diagnosticsInterval": 300` (or similar) plus optional `"structuredLogs": true` for periodic health snapshots without exposing data in HomeKit. See [README-DETAILED.md](README-DETAILED.md#diagnostics-optional) for field definitions.

---

## Escalation checklist

Before opening an issue, confirm:

1. **Plugin version** — use the latest release ([npm](https://www.npmjs.com/package/homebridge-myleviton) / [changelog](../CHANGELOG.md))
2. **Credentials** — login works in the My Leviton app
3. **Impact** — are devices actually wrong or unresponsive, or only log noise?
4. **Logs** — for WebSocket issues, include error + reconnect lines; for REST/diagnostics, try `loglevel: "debug"` first

Report sustained failures with environment details (plugin version, Homebridge version, Node.js, OS) and a scrubbed log excerpt (no email, password, or tokens).

---

## Related documentation

- [README-DETAILED.md — Advanced Troubleshooting](README-DETAILED.md#advanced-troubleshooting)
- [FEATURES.md — Reliability features](FEATURES.md)
- [GitHub issue #37 — WebSocket 502 discussion](https://github.com/tbaur/homebridge-myleviton/issues/37)
