#!/usr/bin/env node
// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Sign-in probe: how do sign-in and tokens behave?
 *
 * - How long a token lasts, and what the sign-in response carries.
 * - Whether the email is case-sensitive: a second sign-in with the email in another case.
 * - Whether the account's token metadata can be read, and whether using a token extends it.
 * - With --try-token-changes only: whether a token can be extended by changing it, and whether
 *   a sign-in can ask for a longer lifetime. These send PUT and PATCH requests for the probe's
 *   own token and sign in twice more. The two extra tokens, which may have been granted a longer
 *   lifetime, are signed out again at once.
 *
 * It never changes a device. Every other sign-in creates a token on the account, which Leviton
 * expires on its own after its lifetime. Run it once, not in a loop: Leviton can lock an account
 * after too many failed sign-ins.
 */

import { parseArgs } from 'node:util'
import { COMMON_OPTIONS, parseCommandLine, parseDuration, run, sleep } from './lib/cli.mjs'
import { readCredentials } from './lib/credentials.mjs'
import { isSuccess, request, summarize } from './lib/http.mjs'
import { display, isRecord, keysOf, numberOf } from './lib/json.mjs'
import { apiGet, isRefusedSignIn, serviceFor, signIn, signOut } from './lib/leviton.mjs'
import { openRecorder, say } from './lib/output.mjs'
import { addSecret, describe, safeField } from './lib/redact.mjs'

const USAGE = `
Sign-in probe: token lifetime, whether the email is case-sensitive, and whether tokens can be
read or extended. It never changes a device.

Usage:
  node probes/sign-in.mjs [--skip-email-case] [--try-token-changes] [--pause 2s]

Options:
  --skip-email-case     Skip the second sign-in with the email in another case.
  --try-token-changes   Also try to extend the probe's own token with PUT and PATCH, and sign in
                        twice more asking for a longer lifetime, then sign those two tokens out.
                        Off by default.
  --pause <time>        Pause between sign-ins, and between the reads that check whether using a
                        token extends it (default 2s).

Each sign-in creates a new token on the account, which Leviton expires on its own.`

const YEAR_SEC = 365 * 86_400

run(async () => {
  const { values } = parseCommandLine(USAGE, () => parseArgs({
    options: {
      ...COMMON_OPTIONS,
      'skip-email-case': { type: 'boolean', default: false },
      'try-token-changes': { type: 'boolean', default: false },
      pause: { type: 'string', default: '2s' },
    },
  }))
  const pauseMs = parseDuration(values.pause, 'pause')
  const service = serviceFor(values['base-url'])
  const { email, password } = await readCredentials()
  const out = openRecorder('sign-in', values.out)
  const lines = ['# My Leviton sign-in and tokens', '', `Run at ${new Date().toISOString()} against ${service.base}. No device was changed.`, '']

  // 1. Sign in with the email as typed.
  const first = await signIn(service, email, password)
  out.record({ check: 'login', ok: first.session !== null, ...summarize(first.res) })
  if (!first.session) {
    const why = isRefusedSignIn(first.res) ? 'Leviton refused the email or password' : `HTTP ${first.res.status} ${first.res.error ?? ''}`
    say(`Sign-in failed: ${why}. Nothing else was tried, so that no further failed attempt is counted.`)
    out.report([...lines, `Sign-in failed: ${why}. Nothing else was tried.`])
    return 1
  }
  const session = first.session
  const user = isRecord(session.login.user) ? session.login.user : {}
  const ttl = numberOf(session.login.ttl)
  out.record({ check: 'token', ttl, created: safeField(session.login, 'created'), keys: keysOf(session.login), userKeys: keysOf(user), user: describe(pick(user, ['useTwoFactor', 'emailVerified', 'loginAttempts'])) })
  lines.push('## Sign-in', '')
  lines.push(`- Token lifetime (ttl): ${ttl === undefined ? 'missing' : `${ttl} s, ${(ttl / 86_400).toFixed(1)} days`}`)
  lines.push(`- Response fields: ${(keysOf(session.login) ?? []).join(', ')}`)
  lines.push(`- \`user\` fields: ${(keysOf(user) ?? []).join(', ') || 'none'}`)
  lines.push(`- Two-factor sign-in: ${display(safeField(user, 'useTwoFactor')) || 'not reported'}. Failed sign-in count: ${display(safeField(user, 'loginAttempts')) || 'not reported'}.`, '')

  // 2. The same email in another case.
  if (!values['skip-email-case']) {
    const variant = otherCase(email)
    addSecret(variant)
    await sleep(pauseMs)
    const second = await signIn(service, variant, password)
    out.record({ check: 'login-other-case', ok: second.session !== null, ...summarize(second.res) })
    lines.push('## Is the email case-sensitive?', '')
    lines.push(second.session
      ? `Leviton accepted the email with its letters in another case (HTTP ${second.res.status}), so the email is not case-sensitive.`
      : `Leviton did not accept the email with its letters in another case (HTTP ${second.res.status} ${second.res.error ?? ''}), so the email is case-sensitive, or the second sign-in failed for another reason.`, '')
  }

  // 3. Token metadata, read-only.
  const tokenPath = `/AccessTokens/${encodeURIComponent(session.token)}`
  const personPath = `/Person/${encodeURIComponent(session.userId)}`
  /** @type {[string, string][]} label, path */
  const reads = [
    ['GET /AccessTokens/{token}', tokenPath],
    ['GET /Person/{id}/accessTokens/{token}', `${personPath}/accessTokens/${encodeURIComponent(session.token)}`],
    ['GET /Person/{id}/accessTokens', `${personPath}/accessTokens`],
    ['GET /Person/{id}/accessTokens/count', `${personPath}/accessTokens/count`],
  ]
  lines.push('## Can the token be read?', '')
  for (const [label, readPath] of reads) {
    const res = await apiGet(service, session.token, readPath)
    out.record({ check: 'token-read', label, ok: isSuccess(res), ...summarize(res), answer: describe(res.json) })
    lines.push(`- \`${label}\`: ${statusText(res)}${isSuccess(res) ? `, fields: ${(keysOf(res.json) ?? (Array.isArray(res.json) ? [`list of ${res.json.length}`] : [])).join(', ')}` : ''}`)
  }
  const before = await apiGet(service, session.token, tokenPath)
  for (let i = 0; i < 3; i++) {
    await sleep(pauseMs)
    await apiGet(service, session.token, `${personPath}/residentialPermissions`)
  }
  const after = await apiGet(service, session.token, tokenPath)
  out.record({ check: 'token-after-use', before: describe(before.json), after: describe(after.json), beforeStatus: before.status, afterStatus: after.status })
  lines.push('', isSuccess(before) && isSuccess(after)
    ? `Using the token three times ${same(before.json, after.json, ['created', 'ttl']) ? 'did not change' : 'changed'} its created time or lifetime.`
    : 'Whether using a token extends it could not be checked, because the token cannot be read.', '')

  // 4. Changes to the probe's own token, only when asked for.
  if (values['try-token-changes']) {
    lines.push('## Can a token be extended?', '')
    const now = new Date().toISOString()
    /** @type {[string, string, Record<string, unknown>][]} label, method, body */
    const changes = [
      ['PUT /AccessTokens/{token} with a new created time', 'PUT', { created: now, ttl }],
      ['PATCH /AccessTokens/{token} with a new created time', 'PATCH', { created: now }],
    ]
    for (const [label, method, body] of changes) {
      const res = await request(`${service.api}${tokenPath}`, { method, headers: { Authorization: session.token }, body: JSON.stringify(body) })
      out.record({ check: 'token-change', label, ok: isSuccess(res), ...summarize(res), answer: describe(res.json) })
      lines.push(`- ${label}: ${statusText(res)}`)
    }
    for (const asked of [YEAR_SEC, -1]) {
      await sleep(pauseMs)
      const longer = await signIn(service, email, password, { ttl: asked })
      const granted = longer.session ? numberOf(longer.session.login.ttl) : undefined
      out.record({ check: 'login-asking-ttl', askedTtl: asked, grantedTtl: granted, ok: longer.session !== null, ...summarize(longer.res) })
      lines.push(`- Sign-in asking for ttl ${asked}: ${statusText(longer.res)}, granted ${granted === undefined ? 'nothing' : `${granted} s`}${granted !== undefined && ttl !== undefined && (granted > ttl || granted === -1) ? '. Leviton granted a longer lifetime.' : ''}`)
      if (longer.session) {
        // Do not leave a token that may never expire on the account.
        const signedOut = await signOut(service, longer.session.token)
        out.record({ check: 'logout', askedTtl: asked, ok: isSuccess(signedOut), ...summarize(signedOut) })
        lines.push(`  - Signed that token out: ${statusText(signedOut)}${isSuccess(signedOut) ? '' : '. It may still be active on the account.'}`)
      }
    }
    lines.push('')
  }

  out.report(lines)
  say(`\nRecords: ${out.file}\nReport:  ${out.reportFile}`)
  return 0
})

/**
 * HTTP 200, or the network error.
 * @param {import('./lib/http.mjs').HttpResult} res
 * @returns {string}
 */
function statusText(res) {
  return res.status ? `HTTP ${res.status}` : res.error ?? 'no answer'
}

/**
 * The email with the case of its first letter flipped, or the domain uppercased if it has no letters.
 * @param {string} email
 * @returns {string}
 */
function otherCase(email) {
  const at = email.lastIndexOf('@')
  const local = email.slice(0, at)
  const index = local.search(/[a-z]/i)
  if (index < 0) {
    return `${local}@${email.slice(at + 1).toUpperCase()}`
  }
  const ch = local.charAt(index)
  const flipped = ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()
  return `${local.slice(0, index)}${flipped}${local.slice(index + 1)}${email.slice(at)}`
}

/**
 * @param {Record<string, unknown>} record
 * @param {string[]} fields
 * @returns {Record<string, unknown>}
 */
function pick(record, fields) {
  return Object.fromEntries(fields.filter(field => field in record).map(field => [field, record[field]]))
}

/**
 * True when two records agree on the given fields.
 * @param {unknown} a
 * @param {unknown} b
 * @param {string[]} fields
 * @returns {boolean}
 */
function same(a, b, fields) {
  return isRecord(a) && isRecord(b) && fields.every(field => JSON.stringify(a[field]) === JSON.stringify(b[field]))
}
