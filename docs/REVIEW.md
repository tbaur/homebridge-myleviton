# Security, Reliability, Maintainability & Serviceability Review

*Last reviewed: 2026-09-12 (env password kept off `config.json`; JSON `"email"` redaction)*

This page records what a distinguished/principal-level code review found at one **point in time**. It describes the code as it was then, and it doesn't claim that there are no defects.

---

## Security — Strong

| Area | Status | Notes |
|------|--------|-------|
| **Credential Handling** | ✅ | The plugin only uses the password to sign in. If you set `MYLEVITON_PASSWORD`, the plugin puts it in its own copy of the config, not in the Homebridge config, so saving the settings can't write it into `config.json` |
| **Token Masking** | ✅ | `maskToken()` masks tokens in the logs. The debug lines for sign-in hide JSON `"email"` values as well as `email=` ones |
| **Error Sanitization** | ✅ | `sanitizeError()`, and `sanitizeStackTrace()` for errors written as JSON |
| **Input Validation** | ✅ | The validators cover the fields in the schema, including the connectivity and diagnostics options |
| **HTTPS Only** | ✅ | Every API call goes to `https://my.leviton.com` |
| **WebSocket Payload Validation** | ✅ | The plugin checks the type of each field that comes in. If it can't parse a frame, it only logs the size of the frame |
| **npm Audit / CI** | ✅ | `0 vulnerabilities`, and CI has an audit job |

**Remaining risk:** Homebridge stores a password that you enter in the settings page in plain text in `config.json`, and the docs say so. `MYLEVITON_PASSWORD` stays out of that file. Wherever you keep the password, you still have to protect that machine.

---

## Reliability — Strong

| Area | Status | Notes |
|------|--------|-------|
| **Self-Healing Startup** | ✅ | The plugin repeats a failed startup for as long as it takes, and waits longer each time (15s → 5min), so it recovers by itself after a long outage |
| **Multi-Residence Discovery** | ✅ | Merges the devices of every account in the residential permissions. The plugin doesn't read a residence that's shared with you directly |
| **Token Lifecycle** | ✅ | The plugin uses a default lifetime when the API leaves out `ttl`. After a token refresh, the WebSocket reconnects without reporting a false outage |
| **WebSocket Reconnect** | ✅ | The plugin waits longer after each failed try (`ready`, a full round of tries, or a token refresh resets the wait), and never gives up. It closes a silent socket after two missed ping cycles. After every reconnect it polls all devices, and once more a minute later. It repeats each of those two polls until it works, so it doesn't miss a change made during the drop |
| **HomeKit Writes** | ✅ | A write ends within 8s (HAP's timeout is 9s), so HomeKit always gets the real result. After a failed write, the plugin reads the device again |
| **State Freshness** | ✅ | Home shows No Response instead of a state that Leviton hasn't reported in this run, or one that neither the WebSocket nor a read has covered for about 4 minutes |
| **Connectivity Sensor** | ✅ | Online when the WebSocket is connected **or** a recent REST poll worked. It also reports an outage that started before a restart |
| **Polling** | ✅ | Reads each residence's device list at regular intervals, with one request per residence. This also shows whether REST can be reached |
| **Diagnostics Gating** | ✅ | Diagnostics only start after discovery has succeeded |

---

## Maintainability — Good (improving)

| Area | Status | Notes |
|------|--------|-------|
| **TypeScript** | ✅ | Strict types, with minimal HAP interfaces in `src/types/hap.ts` |
| **Test Coverage** | ✅ | `npm test` enforces a coverage threshold, and the coverage **includes `platform.ts`** |
| **Model Registry** | ✅ | `src/platform/device-models.ts` is the one place that lists the models |
| **Code Organization** | ⚠️ | `platform.ts` is still the largest module. The plan is to move more of it into separate modules |

---

## Serviceability — Strong

| Area | Status | Notes |
|------|--------|-------|
| **Leveled / Structured Logs** | ✅ | Plain-text lines stay easy to read. The plugin only adds the structured JSON context when `structuredLogs` is on |
| **Diagnostics** | ✅ | A missing WebSocket doesn't report a false `webSocketDown`, and the docs explain how the plugin works out its health |
| **Config Schema ↔ Validators** | ✅ | A `diagnosticsInterval` of 1–29 becomes 30, as the docs say. The deprecated `pollingInterval` is in the schema |
| **Status Endpoints** | ✅ | `client.getStatus()`, `ws.getStatus()` |
| **Integration Smoke Tests** | ✅ | `tests/integration/smoke.test.ts` (no live API) |

---

## Summary

| Category | Assessment |
|----------|------------|
| **Security** | Ready for production. The remaining risk is the password in the config, and the docs explain it |
| **Reliability** | Ready for production. The audit fixes in 3.7.5 took care of the edge cases |
| **Maintainability** | Good. The main thing left to refactor is the large platform module |
| **Serviceability** | Strong. The plugin is easy to observe, and the docs and validators agree |

### Overall: Production Ready ✅

```
Tests:       see README (unit + integration smoke)
Coverage:    see npm test report (includes platform.ts)
Lint:        0 errors
Audit:       0 vulnerabilities (at last review)
```

---

## Review Methodology

The principal engineering audit of 2026-06-14 looked at code quality, security, reliability, maintainability, serviceability, performance, and whether the docs match the code. Every finding was checked against the source, and fixed in the 3.7.5 release batch unless this page lists it as a remaining risk.
