/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import { RequestDeduplicator } from '../../src/api/request-queue'

/** A request the test finishes itself, so no test waits on a real timer. */
function pending<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('RequestDeduplicator', () => {
  it('shares one in-flight request among callers with the same key', async () => {
    const deduplicator = new RequestDeduplicator()
    const request = pending<string>()
    const fn = jest.fn(() => request.promise)

    const first = deduplicator.execute('key', fn)
    const second = deduplicator.execute('key', fn)
    request.resolve('result')

    await expect(Promise.all([first, second])).resolves.toEqual(['result', 'result'])
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('starts a new request after the previous one finished', async () => {
    const deduplicator = new RequestDeduplicator()
    const fn = jest.fn(() => Promise.resolve('result'))

    await deduplicator.execute('key', fn)
    await deduplicator.execute('key', fn)

    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('starts a new request after the previous one failed', async () => {
    const deduplicator = new RequestDeduplicator()
    const fn = jest.fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce('result')

    await expect(deduplicator.execute('key', fn)).rejects.toThrow('socket hang up')
    await expect(deduplicator.execute('key', fn)).resolves.toBe('result')
    expect(deduplicator.size).toBe(0)
  })

  it('counts requests while they are in flight', async () => {
    const deduplicator = new RequestDeduplicator()
    const request = pending<void>()
    expect(deduplicator.size).toBe(0)

    const result = deduplicator.execute('key', () => request.promise)
    expect(deduplicator.size).toBe(1)

    request.resolve()
    await result
    expect(deduplicator.size).toBe(0)
  })

  it('forgets every request on clear', () => {
    const deduplicator = new RequestDeduplicator()
    void deduplicator.execute('key', () => pending<void>().promise)

    deduplicator.clear()

    expect(deduplicator.size).toBe(0)
  })

  it('stops sharing a request after forget, while earlier callers still get its result', async () => {
    const deduplicator = new RequestDeduplicator()
    const older = pending<string>()
    const newer = pending<string>()
    const fn = jest.fn()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)

    const first = deduplicator.execute('key', fn)
    deduplicator.forget('key')
    const second = deduplicator.execute('key', fn)
    expect(fn).toHaveBeenCalledTimes(2)

    older.resolve('old')
    await expect(first).resolves.toBe('old')
    // The older request finishing must not drop the newer one.
    expect(deduplicator.size).toBe(1)
    const third = deduplicator.execute('key', fn)
    expect(fn).toHaveBeenCalledTimes(2)

    newer.resolve('new')
    await expect(Promise.all([second, third])).resolves.toEqual(['new', 'new'])
    expect(deduplicator.size).toBe(0)
  })

  it('drops the oldest key when it holds the most requests it may', async () => {
    const deduplicator = new RequestDeduplicator(2)
    const requests = [pending<string>(), pending<string>(), pending<string>(), pending<string>()]
    const fns = requests.map(request => jest.fn(() => request.promise))

    const results = [
      deduplicator.execute('key1', fns[0]!),
      deduplicator.execute('key2', fns[1]!),
      deduplicator.execute('key3', fns[2]!),
    ]
    expect(deduplicator.size).toBe(2)

    // key1 was dropped, so it starts a new request; key3 is still shared.
    results.push(deduplicator.execute('key1', fns[3]!))
    void deduplicator.execute('key3', fns[0]!)
    expect(fns[3]).toHaveBeenCalledTimes(1)
    expect(fns[0]).toHaveBeenCalledTimes(1)

    requests.forEach((request, index) => request.resolve(`result-${index}`))
    await expect(Promise.all(results)).resolves.toEqual(['result-0', 'result-1', 'result-2', 'result-3'])
  })
})
