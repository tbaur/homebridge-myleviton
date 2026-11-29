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
export declare class RequestDeduplicator {
    private readonly inFlight;
    private readonly maxSize;
    constructor(maxSize?: number);
    /**
     * Execute a request with deduplication
     */
    execute<T>(key: string, fn: () => Promise<T>): Promise<T>;
    /**
     * Stop sharing the in-flight request for `key`. The request still settles for
     * callers already waiting on it; the next caller starts a fresh one.
     */
    forget(key: string): void;
    /**
     * Get number of in-flight requests
     */
    get size(): number;
    /**
     * Clear all tracked requests
     */
    clear(): void;
}
//# sourceMappingURL=request-queue.d.ts.map