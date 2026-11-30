// @ts-check
/**
 * Copyright (c) 2026 tbaur
 * Licensed under the Apache License, Version 2.0
 *
 * Reads the My Leviton email and password: from LEVITON_EMAIL and LEVITON_PASSWORD when they are
 * set, otherwise from a prompt that does not show the password. Both stay in memory only and are
 * registered with the redactor before anything else happens.
 */

import readline from 'node:readline'
import { UsageError } from './cli.mjs'
import { addSecret } from './redact.mjs'

/**
 * @typedef {object} Credentials
 * @property {string} email
 * @property {string} password
 */

/**
 * @returns {Promise<Credentials>}
 */
export async function readCredentials() {
  const email = (process.env.LEVITON_EMAIL || await askVisible('My Leviton email: ')).trim()
  addSecret(email)
  const password = process.env.LEVITON_PASSWORD || await askHidden('My Leviton password (not shown): ')
  addSecret(password)
  if (!email || !password) {
    throw new UsageError('The My Leviton email and password are both needed.')
  }
  return { email, password }
}

/** @returns {void} */
function requireTerminal() {
  if (!process.stdin.isTTY) {
    throw new UsageError('There is no terminal to ask for the email and password. Run the probe in a terminal, or set LEVITON_EMAIL and LEVITON_PASSWORD.')
  }
}

/**
 * @param {string} question
 * @returns {Promise<string>}
 */
function askVisible(question) {
  requireTerminal()
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  rl.on('SIGINT', () => {
    rl.close()
    process.stdout.write('\n')
    process.exit(130)
  })
  return new Promise(resolve => {
    rl.question(question, answer => {
      rl.close()
      resolve(answer)
    })
  })
}

/**
 * Reads one line without echoing it. Ctrl-C quits with code 130.
 * @param {string} question
 * @returns {Promise<string>}
 */
function askHidden(question) {
  requireTerminal()
  const stdin = process.stdin
  process.stdout.write(question)
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')
  return new Promise(resolve => {
    let value = ''
    /** @param {string} text */
    const onData = text => {
      for (const ch of text) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.removeListener('data', onData)
          process.stdout.write('\n')
          resolve(value)
          return
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false)
          process.stdout.write('\n')
          process.exit(130)
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1)
        } else {
          value += ch
        }
      }
    }
    stdin.on('data', onData)
  })
}
