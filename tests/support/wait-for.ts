/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Waits for a condition instead of sleeping for a fixed time.
 */

/**
 * Resolves as soon as `predicate` returns true, checking every few milliseconds.
 * Rejects with `label` in the message if it is still false after `timeoutMs`.
 */
export async function waitFor(
  predicate: () => boolean,
  label: string,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`)
    }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
