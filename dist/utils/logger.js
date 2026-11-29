"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Structured logging utilities
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.StructuredLogger = exports.LeveledLogger = exports.DEFAULT_STRUCTURED_LOGGER_CONFIG = exports.DEFAULT_LOG_LEVEL = exports.LOG_LEVELS = void 0;
exports.createStructuredLogger = createStructuredLogger;
const sanitizers_1 = require("./sanitizers");
/**
 * Log levels in order of severity
 */
exports.LOG_LEVELS = ['debug', 'info', 'warn', 'error'];
/**
 * Default log level
 */
exports.DEFAULT_LOG_LEVEL = 'info';
/**
 * Default structured logger configuration
 */
exports.DEFAULT_STRUCTURED_LOGGER_CONFIG = {
    structured: false,
    level: exports.DEFAULT_LOG_LEVEL,
};
/**
 * Homebridge passes a callable logger that also has info/warn/error/debug.
 * A bare function has no level methods, so every level shares that function.
 */
function hasLevelMethods(log) {
    const candidate = log;
    return typeof candidate.info === 'function'
        && typeof candidate.warn === 'function'
        && typeof candidate.error === 'function'
        && typeof candidate.debug === 'function';
}
function levelSinks(log, level) {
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
        };
    }
    const write = log;
    return {
        debug: write,
        info: write,
        warn: write,
        error: write,
    };
}
/**
 * Logger wrapper that supports level filtering and structured output
 */
class LeveledLogger {
    sinks;
    minLevel;
    debug;
    info;
    warn;
    error;
    constructor(log, level = exports.DEFAULT_LOG_LEVEL) {
        this.sinks = levelSinks(log, level);
        this.minLevel = exports.LOG_LEVELS.indexOf(level);
        this.debug = this.createLevelMethod('debug');
        this.info = this.createLevelMethod('info');
        this.warn = this.createLevelMethod('warn');
        this.error = this.createLevelMethod('error');
    }
    createLevelMethod(level) {
        const levelIndex = exports.LOG_LEVELS.indexOf(level);
        return (message) => {
            if (levelIndex >= this.minLevel) {
                this.sinks[level](message);
            }
        };
    }
}
exports.LeveledLogger = LeveledLogger;
/**
 * Leveled logger that writes plain lines, or JSON lines when `structured` is on
 */
class StructuredLogger {
    log;
    config;
    constructor(log, config = {}) {
        const mergedConfig = { ...exports.DEFAULT_STRUCTURED_LOGGER_CONFIG, ...config };
        this.log = log instanceof LeveledLogger ? log : new LeveledLogger(log, mergedConfig.level);
        this.config = mergedConfig;
    }
    /**
     * Format a log entry
     */
    format(level, message, context) {
        if (this.config.structured) {
            const entry = {
                timestamp: new Date().toISOString(),
                level,
                message: typeof message === 'string' ? message : '',
                ...(typeof message === 'object' ? (0, sanitizers_1.sanitizeObject)(message) : {}),
                ...(context ? (0, sanitizers_1.sanitizeObject)(context) : {}),
            };
            return JSON.stringify(entry);
        }
        // Plain-text Homebridge logs: message only. Context is for structured mode.
        if (typeof message === 'string') {
            return message;
        }
        if (typeof message === 'object') {
            const { event, ...rest } = message;
            const contextStr = Object.keys(rest).length > 0
                ? ` ${JSON.stringify((0, sanitizers_1.sanitizeObject)(rest))}`
                : '';
            return `[${event || 'log'}]${contextStr}`;
        }
        return message;
    }
    /**
     * Log debug message
     */
    debug(message, context) {
        this.log.debug(this.format('debug', message, context));
    }
    /**
     * Log info message
     */
    info(message, context) {
        this.log.info(this.format('info', message, context));
    }
    /**
     * Log warning message
     */
    warn(message, context) {
        this.log.warn(this.format('warn', message, context));
    }
    /**
     * Log error message
     */
    error(message, context) {
        this.log.error(this.format('error', message, context));
    }
}
exports.StructuredLogger = StructuredLogger;
/**
 * Create a structured logger
 */
function createStructuredLogger(log, config) {
    return new StructuredLogger(log, config);
}
//# sourceMappingURL=logger.js.map