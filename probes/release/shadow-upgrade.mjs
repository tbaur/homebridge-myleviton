#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Shadow upgrade: does upgrading from the released version to a candidate keep every accessory?
 *
 * It runs a throwaway Homebridge, bound to the loopback interface and never paired with a Home,
 * against the real account:
 *   1. the released version, which builds the cache an existing install has,
 *   2. the candidate, which is the upgrade,
 *   3. the candidate again, which is the second start after the upgrade.
 * Each phase stops the way a restart does. Then it compares the accessory caches: every accessory
 * must keep its UUID, name, category and services.
 *
 * The versions are checked out into git worktrees in a temporary folder outside the repo, next to
 * the Homebridge storage. The email and password are checked with one sign-in first, then written
 * into the config only while Homebridge starts: the file is deleted as soon as Homebridge has
 * read it. The folder and the worktrees are removed at the end, even after a second Ctrl-C.
 * With --fake it runs against the local fake server instead, with placeholder data.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { UsageError, formatDuration, parseCommandLine, parseDuration, run, sleep, stopSignal } from '../lib/cli.mjs'
import { readCredentials } from '../lib/credentials.mjs'
import { isRefusedSignIn, serviceFor, signIn } from '../lib/leviton.mjs'
import { say } from '../lib/output.mjs'
import { compareCaches, readCache } from './lib/caches.mjs'
import { REPO_ROOT, loadFake } from './lib/fake.mjs'
import { deleteConfigOnceLoaded, freePort, randomPin, startHomebridge, writeConfig } from './lib/homebridge.mjs'

const USAGE = `
Shadow upgrade: does upgrading from the released version to a candidate keep every accessory?
Runs a throwaway Homebridge on this machine only, never paired, against the real account.

Usage:
  node probes/release/shadow-upgrade.mjs [--from <ref>] [--to <ref>] [--fake] [--keep]
  npm run shadow-upgrade -- --to my-branch

Options:
  --from <ref>      The released version (default: the newest v* tag).
  --to <ref>        The candidate: a commit, branch or tag (default HEAD), or "." for the working
                    tree as it is. The plugin runs from dist/, so commit or build dist/ first.
  --first <time>    How long the released version runs (default 3m).
  --upgrade <time>  How long the candidate runs the first time (default 10m).
  --second <time>   How long the candidate runs the second time (default 3m).
  --fake            Use the local fake Leviton server and placeholder data instead of the account.
  --keep            Keep the logs and caches in the temporary folder, and print where it is. They
                    hold the account's device data. The credentials are never kept.
  -h, --help        Show this help.

Without --fake it asks for the My Leviton email and password (or reads LEVITON_EMAIL and
LEVITON_PASSWORD), checks them with one sign-in, and stops if Leviton refuses them.`

const WORK_PREFIX = 'myleviton-shadow-'

/** @param {string[]} args */
const git = args => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: {
      from: { type: 'string' },
      to: { type: 'string', default: 'HEAD' },
      first: { type: 'string', default: '3m' },
      upgrade: { type: 'string', default: '10m' },
      second: { type: 'string', default: '3m' },
      fake: { type: 'boolean', default: false },
      keep: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  }), false)
  const phases = /** @type {const} */ ([
    ['released', 'from', parseDuration(values.first, 'first')],
    ['upgrade', 'to', parseDuration(values.upgrade, 'upgrade')],
    ['second-start', 'to', parseDuration(values.second, 'second')],
  ])
  const fromRef = values.from ?? newestTag()
  const fromCommit = commitOf(fromRef)
  const toCommit = values.to === '.' ? null : commitOf(values.to)
  say(`Released version: ${fromRef} (${fromCommit.slice(0, 9)}). Candidate: ${toCommit === null ? 'the working tree' : `${values.to} (${toCommit.slice(0, 9)})`}.`)
  if (toCommit === fromCommit) {
    say('The two are the same commit, so this only checks that a restart keeps every accessory.')
  }
  removeLeftoverCredentials()

  /** @type {Record<string, unknown> | null} */
  let platform = null
  if (!values.fake) {
    const credentials = await readCredentials()
    // One sign-in first: a typo in the hidden password would otherwise mean a failed sign-in in
    // every phase, and an empty cache that compares as unchanged.
    const check = await signIn(serviceFor(undefined), credentials.email, credentials.password)
    if (!check.session) {
      say(isRefusedSignIn(check.res)
        ? `Leviton refused the email or password (HTTP ${check.res.status}). Nothing was started.`
        : `Could not sign in to check the email and password (${check.res.status ? `HTTP ${check.res.status}` : check.res.error ?? 'no answer'}). Try again later.`)
      return 1
    }
    platform = { email: credentials.email, password: credentials.password }
  }

  const stop = stopSignal()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), WORK_PREFIX))
  fs.chmodSync(work, 0o700)
  const storage = path.join(work, 'storage')
  const logs = path.join(work, 'logs')
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 })
  /** @type {string[]} */
  const worktrees = []
  /** @type {import('./lib/homebridge.mjs').RunningHomebridge | null} */
  let running = null
  let cleanedUp = false
  // Runs on any exit, including a second Ctrl-C, so the credentials and worktrees never outlive the run.
  const cleanUp = () => {
    if (cleanedUp) {
      return
    }
    cleanedUp = true
    running?.kill()
    fs.rmSync(path.join(storage, 'config.json'), { force: true })
    for (const dir of worktrees) {
      try {
        git(['worktree', 'remove', '--force', dir])
      } catch (error) {
        process.stderr.write(`Could not remove the worktree at ${dir}: ${error instanceof Error ? error.message : String(error)}\n`)
      }
    }
    if (!values.keep) {
      fs.rmSync(work, { recursive: true, force: true })
    }
  }
  process.on('exit', cleanUp)

  /** @type {Awaited<ReturnType<ReturnType<typeof loadFake>['startFakeLeviton']>> | null} */
  let fake = null
  /** @type {string[]} */
  const problems = []

  try {
    /**
     * @param {string} name
     * @param {string} commit
     * @returns {string} the plugin folder
     */
    const checkout = (name, commit) => {
      const dir = path.join(work, name)
      git(['worktree', 'add', '--detach', dir, commit])
      worktrees.push(dir)
      // The plugin needs `ws` at run time; the repo's node_modules has it.
      fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir')
      if (!fs.existsSync(path.join(dir, 'dist', 'index.js'))) {
        throw new UsageError(`${commit.slice(0, 9)} has no built dist/, so it cannot run as a plugin.`)
      }
      return dir
    }
    const plugins = { from: checkout('released', fromCommit), to: toCommit === null ? REPO_ROOT : checkout('candidate', toCommit) }

    if (values.fake) {
      const module = loadFake()
      fake = await module.startFakeLeviton(Array.from({ length: 6 }, (_, i) => module.placeholderDevice(i + 1, (i + 1) % 3 === 0 ? { model: 'DW15S' } : {})))
      platform = { email: module.FAKE_EMAIL, password: module.FAKE_PASSWORD }
    }
    if (!platform) {
      throw new Error('No platform config was set up.')
    }
    const port = await freePort()
    const pin = randomPin()

    /** @type {{ label: string, file: string }[]} */
    const snapshots = []
    for (const [label, which, durationMs] of phases) {
      if (stop.aborted) {
        break
      }
      say(`${new Date().toISOString()} Phase ${label}: running ${which === 'from' ? 'the released version' : 'the candidate'} for ${formatDuration(durationMs)}.`)
      const logFile = path.join(logs, `${label}.log`)
      const configFile = writeConfig(storage, { port, pin, name: 'Leviton Shadow', platform })
      const homebridge = startHomebridge({ storage, plugin: plugins[which], logFile, fake: fake ? { api: fake.apiUrl, ws: fake.wsUrl } : null })
      running = homebridge
      await deleteConfigOnceLoaded(configFile, logFile, homebridge)
      await Promise.race([sleep(durationMs, stop), homebridge.done])
      if (homebridge.exited() && !stop.aborted) {
        problems.push(`Homebridge exited early in phase ${label}. See its log${values.keep ? ` in ${logs}` : ' (run with --keep to keep it)'}.`)
        break
      }
      const stopped = await homebridge.stop()
      if (stopped.killed) {
        problems.push(`Homebridge did not stop within 30 s in phase ${label}.`)
      }
      if (stop.aborted) {
        break
      }
      const cache = path.join(storage, 'accessories', 'cachedAccessories')
      if (!fs.existsSync(cache)) {
        problems.push(`Phase ${label} left no accessory cache.`)
        break
      }
      const file = path.join(work, `cache-${label}.json`)
      fs.copyFileSync(cache, file)
      snapshots.push({ label, file })
      const log = fs.readFileSync(logFile, 'utf8')
      const count = (/** @type {RegExp} */ pattern) => (log.match(pattern) ?? []).length
      say(`  ${readCache(file).size} accessories in the cache. ${count(/\[error\]|ERROR/g)} error lines, ${count(/Removing|unregister/gi)} removal lines in the log.`)
      if (label === 'released' && readCache(file).size === 0) {
        problems.push('The released version found no accessories, so there is nothing to compare. Its log says why.')
        break
      }
    }

    for (let i = 1; i < snapshots.length; i++) {
      const before = snapshots[i - 1]
      const after = snapshots[i]
      if (!before || !after) {
        continue
      }
      const result = compareCaches(readCache(before.file), readCache(after.file))
      say(`\n${before.label} -> ${after.label}: ${result.before} accessories before, ${result.after} after.`)
      for (const note of result.notes) {
        say(`  note: ${note}`)
      }
      for (const problem of result.problems) {
        say(`  PROBLEM: ${problem}`)
      }
      if (result.problems.length > 0) {
        problems.push(`${before.label} -> ${after.label}: ${result.problems.length} accessories changed`)
      } else {
        say('  OK: the same accessories, names, categories and services.')
      }
    }
    if (!stop.aborted && problems.length === 0 && snapshots.length < phases.length) {
      problems.push('Not every phase finished.')
    }
  } finally {
    await fake?.close()
    cleanUp()
    if (values.keep) {
      say(`\nKept the logs and caches in ${work}. They hold the account's device data; delete the folder when done.`)
    }
  }

  if (stop.aborted) {
    say('\nRESULT: stopped before the end, so this run proves nothing')
    return 130
  }
  for (const problem of problems) {
    say(`PROBLEM: ${problem}`)
  }
  say(problems.length > 0 ? '\nRESULT: problems found' : '\nRESULT: the upgrade keeps every accessory')
  return problems.length > 0 ? 1 : 0
})

/**
 * Deletes the config of any earlier run that was killed before it could clean up, because it
 * may hold credentials. A config younger than two minutes may belong to a run that is starting
 * Homebridge right now, so it is left alone. The rest of such a folder is left for
 * `git worktree prune` and the system.
 */
function removeLeftoverCredentials() {
  for (const name of fs.readdirSync(os.tmpdir()).filter(entry => entry.startsWith(WORK_PREFIX))) {
    const config = path.join(os.tmpdir(), name, 'storage', 'config.json')
    if (fs.existsSync(config) && Date.now() - fs.statSync(config).mtimeMs > 120_000) {
      fs.rmSync(config, { force: true })
      say(`Deleted a config left by an earlier run: ${config}`)
    }
  }
  git(['worktree', 'prune'])
}

/**
 * The newest release tag.
 * @returns {string}
 */
function newestTag() {
  const tag = git(['tag', '--list', 'v*', '--sort=-v:refname']).split('\n')[0]
  if (!tag) {
    throw new UsageError('There is no v* tag; pass --from.')
  }
  return tag
}

/**
 * @param {string} ref
 * @returns {string} the full commit id
 */
function commitOf(ref) {
  try {
    return git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])
  } catch (error) {
    if (error instanceof Error && 'status' in error) {
      throw new UsageError(`"${ref}" is not a commit, branch or tag in this repo.`)
    }
    throw error
  }
}
