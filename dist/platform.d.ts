/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Homebridge platform plugin for My Leviton Decora Smart devices
 */
import type { LevitonConfig, DeviceInfo } from './types';
import type { HomebridgeAPI, PlatformAccessory } from './types/hap';
/**
 * Leviton Decora Smart Platform for Homebridge
 */
export declare class LevitonDecoraSmartPlatform {
    private config;
    private readonly api;
    private readonly accessories;
    private readonly log;
    private client;
    private currentLoginResponse;
    private readonly signInWaiters;
    private signInAttempts;
    private hasStartedSigningIn;
    private signInStoppedReason;
    private tokenExpiresAt;
    private tokenRefreshPromise;
    private lastSignInAt;
    private signInFailure;
    private signInRetryMs;
    private signInRetryTimer;
    private readonly refusedResources;
    private isInitializing;
    private isAccountAccessRefused;
    private hasLoadedAccount;
    private webSocket;
    private pollingInterval;
    private isPolling;
    private isResyncPending;
    private residenceId;
    /** Residences found by the last discovery. A poll reads each one's device list once. */
    private pollResidenceIds;
    /** The residence whose list each device was last seen in. */
    private deviceResidence;
    /** Polls in a row in which each residence's device list could not be read. */
    private readonly residenceListFailures;
    /**
     * Each listed device's record from the discovery in progress, with the time
     * its list was requested. Setup uses it instead of reading each device.
     */
    private readonly discoveredStates;
    private initRetryTimer;
    private initAttempt;
    private isShuttingDown;
    private connectivityService;
    private isCloudOnline;
    private signals;
    private hasLoggedPagerDutySupport;
    private recentHomeKitCommands;
    private switchActedSinceWrite;
    private inFlightHomeKitWrites;
    private pendingWrites;
    private writeGeneration;
    private activeWriteAbort;
    private runningWrites;
    private readonly lastWriteActivity;
    private readonly activeWriteStates;
    private readonly failedWriteTargets;
    private readonly trustExpiryReads;
    private writeRecheckTimers;
    private lastPushes;
    private lastPollCycleStartedAt;
    private readonly unconfirmedDeviceIds;
    private readonly unpolledDeviceIds;
    private lastCloudCommands;
    private readonly diagnostics;
    private diagnosticsTimer;
    private lastDiagnosticsHealth;
    private lastTokenRefreshAt;
    private lastCloudDeviceCount;
    private lastStatelessCount;
    private lastExcludedCount;
    private wsHasDisconnected;
    private discoveryComplete;
    private wsPushConnected;
    private lastRestReachabilityAt;
    constructor(homebridgeLog: (msg: string) => void, config: LevitonConfig, api: HomebridgeAPI);
    /**
     * Validates plugin configuration using comprehensive schema validation
     */
    private validateConfig;
    /**
     * Initializes the platform, retrying on transient failures so a temporary
     * outage at startup doesn't leave the plugin permanently inert.
     */
    private initialize;
    /**
     * Logs once that signals are on, before the first request, so the line
     * still appears when sign-in fails. Discovery retries must not repeat it.
     */
    private logPagerDutySupport;
    /**
     * Schedules a delayed re-initialization attempt unless the platform is
     * shutting down. Only one retry is ever queued at a time.
     */
    private scheduleInitializeRetry;
    /**
     * Performs device discovery and accessory setup. Throws on failure so the
     * caller can decide whether to retry.
     */
    private discoverAndSetup;
    /**
     * Discovers devices from Leviton API
     */
    private discoverDevices;
    /**
     * Records the latest known state of a device (from a WebSocket update or a
     * confirmed HomeKit write). For {@link PUSH_TRUST_WINDOW_MS} afterwards, a
     * status read that disagrees with it is treated as stale.
     */
    private recordTrustedState;
    /**
     * Handles WebSocket update messages
     */
    private handleWebSocketUpdate;
    /**
     * Works out where a WebSocket update came from. A cloud message is a command:
     * from an API client when it has a client_id, otherwise from Leviton (app,
     * web, scenes). A switch message is labeled by its chgReason, except that a
     * confirmation of a cloud command just before it gets that command's label.
     */
    private classifyPush;
    /** Text inside the parentheses after a change, such as `At switch | Delivery: 40ms`. */
    private describeChange;
    /**
     * Applies a device state report (WebSocket push or status read) to HomeKit
     */
    private applyDeviceUpdate;
    /**
     * Checks if device should be excluded
     */
    private isDeviceExcluded;
    /**
     * Adds a new accessory
     */
    addAccessory(device: DeviceInfo): Promise<void>;
    /**
     * Creates (or removes) the optional cloud-connectivity status sensor.
     *
     * Exposed as a HomeKit ContactSensor: "contact detected" means the plugin can
     * reach the Leviton cloud, "contact not detected" means it cannot — so users
     * can build automations or notifications on loss of connectivity. The state is
     * driven by the WebSocket connection callback and the polling heartbeat.
     */
    private setupConnectivitySensor;
    /**
     * Reflects the latest cloud-connectivity state on the status sensor.
     * No-op when the sensor is disabled.
     */
    private updateConnectivity;
    /**
     * Gets a HAP-valid name while keeping the Leviton device name as the source.
     */
    private getHapDeviceName;
    /**
     * Updates an accessory's display name on both the PlatformAccessory wrapper
     * and the underlying HAP Accessory. Homebridge serializes the wrapper field
     * but the HAP Accessory.displayName is what HAP-NodeJS validates at construction
     * during cache deserialization, so both must stay in sync. `updateDisplayName`
     * writes both.
     */
    private updateAccessoryDisplayName;
    /**
     * Sanitizes the `displayName` field on every service attached to an accessory.
     *
     * Why this matters: HAP-NodeJS's `Service.deserialize` reconstructs a service
     * with `new Constructor(json.displayName, json.subtype)`, and the `Service`
     * constructor calls `checkName(this.displayName, "Name", displayName)` whenever
     * the displayName is non-empty. That warning has the same format as the
     * `Accessory` constructor's warning, so cleaning only the accessory's
     * displayName is not sufficient — the cached `services[i].displayName` field
     * must also be sanitized so the next deserialize cycle is silent.
     */
    private normalizeServiceDisplayNames;
    /**
     * Keeps cached Homebridge metadata aligned with the latest Leviton device record.
     * Also normalizes every service's `displayName` field, since that value is what
     * HAP-NodeJS validates during cache deserialization on subsequent restarts.
     */
    private syncAccessoryMetadata;
    /**
     * Configures a cached accessory.
     *
     * IMPORTANT: This must be synchronous. Homebridge calls this for each cached
     * accessory and does NOT await the result. If this were async with awaits,
     * the accessories array would be incomplete when didFinishLaunching fires,
     * causing race conditions where devices are incorrectly added as "new".
     *
     * Service setup is deferred to initialize() after deduplication.
     *
     * Cache name normalization: the HAP-NodeJS warning about invalid 'Name'
     * characteristics is emitted by the Accessory constructor at cache deserialize
     * time (see HAP-NodeJS Accessory.ts checkName() call in the constructor),
     * which runs *before* this hook. We can't suppress the very first warning, but
     * by sanitizing every cached field that feeds the next deserialize cycle and
     * persisting the cache via api.updatePlatformAccessories() synchronously here,
     * subsequent restarts will see clean names and emit no warning.
     */
    configureAccessory(accessory: PlatformAccessory): void;
    /**
     * Attaches the On and level handlers to a cached accessory's existing
     * services, so a HomeKit write before discovery reaches Leviton (or fails
     * visibly). setupService replaces them once discovery has run.
     */
    private attachCachedWriteHandlers;
    /**
     * Removes what older versions cached but the plugin never reads: the auth
     * token, and every device field outside {@link CACHED_DEVICE_FIELDS}, such
     * as the home's location and the switch's Matter setup codes.
     *
     * @returns True when the context changed and the cache file needs rewriting
     */
    private trimCachedContext;
    /**
     * Sanitizes every name surface on a cached accessory, so the cache file the
     * caller then rewrites loads HAP-valid values on the next restart.
     *
     * Three independent fields can carry stale invalid characters into a fresh
     * deserialize cycle and trigger HAP-NodeJS warnings:
     *   1. `accessory.displayName` (Accessory constructor checkName)
     *   2. `service.displayName` for each service (Service constructor checkName)
     *   3. `context.device.name` (read by initialize() on subsequent runs)
     * All three must be normalized before flushing.
     *
     * @returns True when a name changed and the cache file needs rewriting
     */
    private normalizeCachedAccessoryNames;
    /**
     * Removes duplicate cache entries (same UUID appearing multiple times)
     *
     * This is a defensive cleanup that runs on every startup. Duplicates can occur
     * due to race conditions in older versions or cache file corruption. Since
     * duplicates share the same UUID, HomeKit only sees one accessory - removing
     * the extra cache entries has no user-visible effect.
     *
     * @returns Number of duplicate entries removed
     */
    private deduplicateAccessories;
    /**
     * Finds a cached accessory matching the given device by serial number
     * Uses case-insensitive comparison for robustness
     */
    private findAccessoryByDevice;
    /**
     * Handles cached accessories whose device was not in this discovery.
     *
     * They are set up from the cache and kept. One is removed only when its
     * device was missing from complete discoveries at least
     * {@link MISSING_DEVICE_GRACE_MS} apart, at most
     * {@link MAX_REMOVALS_PER_DISCOVERY} at a time, and not at all when
     * `removeMissingDevices` is off. Removing an accessory also removes it from
     * the user's rooms, scenes and automations, so a partial or wrong answer from
     * Leviton must never cause one.
     *
     * @returns Number of accessories removed
     */
    private handleUnlistedAccessories;
    /**
     * Cached device accessories whose serial is not in `devices`.
     */
    private findUnlistedAccessories;
    /**
     * Removes an accessory from Homebridge cache and local tracking
     */
    private removeCachedAccessory;
    /**
     * Sets up the appropriate service for a device
     */
    /**
     * @param readStatus False for an accessory whose device is missing from the
     *   account: its last HomeKit state is kept and Leviton is not asked.
     */
    private setupService;
    /**
     * Gets device status with error handling
     */
    private getStatus;
    /** A device's status from a Leviton record, or the last known state when the record has no usable power. */
    private statusFromRead;
    /** The last known state when a status read failed or had nothing usable. */
    private statusFallback;
    /**
     * Captures the current HomeKit state before reconfiguring a cached accessory.
     */
    private getCurrentServiceStatus;
    private serviceHasCharacteristic;
    /**
     * Reads a level characteristic only when it already exists on the service.
     * Never auto-adds characteristics (Homebridge warns when Brightness is added
     * to Outlet/Fan/Switch services).
     */
    private readCharacteristicValue;
    /**
     * Sets up a lightbulb service
     * @returns The device status used for initialization (allows callers to reuse it)
     */
    private setupLightbulbService;
    /**
     * Sets up a motion dimmer service
     */
    private setupMotionDimmerService;
    /**
     * Sets up a fan service
     */
    private setupFanService;
    /**
     * Sets up a basic switch/outlet service
     */
    private setupBasicService;
    private getServiceOfType;
    private syncServiceName;
    private syncExistingServiceNames;
    /**
     * Creates the On set handler. HAP ignores what a set handler returns; the
     * returned promise resolves when the write is finished, never rejects, and
     * lets tests wait for the write.
     */
    private createPowerSetter;
    /**
     * Creates the Brightness (or fan RotationSpeed) set handler. HAP has already
     * checked that the value is a number in the characteristic's range.
     */
    private createLevelSetter;
    /**
     * Adds a HomeKit write to the device's pending request, starting one if
     * none is waiting. The returned promise settles once the request finishes.
     */
    private queueDeviceWrite;
    private startPendingWrite;
    /**
     * Sends a device's pending HomeKit writes to Leviton as one request within
     * {@link WRITE_BUDGET_MS}, and reports the real outcome to every write. A
     * write that a newer one replaces gets the newer one's outcome. On failure,
     * schedules a re-read of the device.
     */
    private runDeviceWrite;
    /**
     * Gives the answers of replaced writes to the newest write that replaced
     * them, or that write's outcome at once when it is already known.
     */
    private passOutcomeOn;
    /**
     * Returns a function that answers `callbacks` once, with the first outcome
     * it gets, or with a timeout at `deadline` so HomeKit is not left waiting.
     */
    private settleOnce;
    /**
     * Ends in-flight tracking for one write and starts the echo window from now,
     * so a slow write's late echo or failure re-read is not logged as external.
     */
    private finishHomeKitWrite;
    /**
     * Runs `operation` and rejects once {@link WRITE_BUDGET_MS} elapses. The signal
     * aborts the in-flight request and stops any retry from starting.
     *
     * `register` receives the AbortController so a newer write for the same device
     * (or shutdown) can cancel this one. A cancelled write stops waiting at once,
     * even while its request waits to retry, so it is answered before the newer
     * write and HomeKit keeps the newer value.
     */
    private withinWriteBudget;
    /**
     * Re-reads a device shortly after a failed write so HomeKit shows what the
     * device actually did. Repeated failures for one device share one re-read.
     */
    private scheduleWriteFailureRecheck;
    /**
     * Resolves once there is a session. A write that arrives before the first
     * sign-in waits for the attempt that is running, and fails at once when none
     * is running or startup has stopped for good. When the write budget runs out
     * first the error says so; any other abort (a newer command, shutdown)
     * passes its own reason through.
     */
    private waitForFirstSignIn;
    /** Lets every waiting write go (no error) or fail with `error`. */
    private answerSignInWaiters;
    /**
     * Store login response and compute token expiry
     */
    private setLoginResponse;
    /**
     * Check if the token is close to expiring
     */
    private isTokenExpiringSoon;
    /** The current token, until it expires. */
    private usableToken;
    /**
     * Runs `operation` with the current token. If Leviton refuses it, signs in
     * again once and retries, unless a newer token is already in use (then that
     * one is used) or `resource` was refused even with a fresh token before.
     * `resource` names what was asked for: a device id, or `residence:<id>`.
     */
    private withTokenRetry;
    /** The error for any request that needs a token while sign-in fails. */
    private signInFailureError;
    private describeRetry;
    /**
     * A sign-in failed. Sign-in is tried again on a growing interval instead of
     * on every poll and write: from 1 minute up to 30 when Leviton rejected the
     * password, from 15 seconds up to 5 minutes for any other failure. Requests
     * keep using the current token until it expires, and Leviton accepts or
     * refuses each one; with no token left, they fail at once.
     */
    private enterSignInFailed;
    private leaveSignInFailed;
    private scheduleSignInRetry;
    /**
     * Returns a token for a request: the current one until it expires, whether
     * or not a sign-in has failed since. Leviton accepts or refuses each request.
     * With no token left while sign-in fails, the request fails at once.
     */
    private ensureValidToken;
    /**
     * Signs in to My Leviton and reports the outcome to the PagerDuty signals.
     * Network failures are not reported: they say nothing about the credentials.
     */
    private signIn;
    /**
     * Signs in again for a new token. While sign-in fails, only the retry timer
     * (`fromRetry`) signs in; anything else gets the failure at once.
     */
    private refreshToken;
    /**
     * Starts polling for device updates
     */
    private startPolling;
    /** Poll interval while the WebSocket is down, in seconds. */
    private disconnectedPollSeconds;
    /** Poll interval while the WebSocket is connected, in seconds. Never shorter than the disconnected interval. */
    private connectedPollSeconds;
    /**
     * Runs one poll cycle unless one is already in progress.
     */
    private runPollCycle;
    /**
     * Fetches one device's status from the API and applies it to HomeKit.
     * Throws on API failure so the caller decides how to report it; HomeKit
     * state is left unchanged in that case.
     */
    private fetchAndApplyDeviceStatus;
    /**
     * Applies a device's record from Leviton (a single read or a residence list)
     * to HomeKit, unless a HomeKit write or a newer WebSocket update makes it out
     * of date. `requestedAt` is when the request that returned it was sent.
     */
    private applyStatusRead;
    /**
     * True when a status read should not override the latest WebSocket update for
     * the device: the update arrived after the read was sent, or it arrived within
     * {@link PUSH_TRUST_WINDOW_MS} before the read and the read disagrees with it.
     */
    private isStaleStatus;
    /**
     * Reads the device once more just after its trust window ends. A read that
     * disagreed inside the window might have been a real change whose push was
     * missed; this read shows it at most about a minute late, whatever the poll
     * interval is.
     */
    private scheduleTrustExpiryRead;
    /**
     * Polls all devices for updates
     *
     * This is a fallback mechanism when WebSocket updates are unavailable.
     * Fetches actual device status from the API for each accessory.
     *
     * IMPORTANT: On API failure, we preserve current HomeKit state rather than
     * updating with fallback values. This prevents incorrect state during outages.
     */
    private pollDevices;
    /**
     * A residence's device list could not be read in a poll. Its devices keep
     * what Home shows; after a few polls in a row the log says so once.
     */
    private noteResidenceListFailed;
    /** A residence's device list was read; logs once if it had been failing. */
    private noteResidenceListRead;
    /**
     * Combines WebSocket push and REST poll signals for the connectivity sensor.
     * Online when the WebSocket is connected or a device request succeeded
     * within {@link reachabilityWindowMs}.
     */
    private recomputeCloudConnectivity;
    /**
     * How long one successful device request keeps the cloud counted as
     * reachable. A WebSocket drop switches polling to the short interval at once,
     * so a window based on that alone would flip the sensor offline and back on
     * almost every brief reconnect. It is capped so a real outage still shows
     * within minutes, but never shorter than two polls while the WebSocket is down.
     */
    private reachabilityWindowMs;
    /** Records that a request reading or controlling a device succeeded. */
    private noteDeviceRequestSucceeded;
    /**
     * Proves REST reachability when there are no device poll targets (e.g. all
     * excluded, zero devices, connectivity-only). Keeps the optional connectivity
     * sensor accurate when WebSocket is down.
     */
    private pollRestReachabilityHeartbeat;
    /**
     * True while a HomeKit write to the device is running and for
     * {@link HOMEKIT_ECHO_WINDOW_MS} after it finishes, so the device's echo of
     * that write is not reported as an external change.
     */
    private hasRecentHomeKitCommand;
    /**
     * Prunes stale HomeKit command timestamps to prevent unbounded map growth.
     */
    private pruneRecentHomeKitCommands;
    /**
     * Cleans up resources
     */
    private cleanup;
    /**
     * Records a rate-limit rejection on the diagnostics collector when a write
     * was throttled client-side (HTTP 429 from the rate limiter).
     */
    private recordThrottleIfRateLimited;
    /**
     * The WebSocket answered the challenge twice in a row and Leviton never said
     * ready, which is how it treats a token it no longer accepts. Sign in again,
     * unless a sign-in just happened (then the token is not the problem).
     */
    private handleWsTokenRejected;
    /**
     * Handles WebSocket connection-state changes: drives the connectivity sensor
     * and counts reconnections (a recovery after a prior disconnect) for diagnostics.
     */
    private handleWsConnectionChange;
    /**
     * Diagnostics heartbeat interval in milliseconds (0 when disabled).
     */
    private diagnosticsIntervalMs;
    /**
     * Effective polling cadence in seconds (mirrors startPolling's clamping).
     */
    private pollingCadenceSeconds;
    /**
     * Starts the diagnostics subsystem: emits the boot snapshot and schedules the
     * heartbeat. No-op unless diagnosticsInterval > 0.
     */
    private startDiagnostics;
    /**
     * Emits one heartbeat. The line is a warning on the interval where health
     * flips to degraded, and info otherwise. A reader failure stays inside the
     * timer so it cannot crash Homebridge.
     */
    private diagnosticsHeartbeat;
    /**
     * Builds the synchronous, in-memory readers the collector uses. Never performs
     * network I/O.
     */
    private buildDiagnosticsReaders;
    /**
     * Computes absolute device gauges from the current accessories (the optional
     * connectivity sensor and stateless controllers are excluded).
     */
    private collectDeviceGauges;
    /**
     * Returns the primary controllable service for an accessory, if any.
     */
    private getPrimaryService;
    /**
     * Emits a diagnostics report as a human-readable line plus structured JSON
     * fields (when structuredLogs is enabled). The report is already redacted.
     */
    private emitDiagnostic;
}
/**
 * Homebridge plugin registration
 */
export declare function registerPlatform(homebridge: HomebridgeAPI): void;
export default registerPlatform;
//# sourceMappingURL=platform.d.ts.map