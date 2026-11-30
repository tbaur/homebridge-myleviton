// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * The My Leviton endpoints the probes use, sign-in, and discovery of residences and devices.
 */

import { UsageError, sleep } from './cli.mjs'
import { isSuccess, request } from './http.mjs'
import { idOf, isRecord } from './json.mjs'
import { addSecret } from './redact.mjs'

/** The real service. */
const LEVITON_URL = 'https://my.leviton.com'

/** Hosts of local test servers, such as the fake Leviton in tests/support. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])

/**
 * @typedef {object} Service
 * @property {string} host  the host name, for DNS lookups
 * @property {string} base  https://my.leviton.com, or a local test server
 * @property {string} api  base + /api
 * @property {string} socket  the WebSocket URL
 * @property {string} origin  the Origin header the WebSocket expects
 * @property {boolean} local  true for a local test server
 */

/**
 * The service a probe talks to: --base-url, else LEVITON_BASE_URL, else my.leviton.com.
 * Only my.leviton.com and local test servers are accepted, so a typo can never send the
 * password anywhere else.
 * @param {string | undefined} flag
 * @returns {Service}
 */
export function serviceFor(flag) {
  const text = flag ?? (process.env.LEVITON_BASE_URL || LEVITON_URL)
  /** @type {URL} */
  let url
  try {
    url = new URL(text)
  } catch (error) {
    if (error instanceof TypeError) {
      throw new UsageError(`--base-url is not a URL: "${text}".`)
    }
    throw error
  }
  const real = url.protocol === 'https:' && url.hostname === 'my.leviton.com' && url.port === ''
  const local = LOCAL_HOSTS.has(url.hostname) && (url.protocol === 'http:' || url.protocol === 'https:')
  if (!real && !local) {
    throw new UsageError(`--base-url must be ${LEVITON_URL} or a local test server such as http://127.0.0.1:8080, not ${url.origin}.`)
  }
  return {
    host: url.hostname,
    base: url.origin,
    api: `${url.origin}/api`,
    socket: `${url.protocol === 'http:' ? 'ws' : 'wss'}://${url.host}/socket/websocket`,
    origin: LEVITON_URL,
    local,
  }
}

/**
 * @typedef {import('./http.mjs').HttpResult} HttpResult
 */

/**
 * @typedef {object} Session
 * @property {Record<string, unknown>} login  the whole sign-in response; the WebSocket wants it as the challenge answer
 * @property {string} token
 * @property {string} userId
 */

/**
 * @typedef {object} SignInResult
 * @property {HttpResult} res
 * @property {Session | null} session  null when Leviton did not accept the sign-in
 */

/**
 * Signs in. The token is registered with the redactor before anything can print it.
 * Each sign-in creates a new token on the account, which Leviton expires on its own.
 * @param {Service} service
 * @param {string} email
 * @param {string} password
 * @param {Record<string, unknown>} [extra]  more fields for the request body
 * @returns {Promise<SignInResult>}
 */
export async function signIn(service, email, password, extra = {}) {
  const res = await request(`${service.api}/Person/login?include=user`, {
    method: 'POST',
    body: JSON.stringify({ email, password, ...extra }),
  })
  const login = res.status === 200 && isRecord(res.json) ? res.json : null
  const token = login && typeof login.id === 'string' && login.id !== '' ? login.id : null
  addSecret(token)
  const userId = login ? idOf(login.userId) : undefined
  if (!login || !token || !userId) {
    return { res, session: null }
  }
  return { res, session: { login, token, userId } }
}

/**
 * True when Leviton refused a sign-in (any 4xx: a wrong email or password, a locked account,
 * too many attempts), as opposed to a network or server failure. Probes stop then, so that
 * repeated attempts cannot lock the account.
 * @param {HttpResult} res
 * @returns {boolean}
 */
export function isRefusedSignIn(res) {
  return res.status >= 400 && res.status < 500
}

/**
 * Signs a token out, so that Leviton deletes it.
 * @param {Service} service
 * @param {string} token
 * @returns {Promise<HttpResult>}
 */
export function signOut(service, token) {
  return request(`${service.api}/Person/logout`, { method: 'POST', headers: { Authorization: token }, body: '{}' })
}

/**
 * A GET with the token.
 * @param {Service} service
 * @param {string} token
 * @param {string} path  starts with /, under /api
 * @param {import('./http.mjs').RequestOptions} [options]
 * @returns {Promise<HttpResult>}
 */
export function apiGet(service, token, path, options = {}) {
  return request(`${service.api}${path}`, { ...options, headers: { ...options.headers, Authorization: token } })
}

/**
 * @typedef {object} Residence
 * @property {string} id
 * @property {HttpResult} list  the device list request
 * @property {Record<string, unknown>[]} devices
 */

/**
 * @typedef {object} DiscoveryStep
 * @property {string} step  permissions, account, residences or devices
 * @property {HttpResult} res  the last attempt
 * @property {boolean} ok
 * @property {number} [count]  items in the answer
 */

/**
 * @typedef {object} Discovery
 * @property {DiscoveryStep[]} steps  every request, in order
 * @property {DiscoveryStep[]} failed  the steps that failed even after a retry, so the device list may be incomplete
 * @property {string[]} accountIds  residential accounts
 * @property {Residence[]} residences
 * @property {Map<string, { residenceId: string, device: Record<string, unknown> }>} devices  by device id
 */

/**
 * Finds every residence the account can see and the devices in each, the way the plugin does
 * at startup: the person's permissions lead to residential accounts, each account to its
 * residences, and a permission can also name a shared residence directly. A request that fails
 * with a 5xx or a network error is tried once more after a second, so that one failed request
 * does not leave the device list incomplete. `failed` lists what still failed.
 * @param {Service} service
 * @param {Session} session
 * @returns {Promise<Discovery>}
 */
export async function discover(service, session) {
  /** @type {DiscoveryStep[]} */
  const steps = []
  /** @param {string} path */
  const get = async path => {
    const first = await apiGet(service, session.token, path)
    if (first.status !== 0 && first.status < 500) {
      return first
    }
    await sleep(1000)
    return apiGet(service, session.token, path)
  }
  /**
   * @param {string} step
   * @param {HttpResult} res
   * @param {number} [count]
   */
  const note = (step, res, count) => {
    steps.push({ step, res, ok: isSuccess(res), ...(count === undefined ? {} : { count }) })
  }

  const permissions = await get(`/Person/${encodeURIComponent(session.userId)}/residentialPermissions`)
  const grants = Array.isArray(permissions.json) ? permissions.json.filter(isRecord) : []
  note('permissions', permissions, grants.length)

  /** @type {Set<string>} */
  const residenceIds = new Set()
  /** @type {string[]} */
  const accountIds = []
  for (const grant of grants) {
    const shared = idOf(grant.residenceId)
    if (shared) {
      residenceIds.add(shared)
    }
    const accountId = idOf(grant.residentialAccountId)
    if (!accountId) {
      continue
    }
    accountIds.push(accountId)
    const account = await get(`/ResidentialAccounts/${encodeURIComponent(accountId)}`)
    note('account', account)
    const primary = isRecord(account.json) ? idOf(account.json.primaryResidenceId) : undefined
    if (primary) {
      residenceIds.add(primary)
    }
    const residences = await get(`/ResidentialAccounts/${encodeURIComponent(accountId)}/residences`)
    const items = Array.isArray(residences.json) ? residences.json.filter(isRecord) : []
    note('residences', residences, items.length)
    for (const item of items) {
      const id = idOf(item.id)
      if (id) {
        residenceIds.add(id)
      }
    }
  }

  /** @type {Residence[]} */
  const residences = []
  /** @type {Discovery['devices']} */
  const devices = new Map()
  for (const residenceId of residenceIds) {
    const list = await get(`/Residences/${encodeURIComponent(residenceId)}/iotSwitches`)
    const items = Array.isArray(list.json) ? list.json.filter(isRecord) : []
    note('devices', list, items.length)
    residences.push({ id: residenceId, list, devices: items })
    for (const device of items) {
      const id = idOf(device.id)
      if (id) {
        devices.set(id, { residenceId, device })
      }
    }
  }
  return { steps, failed: steps.filter(step => !step.ok), accountIds, residences, devices }
}
