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
    private rediscoveryTimer;
    private rediscoveryAttempt;
    /** Devices the current WebSocket is subscribed to. */
    private subscribedDevices;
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
    /** Those of them that Leviton refuses, or does not know (404). */
    private readonly refusedLists;
    /** True when a residence is only shared with the user, so its devices are in no list. */
    private hasSharedResidence;
    /**
     * Each listed device's record from the discovery in progress, with the time
     * its list was requested. Setup uses it instead of reading each device.
     */
    private readonly discoveredStates;
    /**
     * When Leviton last reported each part of a device's state in this run, by
     * device id. A status read or a confirmed write counts from when it was sent.
     * HomeKit reads a part that is not here, or that has become too old, as No
     * Response (see {@link isStateCurrent}).
     */
    private readonly stateReports;
    /** When a device was first missing from its residence's list, until something reports it again. */
    private readonly unlistedSince;
    /**
     * Numbers for the accounts and residences that the log names, in the order
     * they were first seen. Their ids identify the user, so they are not logged.
     */
    private readonly logNumbers;
    private initRetryTimer;
    private initAttempt;
    private isShuttingDown;
    private connectivityService;
    private isCloudOnline;
    private connectivityStartupTimer;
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
    private lastSwitchDeliveryMs;
    private lastPollCycleStartedAt;
    private readonly lastReadAt;
    private readonly lastSingleReadAt;
    private readonly refusedSingleReads;
    private reconnectRereadTimer;
    private rereadDueAt;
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
    private pushReadyAt;
    private lastRestReachabilityAt;
    private lastPushContactAt;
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
     * Schedules another discovery after one that loaded only part of the account
     * (or no devices at all). Without it, the devices of a residence that failed
     * once would have no live updates, or not be in HomeKit, until a restart.
     * Only one is ever queued at a time.
     */
    private scheduleRediscovery;
    /** Runs discovery again while the platform keeps working with what it has. */
    private rediscover;
    /**
     * Performs device discovery and accessory setup. Throws on failure so the
     * caller can decide whether to retry.
     *
     * @param isRetry True when an earlier discovery already set up part of the
     *   account. It uses the current session, and logs only what is new.
     */
    private discoverAndSetup;
    /**
     * The number the log uses for an account or residence, from 1 in the order
     * they were first seen.
     */
    private logNumber;
    /**
     * Discovers devices from Leviton API
     *
     * @param isRetry True after an earlier discovery that loaded only part of
     *   the account: it uses the current session, and what it cannot load now
     *   but the earlier one did stays polled and subscribed.
     */
    private discoverDevices;
    /**
     * True for a failed discovery request that can work later: no answer, a server
     * error, too many requests or an answer that cannot be read. A 404, or a 401
     * or 403 that a new token did not change, is Leviton's answer about that
     * account or residence, and stays the same.
     */
    private isWorthRetrying;
    /**
     * Records the latest known state of a device (from a WebSocket update or a
     * confirmed HomeKit write). For {@link PUSH_TRUST_WINDOW_MS} afterwards, a
     * status read that disagrees with it is treated as stale. A value keeps its own
     * time: an update without it, such as motion, does not make it newer.
     */
    private recordTrustedState;
    /** The power and level of a device that were still trusted at `time`. */
    private trustedStateAt;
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
     *
     * @param reportedAt When a status read was sent; a WebSocket update counts from now.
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
     * Makes a sensor restored from the cache report an outage that was already
     * there at launch: discovery, which sets the sensor up, only gets that far
     * once the cloud answers. The cloud has one reachability window to answer
     * first, so a normal restart, or a sign-in that works at the second try, does
     * not open the sensor.
     */
    private watchConnectivityFromLaunch;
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
    /** Rewrites the cache file after a repair. A failure only means it is repaired again at the next start. */
    private persistCachedAccessory;
    /**
     * Attaches the read handlers to a cached accessory's existing services. Until
     * Leviton reports the device, Home shows No Response for it, not its state
     * from before the restart. That includes a run in which it never does: the
     * settings are not valid, the password is rejected, the device is gone, or
     * the cache no longer says which device it is.
     */
    private attachCachedReadHandlers;
    /**
     * Keeps hold of the connectivity sensor from the cache, so it can report an
     * outage before discovery works. With settings that are not valid the plugin
     * never connects, so the sensor says that at once.
     */
    private restoreConnectivitySensor;
    /**
     * Attaches the On and level handlers to a cached accessory's existing
     * services, so a HomeKit write before discovery reaches Leviton (or fails
     * visibly). setupService replaces them once discovery has run.
     */
    private attachCachedWriteHandlers;
    /**
     * Makes a cached accessory's context safe to use. Homebridge hands back
     * whatever its cache file holds, so what is damaged is dropped, and discovery
     * fills it in again. It also removes what older versions cached but the plugin
     * never reads: the auth token, and every device field outside
     * {@link CACHED_DEVICE_FIELDS}, such as the home's location and the switch's
     * Matter setup codes.
     *
     * @returns True when the context changed and the cache file needs rewriting
     */
    private repairCachedContext;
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
     * Finds the cached accessory of a device: by serial number (in any case),
     * then by device id, then by UUID.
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
     *
     * @param readStatus False for an accessory whose device is missing from the
     *   account: Leviton is not asked, and Home shows No Response for it until
     *   something reports it.
     */
    private setupService;
    /**
     * What is known of a device's state when its services are set up: what
     * Leviton reported, and for the rest `cached`, the values HomeKit already
     * holds. A part that neither has is left out, never guessed. HomeKit reads
     * everything Leviton has not reported in this run as No Response.
     */
    private getStatus;
    /** The valid parts of a Leviton record. Logs a power that is missing or not valid. */
    private stateFromRead;
    /**
     * Records which parts of a device's state were reported, or confirmed by a
     * HomeKit write, and when. A read that was sent before a newer report does not
     * make that report older.
     */
    private noteStateReport;
    /**
     * Forgets what a failed HomeKit write asked for: Leviton may have applied it,
     * so neither the old value nor the new one is known to be right until the
     * device is read again. That includes the power for every write, because a
     * level sent without power turns the light on.
     */
    private forgetStateReport;
    /**
     * True when the WebSocket would have delivered any change since a report: it
     * is subscribed to the device, and it was ready before the report was asked
     * for. It says nothing about any other device, or about the time before it.
     */
    private isCoveredByPush;
    private isSubscribed;
    /**
     * The time a status read counts from: when it was sent. Just after a reconnect
     * it can still describe the time before that, so the WebSocket does not cover
     * it yet. A device that the WebSocket never covers has no use for that.
     */
    private reportTimeOf;
    /**
     * True while HomeKit's value for one part of a device's state can be shown as
     * current. Leviton must have reported it in this run. After that it stays
     * current while the WebSocket covers it (see {@link isCoveredByPush}), and
     * for {@link stateWindowMs} after the last report. That window keeps a brief
     * drop, a reconnect or a failed poll from showing No Response. A device that
     * is no longer in its residence's list gets the same window from when it was
     * first missing.
     */
    private isStateCurrent;
    /** How long a reported state counts as current with no contact: always long enough for two polls, so one can fail. */
    private stateWindowMs;
    /**
     * Answers HomeKit's reads of a characteristic from memory: with its value, or
     * with an error, which Home shows as No Response, when that value is not known
     * to be current. It never asks Leviton, so a read is never slow.
     */
    private answerReads;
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
     * Sets up the On characteristic that every controllable device has. Its value
     * is kept current by WebSocket updates and polling, and only pushed here when
     * it is known.
     */
    private setupOnCharacteristic;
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
     * `resource` names what was asked for: a device id, or an id with its kind,
     * such as `residence:<id>` (see {@link describeResource}).
     */
    private withTokenRetry;
    /** What a refused `resource` was, for the log, without the ids that identify the user. */
    private describeResource;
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
    /** The session in use, signed in again first when its token is about to expire. */
    private currentSession;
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
    /**
     * True when a device needs a poll before the long interval is over, although
     * the WebSocket is connected:
     * - It was not read since the WebSocket became ready, or not once more after a
     *   reconnect (see {@link RECONNECT_REREAD_MS}), for example because that poll
     *   failed. Or it just went missing from its residence's list, which can be a
     *   wrong answer. The next poll can end that, so it comes at the short interval.
     * - The WebSocket is not subscribed to it, or Leviton refuses its list or does
     *   not know it. That can last until the next startup, so it is only read often
     *   enough for its state to stay known.
     */
    private isEarlyPollDue;
    /**
     * True while a list fails that can have a device that is in no other list. One
     * that Leviton refuses does not count when a residence is only shared: that one
     * has no list, and its devices would never be read.
     */
    private hasFailedList;
    /**
     * True when a device that is in no list has to be read on its own in this poll.
     * One that Leviton keeps refusing waits twice as long each time.
     */
    private isSingleReadDue;
    /** True when a read has to come with this poll, because the next poll is later than `interval` after the last read. */
    private isReadDue;
    /**
     * The longest time between two reads of a device that the WebSocket does not
     * cover. One read can fail, and the one after it still comes before the state
     * is too old.
     */
    private uncoveredReadIntervalMs;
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
     * the device: the update arrived after the read was sent, or the read disagrees
     * with a value that arrived within {@link PUSH_TRUST_WINDOW_MS} before it.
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
     * The devices a poll reads. One that is missing from the account is not
     * polled: Leviton cannot answer for it, and an authorization error would make
     * every poll sign in again.
     */
    private pollTargets;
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
     */
    private recomputeCloudConnectivity;
    /**
     * True while the WebSocket is connected, and for {@link reachabilityWindowMs}
     * after it last received something or a device request last succeeded.
     */
    private isCloudReachable;
    /**
     * How long one contact with the cloud keeps it counted as reachable. A
     * WebSocket drop switches polling to the short interval at once, so a window
     * based on that alone would flip the sensor offline and back on almost every
     * brief reconnect. It is capped so a real outage still shows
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
    /** Polls once more after a reconnect (see {@link RECONNECT_REREAD_MS}). A newer reconnect starts the wait again. */
    private scheduleReconnectReread;
    /**
     * The WebSocket dropped, or is about to be replaced (a new token, other
     * devices). What it covered was right until the last thing it received, so
     * those reports count from then. The changes until a new one is ready are not
     * delivered, so every device is read again once it is.
     */
    private notePushInterrupted;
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