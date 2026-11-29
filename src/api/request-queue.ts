/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Shares one in-flight request among callers asking for the same resource.
 */

/**
 * In-flight request deduplication map
 */
export class RequestDeduplicator {
  private readonly inFlight: Map<string, Promise<unknown>> = new Map()
  private readonly maxSize: number

  constructor(maxSize = 100) {
    this.maxSize = maxSize
  }

  /**
   * Execute a request with deduplication
   */
  async execute<T>(key: string, fn: () => Promise<T>): Promise<T> {
    // Check for existing in-flight request
    const existing = this.inFlight.get(key)
    if (existing) {
      return existing as Promise<T>
    }

    // Prevent unbounded growth
    if (this.inFlight.size >= this.maxSize) {
      const firstKey = this.inFlight.keys().next().value
      if (firstKey) {
        this.inFlight.delete(firstKey)
      }
    }

    // Create and track new request
    const promise: Promise<T> = fn().finally(() => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key)
      }
    })

    this.inFlight.set(key, promise)
    return promise
  }

  /**
   * Stop sharing the in-flight request for `key`. The request still settles for
   * callers already waiting on it; the next caller starts a fresh one.
   */
  forget(key: string): void {
    this.inFlight.delete(key)
  }

  /**
   * Get number of in-flight requests
   */
  get size(): number {
    return this.inFlight.size
  }

  /**
   * Clear all tracked requests
   */
  clear(): void {
    this.inFlight.clear()
  }
}

