"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Response caching with TTL and LRU eviction
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ResponseCache = exports.DEFAULT_CACHE_CONFIG = void 0;
/**
 * Default cache configuration
 */
exports.DEFAULT_CACHE_CONFIG = {
    ttlMs: 2000, // 2 seconds
    maxSize: 1000,
    updateOnAccess: false,
};
/**
 * Response cache with TTL and optional LRU eviction
 */
class ResponseCache {
    cache = new Map();
    ttlMs;
    maxSize;
    updateOnAccess;
    // Metrics
    hits = 0;
    misses = 0;
    constructor(config = {}) {
        const merged = { ...exports.DEFAULT_CACHE_CONFIG, ...config };
        this.ttlMs = merged.ttlMs;
        this.maxSize = merged.maxSize;
        this.updateOnAccess = merged.updateOnAccess ?? false;
    }
    /**
     * Check if entry is expired
     */
    isExpired(entry) {
        return Date.now() - entry.timestamp > this.ttlMs;
    }
    /**
     * Evict oldest entries if over capacity (FIFO — not LRU unless updateOnAccess is enabled).
     */
    evictIfNeeded() {
        while (this.cache.size >= this.maxSize) {
            // Remove oldest entry (first in Map insertion order)
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey) {
                this.cache.delete(oldestKey);
            }
            else {
                break;
            }
        }
    }
    /**
     * Get cached value if still valid
     * @returns Cached data or null if expired/missing
     */
    get(key) {
        const entry = this.cache.get(key);
        if (!entry) {
            this.misses++;
            return null;
        }
        if (this.isExpired(entry)) {
            this.cache.delete(key);
            this.misses++;
            return null;
        }
        this.hits++;
        // Optionally update timestamp on access (LRU-style)
        if (this.updateOnAccess) {
            entry.timestamp = Date.now();
            // Move to end of map for LRU ordering
            this.cache.delete(key);
            this.cache.set(key, entry);
        }
        return entry.data;
    }
    /**
     * Set cache value
     */
    set(key, data) {
        this.evictIfNeeded();
        this.cache.set(key, {
            data,
            timestamp: Date.now(),
        });
    }
    /**
     * Delete a specific key
     */
    delete(key) {
        return this.cache.delete(key);
    }
    /**
     * Clear all cache entries
     */
    clear() {
        this.cache.clear();
    }
    /**
     * Get number of entries
     */
    get size() {
        return this.cache.size;
    }
    /**
     * Get cache hit ratio
     */
    get hitRatio() {
        const total = this.hits + this.misses;
        return total === 0 ? 0 : this.hits / total;
    }
    /**
     * Get cache statistics
     */
    getStats() {
        return {
            size: this.size,
            maxSize: this.maxSize,
            ttlMs: this.ttlMs,
            hits: this.hits,
            misses: this.misses,
            hitRatio: this.hitRatio,
        };
    }
}
exports.ResponseCache = ResponseCache;
//# sourceMappingURL=cache.js.map