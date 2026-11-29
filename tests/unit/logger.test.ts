/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import {
  LeveledLogger,
  StructuredLogger,
  createStructuredLogger,
  LOG_LEVELS,
  DEFAULT_LOG_LEVEL,
} from '../../src/utils/logger'

describe('LOG_LEVELS', () => {
  it('should have correct order', () => {
    expect(LOG_LEVELS).toEqual(['debug', 'info', 'warn', 'error'])
  })
})

describe('DEFAULT_LOG_LEVEL', () => {
  it('should be info', () => {
    expect(DEFAULT_LOG_LEVEL).toBe('info')
  })
})

describe('LeveledLogger', () => {
  let mockLog: jest.Mock

  beforeEach(() => {
    mockLog = jest.fn()
  })

  describe('with function logger', () => {
    it('should log at info level by default', () => {
      const logger = new LeveledLogger(mockLog)
      
      logger.info('info message')
      expect(mockLog).toHaveBeenCalledWith('info message')
    })

    it('should not log debug when level is info', () => {
      const logger = new LeveledLogger(mockLog, 'info')
      
      logger.debug('debug message')
      expect(mockLog).not.toHaveBeenCalled()
    })

    it('should log debug when level is debug', () => {
      const logger = new LeveledLogger(mockLog, 'debug')
      
      logger.debug('debug message')
      expect(mockLog).toHaveBeenCalledWith('debug message')
    })

    it('should log warn and error at info level', () => {
      const logger = new LeveledLogger(mockLog, 'info')
      
      logger.warn('warn message')
      logger.error('error message')
      
      expect(mockLog).toHaveBeenCalledWith('warn message')
      expect(mockLog).toHaveBeenCalledWith('error message')
    })

    it('should only log error when level is error', () => {
      const logger = new LeveledLogger(mockLog, 'error')
      
      logger.debug('debug')
      logger.info('info')
      logger.warn('warn')
      logger.error('error')
      
      expect(mockLog).toHaveBeenCalledTimes(1)
      expect(mockLog).toHaveBeenCalledWith('error')
    })
  })

  describe('with object logger', () => {
    it('should use info method from logger object', () => {
      const objLogger = {
        info: mockLog,
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
      }
      
      const logger = new LeveledLogger(objLogger)
      logger.info('test')
      
      expect(mockLog).toHaveBeenCalledWith('test')
    })

    it('should send warn and error to their own methods', () => {
      const info = jest.fn()
      const warn = jest.fn()
      const error = jest.fn()
      const objLogger = {
        info,
        warn,
        error,
        debug: jest.fn(),
      }

      const logger = new LeveledLogger(objLogger)
      logger.warn('warn message')
      logger.error('error message')

      expect(warn).toHaveBeenCalledWith('warn message')
      expect(error).toHaveBeenCalledWith('error message')
      expect(info).not.toHaveBeenCalled()
    })
  })

  describe('with a callable logger that also has level methods', () => {
    it('should call warn instead of the info function', () => {
      const info = jest.fn()
      const warn = jest.fn()
      const error = jest.fn()
      const debug = jest.fn()
      const callable = Object.assign(jest.fn(), { info, warn, error, debug })

      const logger = new LeveledLogger(callable, 'debug')
      logger.debug('debug message')
      logger.info('info message')
      logger.warn('warn message')
      logger.error('error message')

      expect(info).toHaveBeenCalledWith('[debug] debug message')
      expect(info).toHaveBeenCalledWith('info message')
      expect(warn).toHaveBeenCalledWith('warn message')
      expect(error).toHaveBeenCalledWith('error message')
      expect(debug).not.toHaveBeenCalled()
      expect(callable).not.toHaveBeenCalled()
    })

    it('should write debug lines at info level when the level is debug', () => {
      const info = jest.fn()
      const debug = jest.fn()
      const homebridgeLog = Object.assign(jest.fn(), { info, warn: jest.fn(), error: jest.fn(), debug })

      new LeveledLogger(homebridgeLog, 'debug').debug('status read dropped')

      expect(info).toHaveBeenCalledWith('[debug] status read dropped')
      expect(debug).not.toHaveBeenCalled()
    })

    it('should not write debug lines when the level is info', () => {
      const info = jest.fn()
      const debug = jest.fn()
      const homebridgeLog = Object.assign(jest.fn(), { info, warn: jest.fn(), error: jest.fn(), debug })

      new LeveledLogger(homebridgeLog, 'info').debug('status read dropped')

      expect(info).not.toHaveBeenCalled()
      expect(debug).not.toHaveBeenCalled()
    })
  })
})

describe('StructuredLogger', () => {
  let mockLog: jest.Mock
  let logger: StructuredLogger

  beforeEach(() => {
    mockLog = jest.fn()
  })

  describe('basic logging', () => {
    beforeEach(() => {
      logger = new StructuredLogger(mockLog)
    })

    it('should log string messages', () => {
      logger.info('test message')
      
      expect(mockLog).toHaveBeenCalledWith('test message')
    })

    it('should log object messages', () => {
      logger.info({ event: 'test', data: 'value' })
      
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining('[test]'))
    })

    it('should ignore context in plain-text mode', () => {
      logger.info('message', { extra: 'data' })

      expect(mockLog).toHaveBeenCalledWith('message')
      expect(mockLog.mock.calls[0][0]).not.toContain('"extra"')
    })

    it('should merge context into structured JSON output', () => {
      const structured = new StructuredLogger(mockLog, { structured: true })
      structured.info('message', { extra: 'data' })

      const parsed = JSON.parse(mockLog.mock.calls[0][0])
      expect(parsed.message).toBe('message')
      expect(parsed.extra).toBe('data')
    })

    it('should log debug messages', () => {
      const debugLogger = new StructuredLogger(mockLog)
      debugLogger.debug('debug message')
      
      // Debug is filtered by default (info level)
      expect(mockLog).not.toHaveBeenCalled()
    })

    it('should log warn messages', () => {
      logger.warn('warning')
      
      expect(mockLog).toHaveBeenCalledWith('warning')
    })

    it('should log error messages', () => {
      logger.error('error occurred')
      
      expect(mockLog).toHaveBeenCalledWith('error occurred')
    })
  })

  describe('structured output', () => {
    beforeEach(() => {
      logger = new StructuredLogger(mockLog, { structured: true })
    })

    it('should output JSON when structured is true', () => {
      logger.info('test message')
      
      const output = mockLog.mock.calls[0][0]
      const parsed = JSON.parse(output)
      
      expect(parsed).toHaveProperty('timestamp')
      expect(parsed).toHaveProperty('level', 'info')
      expect(parsed).toHaveProperty('message', 'test message')
    })

    it('should sanitize sensitive data', () => {
      logger.info({ password: 'secret123' })
      
      const output = mockLog.mock.calls[0][0]
      expect(output).not.toContain('secret123')
    })
  })
})

describe('createStructuredLogger', () => {
  it('should create a StructuredLogger', () => {
    const mockLog = jest.fn()
    const logger = createStructuredLogger(mockLog)
    
    expect(logger).toBeInstanceOf(StructuredLogger)
  })

  it('should accept config', () => {
    const mockLog = jest.fn()
    const logger = createStructuredLogger(mockLog, { structured: true })
    
    logger.info('test')
    const output = mockLog.mock.calls[0][0]
    expect(() => JSON.parse(output)).not.toThrow()
  })
})
