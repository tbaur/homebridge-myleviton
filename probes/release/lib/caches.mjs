// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Compares two Homebridge accessory caches. After an upgrade, every accessory must keep its UUID,
 * name, category and services, or HomeKit loses the user's rooms, scenes and automations for it.
 */

import fs from 'node:fs'
import { display, isRecord, stringOf } from '../../lib/json.mjs'

/**
 * @typedef {object} Comparison
 * @property {string[]} problems  accessories that went missing, appeared, or changed shape
 * @property {string[]} notes  changes that do not affect HomeKit, such as the plugin's context fields
 * @property {number} before  accessories before
 * @property {number} after  accessories after
 */

/**
 * Reads a cachedAccessories file.
 * @param {string} file
 * @returns {Map<string, Record<string, unknown>>} by UUID
 */
export function readCache(file) {
  const parsed = /** @type {unknown} */ (JSON.parse(fs.readFileSync(file, 'utf8')))
  if (!Array.isArray(parsed)) {
    throw new Error(`${file} is not an accessory cache.`)
  }
  /** @type {Map<string, Record<string, unknown>>} */
  const byUuid = new Map()
  for (const accessory of parsed.filter(isRecord)) {
    const uuid = stringOf(accessory.UUID)
    if (uuid) {
      byUuid.set(uuid, accessory)
    }
  }
  return byUuid
}

/**
 * @param {Map<string, Record<string, unknown>>} before
 * @param {Map<string, Record<string, unknown>>} after
 * @returns {Comparison}
 */
export function compareCaches(before, after) {
  /** @type {string[]} */
  const problems = []
  /** @type {Set<string>} */
  const contextChanges = new Set()
  for (const [uuid, old] of before) {
    const current = after.get(uuid)
    const a = shapeOf(old)
    if (!current) {
      problems.push(`missing after the upgrade: ${a.name} (${uuid})`)
      continue
    }
    const b = shapeOf(current)
    if (a.name !== b.name) {
      problems.push(`name changed: ${a.name} became ${b.name}`)
    }
    if (a.category !== b.category) {
      problems.push(`category changed: ${a.name}`)
    }
    if (a.services !== b.services) {
      problems.push(`services changed: ${a.name}`)
    }
    if (a.contextKeys !== b.contextKeys) {
      contextChanges.add(`context fields ${a.contextKeys || 'none'} became ${b.contextKeys || 'none'}`)
    }
  }
  for (const [uuid, current] of after) {
    if (!before.has(uuid)) {
      problems.push(`new after the upgrade: ${shapeOf(current).name} (${uuid})`)
    }
  }
  return { problems, notes: [...contextChanges], before: before.size, after: after.size }
}

/**
 * What HomeKit sees of an accessory, as comparable strings.
 * @param {Record<string, unknown>} accessory
 * @returns {{ name: string, category: string, services: string, contextKeys: string }}
 */
function shapeOf(accessory) {
  const services = Array.isArray(accessory.services) ? accessory.services.filter(isRecord) : []
  return {
    name: stringOf(accessory.displayName) ?? '(no name)',
    category: display(accessory.category),
    services: services.map(service => {
      const characteristics = Array.isArray(service.characteristics) ? service.characteristics.filter(isRecord) : []
      return `${display(service.UUID)}|${display(service.subtype)}|${characteristics.map(c => display(c.UUID)).sort().join(',')}`
    }).sort().join(';'),
    contextKeys: isRecord(accessory.context) ? Object.keys(accessory.context).sort().join(',') : '',
  }
}
