/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Structured logging utilities
 */
import type { LogLevel, Logger } from '../types';
/**
 * Log levels in order of severity
 */
export declare const LOG_LEVELS: LogLevel[];
/**
 * Default log level
 */
export declare const DEFAULT_LOG_LEVEL: LogLevel;
/**
 * Structured logger configuration
 */
export interface StructuredLoggerConfig {
    /** Enable structured JSON output */
    structured: boolean;
    /** Minimum log level */
    level: LogLevel;
}
/**
 * Default structured logger configuration
 */
export declare const DEFAULT_STRUCTURED_LOGGER_CONFIG: StructuredLoggerConfig;
type LogFn = (message: string) => void;
type LogTarget = Logger | LogFn;
/**
 * Logger wrapper that supports level filtering and structured output
 */
export declare class LeveledLogger {
    private readonly sinks;
    private readonly minLevel;
    debug: LogFn;
    info: LogFn;
    warn: LogFn;
    error: LogFn;
    constructor(log: LogTarget, level?: LogLevel);
    private createLevelMethod;
}
/**
 * Leveled logger that writes plain lines, or JSON lines when `structured` is on
 */
export declare class StructuredLogger {
    private readonly log;
    private readonly config;
    constructor(log: Logger | ((message: string) => void), config?: Partial<StructuredLoggerConfig>);
    /**
     * Format a log entry
     */
    private format;
    /**
     * Log debug message
     */
    debug(message: string | object, context?: object): void;
    /**
     * Log info message
     */
    info(message: string | object, context?: object): void;
    /**
     * Log warning message
     */
    warn(message: string | object, context?: object): void;
    /**
     * Log error message
     */
    error(message: string | object, context?: object): void;
}
/**
 * Create a structured logger
 */
export declare function createStructuredLogger(log: Logger | ((message: string) => void), config?: Partial<StructuredLoggerConfig>): StructuredLogger;
export {};
//# sourceMappingURL=logger.d.ts.map