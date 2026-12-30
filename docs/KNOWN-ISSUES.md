# Known Issues

**homebridge-myleviton**

Some things that **happen in Leviton's cloud** can look like a problem with the plugin, but they're expected and usually harmless. This page describes them, says what the plugin does about each one, and tells you when to look into it.

For settings, diagnostics fields, and general troubleshooting, see [README-DETAILED.md](README-DETAILED.md).

---

## Summary

| Issue | Typical log / signal | Action needed? |
|---------|---------------------|----------------|
| WebSocket **502 Bad Gateway** | `WebSocket error: Unexpected server response: 502` | Usually **no**. The plugin reconnects by itself |
| WebSocket disconnect / 1006 | `WebSocket closed: 1006 (connection dropped)` | Usually **no**. The plugin reconnects by itself |
| Slow write warning | `The write handler for the characteristic 'On' ... was slow to respond!` | Usually **no**. See [Slow write warnings](#slow-write-warnings) |
| Light turns back on after a paddle press | `Switch applied command` right after `At switch` | **Sometimes**. See [Light turns back on](#a-light-turns-back-on-after-you-turn-it-off-at-the-switch) |
| One REST error in the diagnostics | `api ... err 1` with `health: healthy` | Usually **no**. See [Silent API errors](#silent-api-errors-in-diagnostics) |
| The cloud stays out of reach | `No Response` in Home after about 4 minutes, and the connectivity sensor is open | **Yes**. Look into it, or open an issue |
| Sign-in failure | `Could not sign in to My Leviton` | Usually **no**. The plugin tries again after 15 seconds, then less often, up to every 5 minutes |
| Sign-in rejected | `Leviton rejected the sign-in` | **Yes**. Check your email and password |

---

## Leviton cloud endpoint flakiness

The plugin talks to Leviton's cloud at `https://my.leviton.com` (REST) and `wss://my.leviton.com/socket/websocket` (live updates). Now and then, that cloud returns errors for a short time: a **502 Bad Gateway**, a dropped connection, or a backend that's briefly unavailable. That happens even when your network and your Homebridge setup are fine.

This is a limitation on **Leviton's side**. The plugin can't stop Leviton from returning 502s, but it's built to handle them:

- **WebSocket:** the plugin reconnects by itself, waits longer after each try, and never gives up. Right after a reconnect, it reads every device again
- **REST:** the plugin repeats a request that failed with a network or 5xx error. While live updates are down, it also polls every 30s (default) as a safety net
- **Startup:** if Leviton can't be reached when Homebridge starts, or only part of your account loaded, the plugin tries discovery again. You don't have to restart

If your devices still respond in Home, and you see reconnect lines after the errors, the plugin is recovering by itself, as it should. If neither the WebSocket nor a status read has covered a device for about 4 minutes, Home shows No Response instead of an old state. That ends by itself when the plugin can read the device again.

---

## WebSocket 502 Bad Gateway

### What you see

```
[myleviton] WebSocket error: Unexpected server response: 502
```

You often see this after it:

```
[myleviton] WebSocket reconnecting in 1s (1/10)
...
[myleviton] WebSocket authenticated and ready
```

Several users have reported this (see [issue #37](https://github.com/tbaur/homebridge-myleviton/issues/37)).

### What it means

A **502 Bad Gateway** comes from Leviton's load balancer or gateway, while the plugin is opening the WebSocket (the **upgrade handshake**). Leviton's backend was briefly unavailable when the plugin tried to connect. Your Homebridge config and your credentials did **not** cause this. Neither did your firewall, as long as REST already works.

The `ws` library reports the failed handshake as an `error` event, and the plugin logs it at **error** level. The handler for the connection's `close` event then schedules a reconnect.

### What the plugin does

1. Logs the error once for each failed try
2. Reconnects, and waits longer each time: 1s → 2s → 4s … up to **60s**. The wait goes back to 1s when the server sends `ready`, after 10 tries (see the next step), or after a token refresh. If a server accepts the connection and then drops it before `ready`, the wait keeps growing
3. After **10** quick tries, waits **60s** and then starts again at 1s. It never gives up
4. Keeps **REST polling** (every **30s** by default), so HomeKit stays current while live updates are down
5. Reads every device again as soon as the WebSocket is back, so changes made during the drop show up within seconds, not at the next poll. It reads them once more a minute later, because Leviton's answers can be behind a change
6. Reconnects on purpose after a token refresh. It doesn't report the cloud as offline for that, and it reads every device again after it too

### When to ignore it

- A few 502s a day, each followed by `WebSocket authenticated and ready`
- You can still control your devices in Home (maybe a few seconds slower without live updates)
- The connectivity sensor, if you turned it on, stays closed through short reconnects

### When to follow up

Open a [GitHub issue](https://github.com/tbaur/homebridge-myleviton/issues), or add to an existing one, if you see:

- Accessories that show **No Response** for many minutes
- `WebSocket unavailable after 10 attempts`, **and** no recovery for a long time
- `WebSocket auth failed`. This one has a different cause: the credentials, not a 502

Include the part of the log from a few minutes before the error until the plugin has reconnected, or until it's clear that it can't.

---

## Other transient WebSocket events

These also happen often with Leviton. The plugin handles them the same way: it reconnects, and uses REST in the meantime.

| Event | Example log | Notes |
|-------|-------------|-------|
| Normal remote close | `WebSocket closed normally by remote` | The plugin reconnects |
| Connection dropped | `WebSocket closed: 1006 (connection dropped)` | The server or a proxy ended the connection without a close frame. The plugin reconnects |
| Silent connection | `WebSocket silent for 61s: reconnecting` | Nothing arrived for two 30s ping cycles. The plugin closes the socket and reconnects |
| Connection timeout | `WebSocket connection timeout` | There was no response within `connectionTimeout` (default 10s). The plugin reconnects |
| Never ready | `WebSocket not ready in time: reconnecting` | The socket opened, but Leviton didn't finish the sign-in within `connectionTimeout`. The plugin reconnects |
| Auth close | `WebSocket auth failed: 1008 .... Trying again in 60 seconds.` | Leviton refused the token on the socket. The plugin tries again every 60s, and also right after the next token refresh. Only the first one in a row is a warning |
| Token not accepted | `WebSocket not ready in time` twice, then `WebSocket did not accept the token: signing in again` | When Leviton no longer accepts a token, it goes silent instead of closing the connection. After 2, 4, 8… such connections in a row, the plugin signs in again, unless it signed in within the last 5 minutes |
| Token refresh reconnect | `WebSocket authenticated and ready` with no close line before it | The plugin reconnected on purpose after a token refresh. This isn't an outage |

If you see disconnects all the time, and not just now and then, make sure your network allows outbound **HTTPS/WSS** to `my.leviton.com`.

---

## Slow write warnings

### What you see

```
This plugin slows down Homebridge. The write handler for the characteristic 'On' on the accessory '<name>' was slow to respond!
```

You often see it near WebSocket `1006` drops, with a normal result line after it:

```
[myleviton] <name>: OFF (HomeKit | 4200ms)
```

### What it means

When you turn something on or off in HomeKit, or change its brightness, the plugin sends that to Leviton's cloud and waits for Leviton to confirm it before it answers HomeKit. Homebridge logs this warning when the answer takes more than 3 seconds. So when Leviton's cloud is slow, you see the warning even though the plugin is working correctly.

The plugin doesn't answer HomeKit before Leviton confirms the change. If it did, the warning would go away, but Home could show a light as on when the light is off.

### What the plugin does

1. Finishes every change within **8 seconds**. HomeKit's limit is 9 seconds, so HomeKit always gets the real result
2. Gives each attempt **2.5 seconds**. If an attempt gets no answer, a network error, or a 5xx, the plugin sends the change again after a short pause (250 ms, then twice as long each time). It makes up to 5 attempts, as long as they fit in the 8 seconds
   - While Leviton's load balancer has a burst of failures, about half of the requests fail, so a second or third attempt usually gets through.
   - If an attempt is slow and Leviton applies it after all, the switch gets the same command twice.
   - If somebody changes the switch to something else in those same few seconds, the plugin doesn't send the command again, so it doesn't undo what they did. The change from HomeKit fails, and Home shows what the switch reported. This only applies to a change made at the switch after the HomeKit change. A late report of an earlier change at the switch doesn't count, and neither does the echo of an earlier HomeKit change.
3. Never holds a change back because other requests failed. While the load balancer has a burst of failures, about half of the requests still succeed
4. Counts a change as done as soon as Leviton repeats the command on the WebSocket (its echo) and the echo shows the state you asked for, even if the answer to the request itself is late
   - If the plugin had to send the request again, the log then says `<name>: ON 30% (HomeKit | 2614ms, 2 attempts, ws confirmed)`.
   - Leviton can echo a change with a level as two updates. The change is done once both have arrived.
   - The switch's own reports never count, because they can come many seconds later and describe an earlier command.
   - A status read never counts either, because Leviton's REST answers can be seconds behind the switch.
   - If a change starts within 11 seconds of another change to the same light, the plugin waits for Leviton's answer, because the echo it sees could belong to the earlier change.
5. Cancels the request and reports a failure if Leviton hasn't confirmed the change within 8 seconds. The log shows `<name>: ON (HomeKit) failed after ...`. Home shows No Response until the plugin has read the device again, because Leviton may have applied the change. If the change was never sent, the state stays as it was
6. Reads that device again **3 seconds** after a failed change, because Leviton sometimes applies a change after the request failed
7. Waits for the sign-in to My Leviton before it sends a change during startup, within the same 8 seconds. If the sign-in doesn't finish, the change fails with `not signed in to My Leviton yet`

### When to ignore it

- You see the warning now and then, at the same time as WebSocket drops or other signs that Leviton is slow
- The `(HomeKit | ...)` line or the next state update shows the device in the state you asked for

### When to follow up

- Most changes are slow for hours, or most changes fail
- Home shows a state that doesn't match the device for longer than one poll interval

---

## A light turns back on after you turn it off at the switch

### What you see

```
[myleviton] Zone One: OFF (At switch | Delivery: 45ms)
[myleviton] Zone One: ON (Switch applied command | Delivery: 48ms)
```

The light comes back on within about 2 seconds after somebody turned it off at the paddle. Nothing sent it a command at that moment. With `loglevel: debug`, the log shows no `sender=cloud` update for the switch, and no HomeKit write to it, before the light comes back on.

### What it means

The switch repeats the last command that it got from Leviton's cloud. The light comes back at the level that command set, even when the command is many minutes old.

In logs so far, this only happened when the light had last been turned on from the cloud (for example by a HomeKit automation), and never when somebody had turned it on at the paddle. It doesn't happen every time, and some switches do it while others in the same home don't.

The plugin sends power and level in one request, but that doesn't prevent it. The cause is inside Leviton's switch or cloud.

Sometimes the switch turns the light back on without giving a reason for the change. The log then labels it `At switch`.

### What the plugin does

1. Shows the state that the switch reports, so Home shows the light on again
2. Labels the change `Switch applied command`, so you can see in the log that the switch turned the light back on, and not an app or an automation
3. Doesn't turn the light off again by itself

### When to follow up

If it keeps happening on a switch, report it to Leviton support. Set `loglevel` to `debug`, and include the `Device update:` lines from just before the paddle press until just after the light came back on. They show `sender=switch changeReason=1` for the paddle press, then `sender=switch changeReason=3` when the light comes back on, with no `sender=cloud` update between them.

---

## Silent API errors in diagnostics

### What you see

If you set `diagnosticsInterval`, a health line can show a small number of errors while the status is still healthy:

```
[myleviton] Health: healthy | devices 12/40 on | ws connected | api p50 350ms p95 520ms (req 38, err 1)
```

At the default `loglevel: "info"`, you don't see a matching **warn** or **error** line in the log.

### What it means

The `err` counter counts **REST requests that failed** after all their retries: a timeout, a short network problem, a 5xx from Leviton, or an answer that the plugin can't parse. If Leviton's WebSocket update confirms a HomeKit change before Leviton answers the request, the plugin stops that request, and it doesn't count as an error.

To judge the number, it helps to know how many requests the plugin sends:

- Each poll reads one device list per residence. That's about 30 an hour per residence while the WebSocket is connected (with the default `connectedPollInterval` of 120 seconds), and 120 an hour while it's down.
- Each reconnect adds two requests per residence.
- A device that the plugin reads on its own adds about 40 an hour, and then the plugin reads the lists about 40 times an hour too.
- Each HomeKit change adds one request.

One error among all of these now and then is a single failure that has already passed.

If a poll can't read a residence's device list, the plugin only logs that at **`debug`**:

```
Could not read the device list for residence 1: <reason>
```

The log numbers your residences in the order that Leviton lists them, and never shows their ids.

At the default **info** log level, you don't see those lines, so the diagnostics can say `err 1` while the rest of the log looks clean. If the list of the same residence fails in 3 polls in a row, the plugin logs one **warn** line about it, and an info line when it can read the list again.

The plugin reads some devices on their own: accessories that it kept from the cache and that weren't in any list at startup. For those, it logs `Polling skipped for <device name>: <reason>` at debug instead.

### What the plugin does

- Keeps the state that Home shows when a poll fails, and doesn't replace it with an old or assumed value. While a list fails, the plugin doesn't read the devices on it one by one instead. Home only shows No Response for a device that the WebSocket doesn't cover and that no read has reached for about 4 minutes (see [When Home Shows No Response](README-DETAILED.md#when-home-shows-no-response))
- Repeats a request by itself after a network error, a timeout, or a 5xx
- Polls again at the next interval, which usually works. Health stays **healthy** unless the error rate goes over its limit (see [README-DETAILED.md](README-DETAILED.md#diagnostics-optional))

### How to see the underlying error

Set `"loglevel": "debug"` in your platform config, then make the problem happen again or wait for the next failed poll. The `Could not read the device list ...` line (or `Polling skipped for ...`, for a device that's read on its own) says what went wrong, such as a timeout, a 5xx, or a network error, with private data removed.

---

## Diagnostics vs logs

| Signal | Where | Typical use |
|--------|-------|-------------|
| `WebSocket error: ... 502` | Homebridge log (`error`) | You see it at the default log level |
| `Health: ... err N` | Diagnostics health line (`diagnosticsInterval` > 0) | The number of REST failures in each interval |
| `Could not read the device list ...` | Homebridge log (`debug`; `warn` after 3 polls in a row) | Why a poll failed for one residence |
| `Polling skipped for ...` | Homebridge log (`debug` only) | Why a read failed for a device that's read on its own |

To get a regular health line, set `"diagnosticsInterval": 300` (or a similar value). Add `"structuredLogs": true` if you want it as JSON. HomeKit doesn't show any of this. [README-DETAILED.md](README-DETAILED.md#diagnostics-optional) explains the fields.

---

## Escalation checklist

Before you open an issue, check these:

1. **Plugin version:** you use the latest release ([npm](https://www.npmjs.com/package/homebridge-myleviton) / [changelog](../CHANGELOG.md))
2. **Credentials:** you can sign in to the My Leviton app with them
3. **Impact:** are your devices really wrong or not responding, or do you only see lines in the log?
4. **Logs:** for a WebSocket problem, include the error lines and the reconnect lines. For REST or diagnostics, try `loglevel: "debug"` first

If a failure goes on, report it with your plugin version, Homebridge version, Node.js version, and OS, and a part of the log. Take your email, your password, any tokens, and anything else that's private out of the log first. Paste only this plugin's lines, because Homebridge prints your HomeKit setup code when it starts.

---

## Related documentation

- [README-DETAILED.md: Advanced Troubleshooting](README-DETAILED.md#advanced-troubleshooting)
- [FEATURES.md: Reliability features](FEATURES.md)
- [GitHub issue #37: WebSocket 502 discussion](https://github.com/tbaur/homebridge-myleviton/issues/37)
