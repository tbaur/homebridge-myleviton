# Probes

These are development tools. The probes measure how the My Leviton cloud behaves from your own network, so that you can check what the plugin assumes in its retries, polling, and reconnects. The release tools in `release/` check a release candidate on a real Homebridge before it ships.

None of this is part of the published plugin, because npm only installs `dist/`.

## Safety rules

- **Read-only.** No probe changes a device. Only `sign-in.mjs --try-token-changes` sends a change at all, and it only changes the probe's own tokens.
- **Credentials.** A probe reads the email and password from `LEVITON_EMAIL` and `LEVITON_PASSWORD`. If those aren't set, it asks for them, and doesn't show the password while you type. Both stay in memory. It's safer to let the probe ask, because a password that you type into a command line can end up in the shell history.
- **Only Leviton or a local server.** A probe only talks to `https://my.leviton.com` or to a local test server (`127.0.0.1` or `localhost`). It refuses any other `--base-url`, so a typo can't send the password somewhere else.
- **One refused sign-in stops the probe.** Leviton can lock an account after too many failed sign-ins. So when Leviton refuses a sign-in with any 4xx answer, the probe stops and doesn't try again. If a sign-in fails with a 5xx or a network error, only `availability.mjs` tries again, after 1 minute and then less often.
- **Tokens.** Each sign-in creates a token on the account, which Leviton expires on its own. Run the probes that sign in when you need them, not in a loop. `availability.mjs` signs in again at most every 15 minutes, and at most 10 times in a run. `sign-in.mjs --try-token-changes` asks for a longer lifetime for two tokens, and signs those two out again.
- **Shareable output.** The output is meant to be safe to share:
  - The probe replaces the email, the password, and every token with `[redacted]`, in any letter case.
  - It replaces ids with aliases such as `id-1`, so you can still see which records are about the same device.
  - It only keeps values from Leviton's records for a fixed list of state fields, such as `power`, `brightness`, `connected`, `lastUpdated` and `model`, and only when they look like a state value: a number, a short word, a version, or a timestamp. Every other field keeps its name and shows its type instead of its value, for example `"name": "<string>"`. That covers device names, serials, addresses, locations, and Matter codes. A field name that doesn't look like one, such as a serial number used as a key, gets an alias too.
  - If Leviton answers with an error, the probe only keeps the status code, error name, and error code, or the title of an HTML page. Leviton's error messages can repeat the request path, which has the account's ids in it.
  - It records a custom `--control-url` only as `custom`, because it could be a device on your network.
  - Still, read a file before you share it. There's one exception to all of this: `websocket.mjs --show-values` prints whole frames on your terminal. The file it writes is still the safe form.

## The probes

| Probe | Question it answers | Signs in | Default length |
|---|---|---|---|
| `availability.mjs` | Can this network reach the cloud, minute by minute? | Yes | 24 hours |
| `load-balancer.mjs` | When requests fail, is it Leviton's load balancer, and do all of its addresses fail at once? | No | 20 minutes |
| `retry.mjs` | After a failed request, does a retry do better on the same connection or on a new one? | No | 6 hours |
| `api-shape.mjs` | What do the sign-in, the device list, and the single-device read return, and how does Leviton answer an unknown id or a bad token? | Yes | About a minute |
| `freshness.mjs` | After the WebSocket pushes a change, how long does it take until REST shows it? You change lights while it runs. | Yes | 15 minutes |
| `sign-in.mjs` | How long does a token last, is the email case-sensitive, and can a token be read or extended? | Yes, 1 to 4 times | Under a minute |
| `websocket.mjs` | Does the WebSocket work from here, and what does it send? | Yes | 60 seconds |

Every probe explains what it does and which options it has when you run it with `--help`.

## Running a probe

The probes need Node.js and the repo's dependencies (`npm ci`). Run them from the repo root:

```bash
node probes/availability.mjs --duration 6h
```

```bash
node probes/websocket.mjs --duration 2m
```

Every cloud probe accepts these options:

| Option | Meaning |
|---|---|
| `--base-url <url>` | The service to probe: `https://my.leviton.com` (the default, or `LEVITON_BASE_URL`), or a local test server. |
| `--out <dir>` | The folder for the output files (default `probes/output`, or `PROBES_OUTPUT_DIR`). |
| `-h`, `--help` | Shows the probe's help. |

You can write a duration as `500ms`, `90s`, `15m` or `6h`. If you press Ctrl-C, a long probe stops once the checks in progress finish, which can take up to 45 seconds, and it still writes its report. If you press Ctrl-C a second time, it quits at once, without the report.

If a run takes several hours, use a terminal that stays open, such as a `tmux` session.

## Output

Each run writes two files to `probes/output/`, which git ignores:

- `<probe>-<time>.jsonl` has one JSON record per check, each with a UTC timestamp.
- `<probe>-<time>-report.md` is the summary.

Only your user account can read them. You can build the availability report again from its records, for example after a crash:

```bash
node probes/availability.mjs --report probes/output/availability-<time>.jsonl
```

## About each probe

### availability.mjs

Every 60 seconds, this probe makes one read-only REST request, and opens and closes one WebSocket session. It also requests a control URL on another service (Google's `generate_204` by default), so you can tell a failure of your own network from a failure at Leviton.

One more WebSocket session stays open all the time. The probe records every time the server drops it, with the number of pings and pongs just before the drop. Each request uses a new connection, and the probe doesn't retry anything, so the report shows the raw failure rate.

It signs in once. If Leviton stops accepting the token, the probe keeps using it, because those failures are data too. It signs in again 15 minutes after the last sign-in at the earliest.

The report has a summary for each check, the drops of the long session, the comparison with the control URL, a table by hour, the failure windows, and every failure with its response headers and error code. It doesn't name an account.

### load-balancer.mjs

This probe doesn't sign in. Twice a second, it sends `GET /api/` on a new connection to every address that `my.leviton.com` resolves to, all at the same moment. Leviton's app has no method at that path, so a healthy app answers with a 404 JSON error. If you see a 502 or 504 with the header `server: awselb/2.0`, the AWS load balancer wrote it.

Every fifth round, the probe also requests `/`, which the load balancer answers itself. If `/` keeps working while `/api/` fails, the load balancer is up and the app behind it isn't. Every tenth round, it opens a WebSocket to one address and waits for the challenge.

A round waits for its slowest answer, so while answers are slow, there's more than 500 ms between rounds. The report says how often the rounds really ran. For each address, it shows how many requests failed and how. It also shows how often every address failed in the same round, and the failure windows.

### retry.mjs

This probe doesn't sign in. Every 2 seconds, it sends `GET /api/` on one connection that it keeps open. When the answer is a 5xx or a network error, it retries four times: on the same connection and on a new one, right away and again after 500 ms. The order is random for each failure. You only learn something when a request fails, so run it long enough to catch some failures.

### api-shape.mjs

This probe signs in, reads every device list, reads each device on its own (150 ms apart), and reads the lists again. The report lists the fields of each answer, and compares the state fields of the list with the single read. If a single read fails, the report counts it separately and leaves it out of the comparison.

The probe also tries device ids that the account can't see, and a bad token over REST and the WebSocket. The WebSocket check with the bad token waits up to `--socket-wait` (15 seconds by default) for an answer.

### freshness.mjs

This probe signs in, subscribes to every device over the WebSocket, and waits for you to change lights at the paddle or in the My Leviton app. Each push starts a sampler. Every 1.5 seconds, the sampler reads the device on its own and reads the device list, until both show the pushed state or 45 seconds have passed. At most two samplers run at a time, so change one light at a time, and wait for its line before you change it again.

The probe measures each lag until the moment that the answer arrived. It records every read, so you can compare a stale answer with the push's `lastUpdated`. If a read gets an error instead of an answer, the report counts it separately. If the WebSocket drops, the probe reconnects after 2 seconds, then less often while it keeps failing.

### sign-in.mjs

This probe signs in and reports how long the token lasts and which fields the sign-in response has. Then it signs in again with the email in another letter case (use `--skip-email-case` to skip that). It tries to read the token's metadata (`GET` only), and checks whether using a token extends it.

With `--try-token-changes`, it also sends `PUT` and `PATCH` requests for its own token, and signs in twice more, asking for a longer lifetime. It signs those two tokens out again at once, so that it doesn't leave a token on the account that might never expire.

### websocket.mjs

This probe signs in, subscribes to every device, and records every frame that the server sends, with one line per frame on the terminal. Change a light while it runs, and you see the push arrive. With `--wide`, it also looks for buttons, remotes, controllers, and scenes, and subscribes to those, to the residence, and to the account. That shows whether presses on a scene controller reach the cloud at all.

## Release tools

### Fault run

```bash
npm run fault-run -- --duration 2h
```

This tool runs a real Homebridge with the plugin from this repo's `dist/` against the fake Leviton server from `tests/support/fake-leviton.ts`. It causes failures on purpose: bursts of REST 502s in which about half the requests fail, WebSocket drops, refused socket upgrades, and revoked tokens. Meanwhile, switches change at the wall, and HomeKit sends writes over the HAP API. The fake server doesn't push some of the changes at the wall, so only polling finds those.

Every 10 minutes, the tool pauses the faults for 150 seconds, and then checks this:

- After each quiet period, HomeKit agrees with every switch.
- A write that HomeKit reports as done really reached the switch.
- Homebridge stays up, stops cleanly, and keeps every accessory in its cache.

Nothing leaves the machine. The plugin's REST client and WebSocket point at the fake server, and the tool refuses any fetch to another host. All data is placeholder data, and the bridge gets a random setup code.

If Homebridge exits during the run, or the run ends without a quiet check, that counts as a problem. The run folder in `probes/output/` has the Homebridge log and a `report.txt`. The exit code is 0 when the tool found no problem, and 130 when you stopped the run with Ctrl-C. To test another copy of the plugin, such as a worktree of a release candidate, use `--plugin <dir>`.

### Shadow upgrade

```bash
npm run shadow-upgrade
```

This tool checks that an upgrade from the released version to a candidate keeps every accessory, with the devices of the real account. It runs a throwaway Homebridge three times. That Homebridge only listens on the loopback interface, and is never paired with a Home:

1. The released version (the newest `v*` tag, or `--from`), which builds the cache that an existing install has.
2. The candidate (`HEAD`, or `--to`), which is the upgrade.
3. The candidate again, which is the second start after the upgrade.

Each phase stops the way a restart does. Then the tool compares the accessory caches. Every accessory must keep its UUID, name, category, and services, or HomeKit would lose its rooms, scenes, and automations.

The tool checks the versions out into git worktrees in a temporary folder outside the repo, together with the Homebridge storage. It removes the folder and the worktrees at the end, even after a second Ctrl-C or a closed terminal. The bridge gets a random setup code.

The tool asks for the email and password and checks them with one sign-in, so a typo stops it before anything starts. It only writes them into the Homebridge config while Homebridge starts, and deletes the file as soon as Homebridge has read it.

The candidate signs in and reads the account like any install. No Home is paired, so nothing sends it a write. If the released version finds no accessories, the run fails, because there'd be nothing to compare.

- The plugin runs from `dist/`, so commit the rebuilt `dist/` first, or use `--to .` to run the working tree as it is.
- `--keep` keeps the logs and caches, and prints where they are. They have the account's device data in them.
- `--fake` runs the same three phases against the fake server with placeholder data, so you can try the tool without an account.

## Tests and checks

- `tests/integration/probes.test.ts` runs every cloud probe for a short time against the fake Leviton server. It uses ids that can't show up by chance, so if one is in the output, it leaked. The test fails if any output contains the fake's email, password, token, ids, device names, serials, addresses, or Matter code. It also tests the redaction directly, and that a refused sign-in or a refused token never leads to repeated sign-ins.
- `npm run typecheck` checks the probes in strict mode, through `// @ts-check` and [tsconfig.json](tsconfig.json).
- `npm run lint` checks them with the same type-aware rules as the TypeScript sources.

CI doesn't run the release tools, because each one takes minutes. Run them by hand after you change them: `npm run fault-run -- --duration 3m` and `npm run shadow-upgrade -- --fake --first 20s --upgrade 20s --second 20s`.

## Adding a probe

- Answer one question per probe. Say which one in the first line of the file and in `--help`.
- Use the shared code in `lib/`:
  - `cli.mjs`: options, durations, Ctrl-C and exit codes.
  - `credentials.mjs`: the email and password.
  - `leviton.mjs`: the service URL, sign-in and discovery.
  - `http.mjs` and `socket.mjs`: timed requests and WebSocket sessions.
  - `output.mjs`, `redact.mjs` and `report.mjs`: records, reports and redaction.
- Only write output through `openRecorder` and `say`, which redact secrets. Never record Leviton's raw answers. Pass anything from a Leviton record through `describe` or `safeField`.
- Only add a field to the allowlist in `lib/redact.mjs` if its values can't identify a person or a place.
- Keep a probe read-only. If a probe changes anything, it needs an explicit option, and a line in the safety rules above.
- Add a case to `tests/integration/probes.test.ts`.
