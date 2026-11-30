# Probes

Development tools. The probes measure how the My Leviton cloud behaves from your own network, to check what the plugin's retries, polling and reconnects assume. The release tools in `release/` check a release candidate on a real Homebridge before it ships.

None of this is part of the published plugin. npm installs only `dist/`.

## Safety rules

- **Read-only.** No probe changes a device. The only probe that sends a change at all is `sign-in.mjs --try-token-changes`, and that change is to the probe's own tokens.
- **Credentials.** A probe reads the email and password from `LEVITON_EMAIL` and `LEVITON_PASSWORD`. If those are not set, it asks at a prompt that does not show the password. Both stay in memory. The prompt is the safer choice, because a password typed into a command line can end up in the shell history.
- **Only Leviton or a local server.** A probe talks to `https://my.leviton.com` or to a local test server (`127.0.0.1` or `localhost`). Any other `--base-url` is refused, so a typo cannot send the password somewhere else.
- **One refused sign-in stops the probe.** Leviton can lock an account after too many failed sign-ins, so when Leviton refuses a sign-in with any 4xx answer, a probe stops instead of trying again. A sign-in that fails with a 5xx or a network error is retried only by `availability.mjs`, after 1 minute and then less often.
- **Tokens.** Each sign-in creates a token on the account, which Leviton expires on its own. Run the probes that sign in when you need them, not in a loop. `availability.mjs` signs in again at most every 15 minutes, and at most 10 times in a run. `sign-in.mjs --try-token-changes` signs out the two tokens it asks a longer lifetime for.
- **Shareable output.** The output is meant to be safe to share:
  - The email, the password and every token are replaced with `[redacted]`, in any letter case.
  - Ids are replaced with aliases such as `id-1`, so records about the same device still match.
  - Values from Leviton's records are kept only for an allowlist of state fields, such as `power`, `brightness`, `connected`, `lastUpdated` and `model`, and only when they look like a state value: a number, a short word, a version or a timestamp. Every other field keeps its name and shows its type instead of its value, for example `"name": "<string>"`. That covers device names, serials, addresses, locations and Matter codes. A field name that does not look like one, such as a serial number used as a key, gets an alias too.
  - Of an error answer, only its status code, error name and error code are kept, or the title of an HTML page. Leviton's error messages can repeat the request path, which holds the account's ids.
  - A custom `--control-url` is recorded only as `custom`, because it could be a device on your network.
  - Read a file before you share it anyway. The one exception to all of this is `websocket.mjs --show-values`, which prints whole frames on your terminal. The file it writes is still the safe form.

## The probes

| Probe | Question it answers | Signs in | Default length |
|---|---|---|---|
| `availability.mjs` | Can this network reach the cloud, minute by minute? | Yes | 24 hours |
| `load-balancer.mjs` | When requests fail, is it Leviton's load balancer, and do all of its addresses fail at once? | No | 20 minutes |
| `retry.mjs` | After a failed request, does a retry do better on the same connection or on a new one? | No | 6 hours |
| `api-shape.mjs` | What do the sign-in, the device list and the single-device read return, and how does Leviton answer an unknown id or a bad token? | Yes | About a minute |
| `freshness.mjs` | After the WebSocket pushes a change, how long until REST shows it? You change lights while it runs. | Yes | 15 minutes |
| `sign-in.mjs` | How long does a token last, is the email case-sensitive, and can a token be read or extended? | Yes, 1 to 4 times | Under a minute |
| `websocket.mjs` | Does the WebSocket work from here, and what does it send? | Yes | 60 seconds |

Every probe explains itself and its options with `--help`.

## Running a probe

The probes need Node.js and the repo's dependencies (`npm ci`). Run them from the repo root:

```bash
node probes/availability.mjs --duration 6h
```

```bash
node probes/websocket.mjs --duration 2m
```

Options that every cloud probe accepts:

| Option | Meaning |
|---|---|
| `--base-url <url>` | The service to probe: `https://my.leviton.com` (the default, or `LEVITON_BASE_URL`), or a local test server. |
| `--out <dir>` | The folder for the output files (default `probes/output`, or `PROBES_OUTPUT_DIR`). |
| `-h`, `--help` | Show the probe's help. |

Durations look like `500ms`, `90s`, `15m` or `6h`. Ctrl-C stops a long probe once the checks in progress finish, which can take up to 45 seconds, and still writes its report. A second Ctrl-C quits at once, without the report.

A run of several hours needs a terminal that stays open, such as a `tmux` session.

## Output

Each run writes two files to `probes/output/`, which git ignores:

- `<probe>-<time>.jsonl` has one JSON record per check, each with a UTC timestamp.
- `<probe>-<time>-report.md` is the summary.

Only your user account can read them. To rebuild the availability report from its records, for example after a crash:

```bash
node probes/availability.mjs --report probes/output/availability-<time>.jsonl
```

## About each probe

### availability.mjs

Every 60 seconds it makes one read-only REST request, opens and closes one WebSocket session, and requests a control URL on another service (Google's `generate_204` by default), so that a failure of your own network can be told apart from a failure at Leviton. One more WebSocket session stays open all the time, and the probe records every time the server drops it, with the ping and pong counts just before the drop. Each request uses a new connection, and nothing is retried, so the report shows the raw failure rate.

It signs in once. If Leviton stops accepting the token, it keeps using it (the failures are data too) and signs in again 15 minutes after the last sign-in at the earliest.

The report has a summary per check, the long session's drops, the control comparison, an hourly table, the failure windows and every failure with the response headers and error code. It names no account.

### load-balancer.mjs

No sign-in. Twice a second it sends `GET /api/` on a new connection to every address that `my.leviton.com` resolves to, at the same moment. The app has no method at that path, so a healthy app answers with a 404 JSON error. A 502 or 504 with the header `server: awselb/2.0` was written by the AWS load balancer. Every fifth round it also requests `/`, which the load balancer answers itself: if `/` keeps working while `/api/` fails, the load balancer is up and the app behind it is not. Every tenth round it opens a WebSocket to one address and waits for the challenge.

A round waits for its slowest answer, so while answers are slow, rounds run less often than every 500 ms. The report states how often they really ran. It shows, per address, how many requests failed and how, how often every address failed in the same round, and the failure windows.

### retry.mjs

No sign-in. Every 2 seconds it sends `GET /api/` on one kept-alive connection. When the answer is a 5xx or a network error, it retries four times: on the same connection and on a new one, right away and again after 500 ms. The order is random for each failure. It learns something only when a request fails, so run it long enough to catch some failures.

### api-shape.mjs

It signs in, reads every device list, reads each device on its own (150 ms apart), and reads the lists again. The report lists the fields of each answer and compares the state fields of the list with the single read. A single read that fails is counted apart and left out of the comparison. It also tries device ids the account cannot see, and a bad token over REST and the WebSocket. The bad-token WebSocket check waits up to `--socket-wait` (15 seconds by default) for an answer.

### freshness.mjs

It signs in, subscribes to every device over the WebSocket, and waits for you to change lights at the paddle or in the My Leviton app. Each push starts a sampler that reads the device on its own and the device list every 1.5 seconds, until both show the pushed state or 45 seconds pass. At most two samplers run at a time, so change one light at a time and wait for its line before you change it again. Each lag is measured to the moment that answer arrived. Every read is recorded, so a stale answer can be compared with the push's `lastUpdated`. A read that gets an error instead of an answer is counted apart. If the WebSocket drops, it reconnects after 2 seconds, then less often while it keeps failing.

### sign-in.mjs

It signs in, reports the token lifetime and the fields of the sign-in response, then signs in again with the email in another letter case (skip that with `--skip-email-case`). It tries to read the token's metadata (`GET` only), and checks whether using a token extends it. With `--try-token-changes`, it also sends `PUT` and `PATCH` requests for its own token, and signs in twice more asking for a longer lifetime. It signs those two tokens out again at once, so that no token that might never expire is left on the account.

### websocket.mjs

It signs in, subscribes to every device and records every frame the server sends, with one line per frame on the terminal. Change a light while it runs to see the push arrive. With `--wide` it also looks for buttons, remotes, controllers and scenes, and subscribes to those, to the residence and to the account. That shows whether presses on a scene controller reach the cloud at all.

## Release tools

### Fault run

```bash
npm run fault-run -- --duration 2h
```

It runs a real Homebridge with the plugin from this repo's `dist/` against the fake Leviton server from `tests/support/fake-leviton.ts`. It injects failures: REST 502 bursts in which about half the requests fail, WebSocket drops, refused socket upgrades and revoked tokens. Meanwhile switches change at the wall (some changes are not pushed, so only polling finds them), and HomeKit sends writes over the HAP API. Every 10 minutes it pauses the faults for 150 seconds and then checks the following:

- After each quiet period, HomeKit agrees with every switch.
- A write that HomeKit reports as done really reached the switch.
- Homebridge stays up, stops cleanly, and keeps every accessory in its cache.

Nothing leaves the machine. The plugin's REST client and WebSocket are pointed at the fake server, and any fetch to another host is refused. All data is placeholder data, and the bridge gets a random setup code. If Homebridge exits during the run, or the run ends without a quiet check, that counts as a problem. The run folder in `probes/output/` holds the Homebridge log and a `report.txt`. The exit code is 0 when no problem was found, and 130 when the run was stopped with Ctrl-C. `--plugin <dir>` tests another copy of the plugin, such as a worktree of a release candidate.

### Shadow upgrade

```bash
npm run shadow-upgrade
```

It checks that upgrading from the released version to a candidate keeps every accessory, with the real account's devices. It runs a throwaway Homebridge, bound to the loopback interface and never paired with a Home, three times:

1. The released version (the newest `v*` tag, or `--from`), which builds the cache that an existing install has.
2. The candidate (`HEAD`, or `--to`), which is the upgrade.
3. The candidate again, which is the second start after the upgrade.

Each phase stops the way a restart does. The tool then compares the accessory caches: every accessory must keep its UUID, name, category and services, or HomeKit would lose its rooms, scenes and automations.

The versions are checked out into git worktrees in a temporary folder outside the repo, together with the Homebridge storage. The tool asks for the email and password and checks them with one sign-in, so that a typo stops it before anything starts. It writes them into the Homebridge config only while Homebridge starts, and deletes the file as soon as Homebridge has read it. The folder and the worktrees are removed at the end, even after a second Ctrl-C or a closed terminal. The bridge gets a random setup code.

The candidate signs in and reads the account like any install. With no Home paired, nothing sends it a write. If the released version finds no accessories, the run fails, because there would be nothing to compare. The plugin runs from `dist/`, so commit the rebuilt `dist/` first, or use `--to .` to run the working tree as it is. `--keep` keeps the logs and caches, which hold the account's device data, and prints where they are. `--fake` runs the same three phases against the fake server with placeholder data, to try the tool without an account.

## Tests and checks

- `tests/integration/probes.test.ts` runs every cloud probe briefly against the fake Leviton server, with ids distinctive enough that finding one means it leaked. It fails if any output contains the fake's email, password, token, ids, device names, serials, addresses or Matter code. It also tests the redaction directly, and that a refused sign-in or a refused token never leads to repeated sign-ins.
- `npm run typecheck` checks the probes in strict mode through `// @ts-check` and [tsconfig.json](tsconfig.json).
- `npm run lint` checks them with the type-aware rules that the TypeScript sources use.

The release tools are not run in CI, because each takes minutes. Run them by hand after changing them: `npm run fault-run -- --duration 3m` and `npm run shadow-upgrade -- --fake --first 20s --upgrade 20s --second 20s`.

## Adding a probe

- Answer one question per probe. Say it in the first line of the file and in `--help`.
- Use the shared code in `lib/`:
  - `cli.mjs`: options, durations, Ctrl-C and exit codes.
  - `credentials.mjs`: the email and password.
  - `leviton.mjs`: the service URL, sign-in and discovery.
  - `http.mjs` and `socket.mjs`: timed requests and WebSocket sessions.
  - `output.mjs`, `redact.mjs` and `report.mjs`: records, reports and redaction.
- Write output only through `openRecorder` and `say`, which redact secrets. Never record Leviton's raw answers. Pass anything from a Leviton record through `describe` or `safeField`.
- Add a field to the allowlist in `lib/redact.mjs` only if its values cannot identify a person or a place.
- Keep a probe read-only. A probe that changes anything needs an explicit option, and a line in the safety rules above.
- Add a case to `tests/integration/probes.test.ts`.
