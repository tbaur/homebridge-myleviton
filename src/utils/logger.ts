/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Structured logging utilities
 */

import type { LogLevel, LogEntry, Logger } from '../types'
import { sanitizeObject } from './sanitizers'

/**
 * Log levels in order of severity
 */
export const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']

/**
 * Default log level
 */
export const DEFAULT_LOG_LEVEL: LogLevel = 'info'

/**
 * Structured logger configuration
 */
export interface StructuredLoggerConfig {
  /** Enable structured JSON output */
  structured: boolean
  /** Minimum log level */
  level: LogLevel
}

/**
 * Default structured logger configuration
 */
export const DEFAULT_STRUCTURED_LOGGER_CONFIG: StructuredLoggerConfig = {
  structured: false,
  level: DEFAULT_LOG_LEVEL,
}

type LogFn = (message: string) => void
type LogTarget = Logger | LogFn

/**
 * Homebridge passes a callable logger that also has info/warn/error/debug.
 * A bare function has no level methods, so every level shares that function.
 */
function hasLevelMethods(log: LogTarget): log is Logger {
  const candidate = log as Partial<Logger>
  return typeof candidate.info === 'function'
    && typeof candidate.warn === 'function'
    && typeof candidate.error === 'function'
    && typeof candidate.debug === 'function'
}

function levelSinks(log: LogTarget, level: LogLevel): Record<LogLevel, LogFn> {
  if (hasLevelMethods(log)) {
    return {
      // Homebridge hides log.debug unless it runs with -D, so a plugin set to
      // debug writes its debug lines at info level instead.
      debug: level === 'debug'
        ? message => log.info(`[debug] ${message}`)
        : message => log.debug(message),
      info: message => log.info(message),
      warn: message => log.warn(message),
      error: message => log.error(message),
    }
  }

  const write = log as LogFn
  return {
    debug: write,
    info: write,
    warn: write,
    error: write,
  }
}

/**
 * Logger wrapper that supports level filtering and structured output
 */
export class LeveledLogger {
  private readonly sinks: Record<LogLevel, LogFn>
  private readonly minLevel: number

  debug: LogFn
  info: LogFn
  warn: LogFn
  error: LogFn

  constructor(log: LogTarget, level: LogLevel = DEFAULT_LOG_LEVEL) {
    this.sinks = levelSinks(log, level)
    this.minLevel = LOG_LEVELS.indexOf(level)

    this.debug = this.createLevelMethod('debug')
    this.info = this.createLevelMethod('info')
    this.warn = this.createLevelMethod('warn')
    this.error = this.createLevelMethod('error')
  }

  private createLevelMethod(level: LogLevel): LogFn {
    const levelIndex = LOG_LEVELS.indexOf(level)
    return (message: string) => {
      if (levelIndex >= this.minLevel) {
        this.sinks[level](message)
      }
    }
  }
}

/**
 * Leveled logger that writes plain lines, or JSON lines when `structured` is on
 */
export class StructuredLogger {
  private readonly log: LeveledLogger
  private readonly config: StructuredLoggerConfig

  constructor(
    log: Logger | ((message: string) => void),
    config: Partial<StructuredLoggerConfig> = {},
  ) {
    const mergedConfig = { ...DEFAULT_STRUCTURED_LOGGER_CONFIG, ...config }
    this.log = log instanceof LeveledLogger ? log : new LeveledLogger(log, mergedConfig.level)
    this.config = mergedConfig
  }

  /**
   * Format a log entry
   */
  private format(level: LogLevel, message: string | object, context?: object): string {
    if (this.config.structured) {
      const entry: LogEntry = {
        timestamp: new Date().toISOString(),
        level,
        message: typeof message === 'string' ? message : '',
        ...(typeof message === 'object' ? sanitizeObject(message as Record<string, unknown>) : {}),
        ...(context ? sanitizeObject(context as Record<string, unknown>) : {}),
      }

      return JSON.stringify(entry)
    }

    // Plain-text Homebridge logs: message only. Context is for structured mode.
    if (typeof message === 'string') {
      return message
    }

    if (typeof message === 'object') {
      const { event, ...rest } = message as { event?: string; [key: string]: unknown }
      const contextStr = Object.keys(rest).length > 0 
        ? ` ${JSON.stringify(sanitizeObject(rest))}` 
        : ''
      return `[${event || 'log'}]${contextStr}`
    }

    return message
  }

  /**
   * Log debug message
   */
  debug(message: string | object, context?: object): void {
    this.log.debug(this.format('debug', message, context))
  }

  /**
   * Log info message
   */
  info(message: string | object, context?: object): void {
    this.log.info(this.format('info', message, context))
  }

  /**
   * Log warning message
   */
  warn(message: string | object, context?: object): void {
    this.log.warn(this.format('warn', message, context))
  }

  /**
   * Log error message
   */
  error(message: string | object, context?: object): void {
    this.log.error(this.format('error', message, context))
  }
}

/**
 * Create a structured logger
 */
export function createStructuredLogger(
  log: Logger | ((message: string) => void),
  config?: Partial<StructuredLoggerConfig>,
): StructuredLogger {
  return new StructuredLogger(log, config)
}

