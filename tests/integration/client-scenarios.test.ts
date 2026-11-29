/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview The real API client against the fake Leviton server.
 *
 * These pin today's behavior under the failures measured against My Leviton,
 * so later fixes start from tests that run the real network code.
 */

import { LevitonApiClient } from '../../src/api/client'
import { ApiResponseError, AuthenticationError, TimeoutError } from '../../src/errors'
import { FAKE_EMAIL, FAKE_PASSWORD, FAKE_RESIDENCE_ID, FakeLeviton, startFakeLeviton } from '../support/fake-leviton'

describe('API client against the fake Leviton server', () => {
  let fake: FakeLeviton

  beforeEach(async () => {
    fake = await startFakeLeviton()
  })

  afterEach(async () => {
    await fake.close()
  })

  function client(overrides: ConstructorParameters<typeof LevitonApiClient>[0] = {}): LevitonApiClient {
    return new LevitonApiClient({ baseUrl: fake.apiUrl, timeout: 1000, ...overrides })
  }

  async function signIn(api: LevitonApiClient): Promise<string> {
    const session = await api.login(FAKE_EMAIL, FAKE_PASSWORD)
    return session.id
  }

  it('signs in and reads every device with its state from the residence list', async () => {
    const api = client()
    const token = await signIn(api)

    const devices = await api.getDevices(String(FAKE_RESIDENCE_ID), token)

    expect(devices).toHaveLength(2)
    expect(devices[0]).toMatchObject({ id: 1001, power: 'ON', brightness: 40, connected: true })
  })

  it('retries through a short load balancer 502 burst', async () => {
    const api = client()
    const token = await signIn(api)
    fake.failNext('deviceStatus', { status: 502 }, 2)

    const status = await api.getDeviceStatus('1001', token)

    expect(status.power).toBe('ON')
    expect(fake.count('deviceStatus')).toBe(3)
  })

  it('gives up after three 502s and counts one circuit breaker failure', async () => {
    const api = client()
    const token = await signIn(api)
    fake.failNext('deviceStatus', { status: 502 }, 3)

    await expect(api.getDeviceStatus('1001', token)).rejects.toBeInstanceOf(ApiResponseError)

    expect(fake.count('deviceStatus')).toBe(3)
    expect(api.getStatus().circuitBreaker.failures).toBe(1)
  })

  it('times out a response that never arrives', async () => {
    const api = client({ timeout: 200, maxRetryAttempts: 1 })
    const token = await signIn(api)
    fake.failNext('deviceStatus', { status: 504, delayMs: 2000 })

    await expect(api.getDeviceStatus('1001', token)).rejects.toBeInstanceOf(TimeoutError)
  })

  it('reports a rejected token as an authentication error without retrying', async () => {
    const api = client()
    const token = await signIn(api)
    fake.revokeTokens()

    await expect(api.getDeviceStatus('1001', token)).rejects.toBeInstanceOf(AuthenticationError)
    expect(fake.count('deviceStatus')).toBe(1)
  })

  it('reports a device id that does not exist as a 404, not an authentication error', async () => {
    const api = client()
    const token = await signIn(api)

    const failure = await api.getDeviceStatus('9999', token).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(ApiResponseError)
    expect(failure).not.toBeInstanceOf(AuthenticationError)
    expect((failure as ApiResponseError).httpStatus).toBe(404)
  })

  it('sends power and brightness to the device in one request', async () => {
    const api = client()
    const token = await signIn(api)

    await api.setDeviceState('1001', token, { power: 'ON', brightness: 60 })

    const writes = fake.requests.filter(request => request.route === 'setDevice')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.body).toEqual({ power: 'ON', brightness: 60 })
    expect(fake.devices.get(1001)).toMatchObject({ power: 'ON', brightness: 60 })
  })
})
