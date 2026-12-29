/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import {
  sanitizeError,
  sanitizeString,
  sanitizeHapName,
  isValidHapName,
  sanitizeObject,
  maskToken,
  describeErrorBody,
  describeUrl,
  sanitizeStackTrace,
} from '../../src/utils/sanitizers'

describe('sanitizeError', () => {
  it('should sanitize Error messages', () => {
    const error = new Error('Login failed with password=secret123')
    const result = sanitizeError(error)
    expect(result).not.toContain('secret123')
    expect(result).toContain('password=***')
  })

  it('should sanitize string errors', () => {
    const result = sanitizeError('token=abcdef123456')
    expect(result).not.toContain('abcdef123456')
    expect(result).toContain('token=***')
  })

  it('should handle non-Error values', () => {
    expect(sanitizeError(null)).toBe('null')
    expect(sanitizeError(undefined)).toBe('undefined')
    expect(sanitizeError(123)).toBe('123')
  })
})

describe('sanitizeString', () => {
  it('should redact password patterns', () => {
    expect(sanitizeString('password=secret')).toBe('password=***')
    expect(sanitizeString('password: secret')).toBe('password=***')
    expect(sanitizeString('"password": "secret"')).toBe('"password":"***"')
  })

  it('should redact token patterns', () => {
    expect(sanitizeString('token=abc123')).toBe('token=***')
    expect(sanitizeString('"token": "abc123"')).toBe('"token":"***"')
  })

  it('should redact email patterns', () => {
    expect(sanitizeString('email=user@example.com')).toBe('email=***')
    expect(sanitizeString('"email": "user@example.com"')).toBe('"email":"***"')
    expect(sanitizeString('{"email":"user@example.com"}')).toBe('{"email":"***"}')
  })

  it('should redact authorization headers', () => {
    // The authorization pattern captures up to the first space
    const result = sanitizeString('authorization=Bearer-abc123')
    expect(result).toContain('Authorization=***')
    expect(result).not.toContain('Bearer-abc123')
  })

  it('should redact long IDs in JSON', () => {
    expect(sanitizeString('"id": "abcdefghijklmnopqrstuvwxyz"')).toBe('"id":"***"')
  })

  it('should not redact short IDs', () => {
    const result = sanitizeString('"id": "short"')
    expect(result).toContain('short')
  })
})

describe('sanitizeHapName', () => {
  it('should remove characters rejected by HAP-NodeJS names', () => {
    expect(sanitizeHapName('Primary Bedroom Sconce #1')).toBe('Primary Bedroom Sconce 1')
  })

  it('should preserve spaces and apostrophes', () => {
    expect(sanitizeHapName("Tom's Office Light")).toBe("Tom's Office Light")
  })

  it('should preserve U+2019 right single quotation marks', () => {
    expect(sanitizeHapName('Tom\u2019s Office Light')).toBe('Tom\u2019s Office Light')
  })

  it('should preserve commas, periods, and hyphens allowed by HAP-NodeJS', () => {
    expect(sanitizeHapName('Den, Light 1')).toBe('Den, Light 1')
    expect(sanitizeHapName('Hallway - Sconce')).toBe('Hallway - Sconce')
    expect(sanitizeHapName('Lab v1.2 Light')).toBe('Lab v1.2 Light')
  })

  it('should ensure names start and end with alphanumeric characters', () => {
    expect(sanitizeHapName('# Front Porch!')).toBe('Front Porch')
  })

  it('should pass through names that already satisfy HAP validation unchanged', () => {
    expect(sanitizeHapName('Living Room Lamp')).toBe('Living Room Lamp')
  })

  it('should truncate names longer than 64 characters and keep them HAP-valid', () => {
    const longName = 'A'.repeat(80)
    const result = sanitizeHapName(longName)

    expect(result.length).toBeLessThanOrEqual(64)
    expect(isValidHapName(result)).toBe(true)
  })

  it('should use fallback when no valid characters remain', () => {
    expect(sanitizeHapName('###', 'Unknown Device')).toBe('Unknown Device')
  })

  it('should use fallback for empty or non-string input', () => {
    expect(sanitizeHapName('', 'Unknown Device')).toBe('Unknown Device')
    expect(sanitizeHapName(undefined as unknown as string, 'Unknown Device')).toBe('Unknown Device')
  })
})

describe('isValidHapName', () => {
  it('should accept HAP-compliant names', () => {
    expect(isValidHapName('Primary Bedroom Sconce 1')).toBe(true)
    expect(isValidHapName("Tom's Office Light")).toBe(true)
    expect(isValidHapName('Hallway - Sconce')).toBe(true)
  })

  it('should reject names with invalid characters', () => {
    expect(isValidHapName('Primary Bedroom Sconce #1')).toBe(false)
    expect(isValidHapName('!Front Porch')).toBe(false)
    expect(isValidHapName('Front Porch!')).toBe(false)
  })

  it('should reject empty input', () => {
    expect(isValidHapName('')).toBe(false)
  })
})

describe('sanitizeObject', () => {
  it('should redact sensitive fields', () => {
    const obj = {
      username: 'user',
      password: 'secret',
      token: 'abc123',
      data: 'safe',
    }
    const result = sanitizeObject(obj)
    
    expect(result.username).toBe('user')
    expect(result.password).toBe('***')
    expect(result.token).toBe('***')
    expect(result.data).toBe('safe')
  })

  it('should recursively sanitize nested objects', () => {
    const obj = {
      user: {
        email: 'test@test.com',
        password: 'secret',
      },
    }
    const result = sanitizeObject(obj)
    
    expect((result.user as Record<string, unknown>).password).toBe('***')
  })

  it('should sanitize string values', () => {
    const obj = {
      message: 'Login with password=secret failed',
    }
    const result = sanitizeObject(obj)
    
    expect(result.message).not.toContain('secret')
  })

  it('should preserve arrays as arrays', () => {
    const obj = { reasons: ['circuitBreakerOpen', 'webSocketDown'] }
    const result = sanitizeObject(obj)

    expect(Array.isArray(result.reasons)).toBe(true)
    expect(result.reasons).toEqual(['circuitBreakerOpen', 'webSocketDown'])
  })

  it('should sanitize array elements and nested objects within arrays', () => {
    const obj = {
      items: [
        { name: 'ok', password: 'hunter2' },
        'password=secret',
      ],
    }
    const result = sanitizeObject(obj)
    const items = result.items as Array<Record<string, unknown> | string>

    expect(Array.isArray(items)).toBe(true)
    expect((items[0] as Record<string, unknown>).password).toBe('***')
    expect((items[0] as Record<string, unknown>).name).toBe('ok')
    expect(items[1]).not.toContain('secret')
  })
})

describe('maskToken', () => {
  it('should not disclose any part of the token', () => {
    // No hex characters: the fingerprint is randomly salted hex, so a token
    // with a run like "cdef" would sometimes match it by chance.
    const token = 'ghijklmnopqrstuv'
    const result = maskToken(token)

    expect(result).not.toContain(token)
    // No run of four or more characters from the token may survive, which is
    // what the previous first-and-last-four masking leaked.
    for (let i = 0; i + 4 <= token.length; i++) {
      expect(result).not.toContain(token.substring(i, i + 4))
    }
  })

  it('should report the token length for diagnostics', () => {
    expect(maskToken('abcdefghijklmnop')).toContain('len=16')
  })

  it('should be stable for the same token and distinct for different ones', () => {
    expect(maskToken('token-one')).toBe(maskToken('token-one'))
    expect(maskToken('token-one')).not.toBe(maskToken('token-two'))
  })

  it('should handle empty tokens', () => {
    expect(maskToken('')).toBe('***')
  })
})

describe('describeUrl', () => {
  const BASE = 'https://my.leviton.com/api'

  it.each([
    ['/Person/770001/residentialPermissions', '/Person/***/residentialPermissions'],
    ['/ResidentialAccounts/880001/residences', '/ResidentialAccounts/***/residences'],
    ['/Residences/00000000-0000-0000-0000-000000000001/iotSwitches', '/Residences/***/iotSwitches'],
    ['/IotSwitches/990001', '/IotSwitches/***'],
    ['/Person/login?include=user', '/Person/login?include=user'],
  ])('shows %s as %s', (address, shown) => {
    expect(describeUrl(`${BASE}${address}`, BASE)).toBe(shown)
  })

  it('replaces the ids in an address on another host too', () => {
    expect(describeUrl('http://127.0.0.1:8080/api/Residences/990001/iotSwitches', BASE))
      .toBe('http://127.0.0.1:8080/api/Residences/***/iotSwitches')
  })
})

describe('describeErrorBody', () => {
  it('shows Leviton\'s error code and the size', () => {
    expect(describeErrorBody('{"error":{"code":"LOGIN_FAILED","message":"user@example.com"}}')).toBe('LOGIN_FAILED (62 bytes)')
  })

  it.each([
    ['text', 'token=test-token'],
    ['null', 'null'],
    ['an error that is not an object', '{"error":"770001"}'],
    ['a code that is not an error code', '{"error":{"code":"user 770001"}}'],
    ['a code that is a number', '{"error":{"code":770001}}'],
  ])('shows only the size of %s', (_name, body) => {
    expect(describeErrorBody(body)).toBe(`(${body.length} bytes)`)
  })
})

describe('sanitizeStackTrace', () => {
  it('should remove absolute paths', () => {
    const stack = `Error: test
    at function (/Users/user/project/src/file.js:10:5)
    at another (/home/user/app/index.js:20:3)`

    const result = sanitizeStackTrace(stack)

    expect(result).not.toContain('/Users/user')
    expect(result).not.toContain('/home/user')
    expect(result).toContain('(file.js:10:5)')
    expect(result).toContain('(index.js:20:3)')
  })

  it('should leave relative paths unchanged', () => {
    const stack = `Error: test
    at function (src/file.js:10:5)
    at Object.<anonymous> (tests/unit/sanitizers.test.ts:1:1)`

    expect(sanitizeStackTrace(stack)).toBe(stack)
  })

  it('should handle undefined', () => {
    expect(sanitizeStackTrace(undefined)).toBeUndefined()
  })
})

