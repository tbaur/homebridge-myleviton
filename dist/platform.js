"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Homebridge platform plugin for My Leviton Decora Smart devices
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.LevitonDecoraSmartPlatform = void 0;
exports.registerPlatform = registerPlatform;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const client_1 = require("./api/client");
const websocket_1 = require("./api/websocket");
const collector_1 = require("./diagnostics/collector");
const logger_1 = require("./utils/logger");
const sanitizers_1 = require("./utils/sanitizers");
const validators_1 = require("./utils/validators");
const errors_1 = require("./errors");
const device_models_1 = require("./platform/device-models");
const leviton_signals_1 = require("./platform/leviton-signals");
/**
 * Installed plugin version, used for diagnostics lifecycle reporting.
 *
 * Resolved once via `require` rather than a static `import`: `package.json`
 * lives outside the TypeScript `rootDir` (`src/`), so importing it would alter
 * the emitted `dist/` layout. The require resolves correctly from both the
 * compiled `dist/` output and ts-jest.
 */
function readPluginVersion() {
    try {
        const pkg = require('../package.json');
        const version = (0, validators_1.isRecord)(pkg) ? pkg.version : undefined;
        return typeof version === 'string' && version !== '' ? version : 'unknown';
    }
    catch {
        return 'unknown';
    }
}
const PLUGIN_VERSION = readPluginVersion();
// Plugin constants
const PLUGIN_NAME = 'homebridge-myleviton';
const PLATFORM_NAME = 'MyLevitonDecoraSmart';
const UUID_PREFIX = 'myleviton-';
// Power states
const POWER_ON = 'ON';
const POWER_OFF = 'OFF';
// Token refresh buffer (refresh a few minutes before expiry)
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
// After Leviton rejects the password, sign-in is tried again after 1 minute,
// then twice as long each time, up to every 30 minutes. Leviton counts failed
// sign-ins, so the plugin must not keep trying at its poll rate.
const SIGN_IN_RETRY_MIN_MS = 60 * 1000;
const SIGN_IN_RETRY_MAX_MS = 30 * 60 * 1000;
// After a sign-in that failed any other way (timeout, network, 5xx), it is
// tried again after 15 seconds, then twice as long each time, up to every 5
// minutes, so a long outage is not met with a sign-in on every poll and write.
const SIGN_IN_UNAVAILABLE_RETRY_MIN_MS = 15 * 1000;
const SIGN_IN_UNAVAILABLE_RETRY_MAX_MS = 5 * 60 * 1000;
// The WebSocket asks for a new token when it goes silent on the current one;
// within this long after a sign-in the token is not the problem, so it does not.
const RECENT_SIGN_IN_MS = 5 * 60 * 1000;
const POLL_DEVICE_CONCURRENCY = 4;
/** Polls in a row that a residence's device list must fail before the log warns. */
const RESIDENCE_LIST_WARN_AFTER = 3;
// Self-healing startup: if initial device discovery fails (e.g. a transient
// Leviton/network outage at boot), retry with exponential backoff instead of
// leaving the plugin permanently dead until a manual Homebridge restart.
const INITIAL_INIT_RETRY_MS = 15 * 1000;
const MAX_INIT_RETRY_MS = 5 * 60 * 1000;
/** Fallback TTL when the login response omits `ttl` (seconds). */
const DEFAULT_TOKEN_TTL_SEC = 3600;
const RECENT_HOMEKIT_COMMAND_TTL_MS = 60_000;
// A state change this soon after a HomeKit write finishes is that write's echo,
// not an external change, unless the switch reports it as its own (see
// handleWebSocketUpdate). Longer than WRITE_FAILURE_RECHECK_MS.
const HOMEKIT_ECHO_WINDOW_MS = 5_000;
// A switch reports its new state about a second after a cloud command reaches
// it. A switch report this soon after a command, and agreeing with it, belongs
// to that command.
const CLOUD_COMMAND_FOLLOW_UP_MS = 3_000;
// The switch's chgReason values. Any other value, or none, is labeled At switch.
const SWITCH_REASON_SOURCES = {
    1: 'atSwitch', // paddle
    3: 'switchCommand', // applied a command from the cloud
    4: 'switchTimer', // auto-off timer
    5: 'switchSchedule', // schedule stored on the switch
};
const CHANGE_REASON_COMMAND = 3;
// Larger gaps between Leviton's lastUpdated and arrival mean a replayed or
// clock-skewed message, so no delivery time is shown.
const MAX_DELIVERY_MS = 60_000;
// Leviton's single-device status read can return a device's old state for about
// 30 s after a change, with a timestamp that does not show it. For this long
// after a WebSocket update or a confirmed HomeKit write, a status read that
// disagrees with it is treated as stale (and the device is read again once the
// window ends).
const PUSH_TRUST_WINDOW_MS = 60_000;
// Because of that lag, a read this soon after a reconnect can miss a change made
// just before it, which nothing pushes later. One more read after this time
// shows it.
const RECONNECT_REREAD_MS = 60_000;
// While the WebSocket is connected it delivers changes, so status reads only
// need to catch the rare missed message.
const DEFAULT_CONNECTED_POLL_INTERVAL_SEC = 120;
// The connectivity sensor (and the cloud-offline signal) treat the cloud as
// reachable for at most this long after the last contact with it.
const MAX_REACHABILITY_WINDOW_SEC = 240;
// HomeKit gets a device's last reported state for this long after the last
// contact, then No Response. With the default intervals that is when the
// connectivity sensor reports the outage. Shorter intervals do not shorten it:
// a burst of failures lasts minutes, and Home should not flicker through one.
const STATE_WINDOW_SEC = 240;
// With a long poll interval the window is two polls and this much more, so one
// failed poll does not show while the next one waits for its answer.
const POLL_ANSWER_MARGIN_SEC = 30;
// A device that is read on its own and that Leviton refuses, also with a new
// token, is asked for less and less often, down to once in this time.
const MAX_REFUSED_READ_INTERVAL_MS = 30 * 60 * 1000;
const CHANGE_SOURCE_LABELS = {
    atSwitch: 'At switch',
    switchCommand: 'Switch applied command',
    switchTimer: 'Switch timer',
    switchSchedule: 'Switch schedule',
    leviton: 'Leviton app',
    levitonOrSwitch: 'Leviton app or switch',
    otherApiClient: 'Other API client',
    pluginPoll: 'Plugin poll',
};
// HAP-NodeJS warns at 3s and abandons a write at 9s. Ending writes before 9s
// means HomeKit gets the real outcome and no request can land after HomeKit
// has already reported a failure.
const WRITE_BUDGET_MS = 8_000;
// One attempt of a write waits this long for Leviton's answer before it is
// retried, so at least three attempts start within WRITE_BUDGET_MS (the last
// one gets what is left of it); quick failures leave room for up to five. During a load balancer burst about half of requests
// fail or hang, and most answers that do come arrive within a second.
const WRITE_ATTEMPT_TIMEOUT_MS = 2_500;
// Most attempts for one write. Quick 502s fit five attempts in about four
// seconds, and each attempt during a burst succeeds about half the time.
const WRITE_MAX_ATTEMPTS = 5;
// After a failed write, re-read the device once, because Leviton may still have
// applied it. Longer than the client's 2s status cache.
const WRITE_FAILURE_RECHECK_MS = 3_000;
// Leviton's load balancer can hold a request for about 10 s before it gives up
// on it, so an earlier write's request can still be applied, and echoed, that
// long after the plugin stopped waiting for it. A write that starts this soon
// after another write to the same device is not ended by an echo, since the
// echo may be the earlier write's. It waits for Leviton's answer instead.
const EARLIER_WRITE_ECHO_MS = 11_000;
// HomeKit sends On and Brightness for one action as two writes in the same
// tick. Sent as two requests, they reach the switch as two commands, and the
// switch can apply the second one after a later paddle press and turn the
// light back on. Writes to one device inside this window go as one request.
const WRITE_COALESCE_MS = 50;
/** Start of the error a HomeKit write gets before the plugin has a session. */
const NOT_SIGNED_IN_MESSAGE = 'not signed in to My Leviton yet';
/** Abort reason when a newer HomeKit command replaces an in-flight write. */
const WRITE_SUPERSEDED_MESSAGE = 'Write superseded by a newer HomeKit command';
const REPLACED_WRITE_TIMEOUT_MESSAGE = 'A newer HomeKit command for this device did not finish in time';
// Removing an accessory also removes it from its room, scenes and automations
// in Home, so a device must be missing from complete discoveries at least this
// far apart, and no more than this many accessories go at one startup.
const MISSING_DEVICE_GRACE_MS = 24 * 60 * 60 * 1000;
const MAX_REMOVALS_PER_DISCOVERY = 3;
// No version of the plugin marked a device missing before this date.
const MISSING_MARK_EARLIEST = Date.UTC(2026, 10, 1);
// Optional cloud-connectivity status sensor
const CONNECTIVITY_UUID_SEED = UUID_PREFIX + 'connectivity';
const DEFAULT_CONNECTIVITY_NAME = 'Leviton Cloud';
/** The only device fields the plugin reads back from a cached accessory. */
const CACHED_DEVICE_FIELDS = ['id', 'name', 'serial', 'model', 'manufacturer', 'version'];
/**
 * The part of a Leviton device record kept in the Homebridge accessory cache.
 * The full record also carries the home's location, the switch's network
 * addresses and its Matter setup codes. The cache file ends up in backups and
 * bug reports, so nothing else is kept. A damaged cache can hold any type, and
 * the plugin reads every field but the id as text, so only text is kept.
 */
function cacheableDevice(device) {
    const kept = {};
    for (const field of CACHED_DEVICE_FIELDS) {
        const value = device[field];
        if (typeof value === 'string' || typeof value === 'number') {
            Object.assign(kept, { [field]: field === 'id' ? value : String(value) });
        }
    }
    // Only the fields Leviton sent are copied; one it left out stays absent, as before.
    return kept;
}
/** "1 cached accessory", "2 cached accessories". */
function countOf(count, one, many) {
    return `${count} ${count === 1 ? one : many}`;
}
/** A serial as the plugin compares it: trimmed and upper case. */
function normalizeSerial(serial) {
    return typeof serial === 'string' || typeof serial === 'number' ? String(serial).trim().toUpperCase() : '';
}
/** The strings in a config list, in upper case; anything else in it, or a value that is not a list, is skipped. */
function upperCaseStrings(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter((item) => typeof item === 'string').map(item => item.toUpperCase());
}
/**
 * True for a change that the switch made itself, such as a paddle press or its
 * timer: it gives a reason other than an applied command. Its echo of a command
 * carries no reason or that one.
 */
function isSwitchOwnChange(report) {
    return report.sender === 'switch' && report.changeReason !== undefined && report.changeReason !== CHANGE_REASON_COMMAND;
}
/** True when both lists hold the same devices, in any order. */
function sameDeviceIds(one, other) {
    const ids = new Set(one.map(device => String(device.id)));
    return ids.size === new Set(other.map(device => String(device.id))).size && other.every(device => ids.has(String(device.id)));
}
/** The file older versions saved device states to, in the Homebridge storage directory. */
const LEGACY_STATE_FILE_NAME = '.homebridge-myleviton-state.json';
/**
 * Deletes the state file (and its partial `.tmp` copy) that older versions
 * wrote. Runs in the constructor, so it logs a failure and never throws.
 */
function removeLegacyStateFile(api, log) {
    let storagePath;
    try {
        storagePath = api?.user?.storagePath?.();
    }
    catch (err) {
        log(`Could not find the Homebridge storage directory to remove the old device state file: ${(0, sanitizers_1.sanitizeError)(err)}`);
        return;
    }
    if (!storagePath) {
        return;
    }
    const file = path.join(storagePath, LEGACY_STATE_FILE_NAME);
    for (const target of [file, `${file}.tmp`]) {
        try {
            fs.rmSync(target, { force: true });
        }
        catch (err) {
            // Node's message holds the full path, which can include a user name;
            // the error code says enough.
            const reason = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : (0, sanitizers_1.sanitizeError)(err);
            log(`Could not remove the old device state file ${path.basename(target)}: ${reason}`);
        }
    }
}
/**
 * True when what Leviton reported shows everything a write asked for. A level
 * sent without power turns the light on, so only a report that says ON
 * confirms it.
 */
function reportShowsWrite(report, target) {
    if (target.power !== undefined && report.power !== target.power) {
        return false;
    }
    if (target.brightness !== undefined) {
        if (report.brightness !== target.brightness) {
            return false;
        }
        if (target.power === undefined && report.power !== POWER_ON) {
            return false;
        }
    }
    return target.power !== undefined || target.brightness !== undefined;
}
/** A power and level, with those of a newer report in their place. */
function withReport(known, report) {
    return { power: report.power ?? known?.power, brightness: report.brightness ?? known?.brightness };
}
let hap;
/**
 * Leviton Decora Smart Platform for Homebridge
 */
class LevitonDecoraSmartPlatform {
    config;
    api;
    accessories = [];
    log;
    // API client
    client;
    // Token management
    currentLoginResponse = null;
    // HomeKit writes that arrived before the first sign-in and are waiting for
    // it, inside their write budget. A finished sign-in attempt answers them all.
    signInWaiters = new Set();
    signInAttempts = 0;
    // False until the first sign-in starts. Before then a write waits: startup
    // is about to sign in.
    hasStartedSigningIn = false;
    // Set when startup stopped for good without a session (rejected credentials
    // or invalid config), so a write fails at once instead of waiting.
    signInStoppedReason = null;
    tokenExpiresAt = null;
    tokenRefreshPromise = null;
    // When a sign-in last succeeded.
    lastSignInAt = null;
    // Set while sign-in fails: 'rejected' when Leviton refused the email and
    // password, 'unavailable' for any other failure. Only the retry timer signs
    // in then. Requests keep using the current token until it expires, and
    // Leviton accepts or refuses each one.
    signInFailure = null;
    signInRetryMs = SIGN_IN_RETRY_MIN_MS;
    signInRetryTimer = null;
    // Devices (by id), and accounts and residences (such as `residence:<id>`),
    // that Leviton refused even with a freshly issued token. A refusal for one of
    // them does not start another sign-in.
    refusedResources = new Set();
    // True while startup (discovery) is running, so two timers cannot run it at once.
    isInitializing = false;
    // Set when discovery is refused (401/403) after a successful sign-in, so that
    // sign-in alone does not clear the auth-failed signal at each retry.
    isAccountAccessRefused = false;
    // Retries of a startup that loaded only part of the account.
    rediscoveryTimer = null;
    rediscoveryAttempt = 0;
    /** Devices the current WebSocket is subscribed to. */
    subscribedDevices = [];
    // Set once the account has loaded in this run. Until then, whether Leviton
    // refuses the account is unknown, so a sign-in that works does not clear
    // auth-failed: that would resolve a page the previous run left open.
    hasLoadedAccount = false;
    // WebSocket connection
    webSocket = null;
    // Polling
    pollingInterval = null;
    isPolling = false;
    isResyncPending = false;
    residenceId = null;
    /** Residences found by the last discovery. A poll reads each one's device list once. */
    pollResidenceIds = [];
    /** The residence whose list each device was last seen in. */
    deviceResidence = new Map();
    /** Polls in a row in which each residence's device list could not be read. */
    residenceListFailures = new Map();
    /** Those of them that Leviton refuses, or does not know (404). */
    refusedLists = new Set();
    /** True when a residence is only shared with the user, so its devices are in no list. */
    hasSharedResidence = false;
    /**
     * Each listed device's record from the discovery in progress, with the time
     * its list was requested. Setup uses it instead of reading each device.
     */
    discoveredStates = new Map();
    /**
     * When Leviton last reported each part of a device's state in this run, by
     * device id. A status read or a confirmed write counts from when it was sent.
     * HomeKit reads a part that is not here, or that has become too old, as No
     * Response (see {@link isStateCurrent}).
     */
    stateReports = new Map();
    /** When a device was first missing from its residence's list, until something reports it again. */
    unlistedSince = new Map();
    /**
     * Numbers for the accounts and residences that the log names, in the order
     * they were first seen. Their ids identify the user, so they are not logged.
     */
    logNumbers = { account: new Map(), residence: new Map() };
    // Startup retry
    initRetryTimer = null;
    initAttempt = 0;
    isShuttingDown = false;
    // Optional cloud-connectivity status sensor
    connectivityService = null;
    isCloudOnline = true;
    // Runs once, a reachability window after launch, so a restored sensor reports
    // an outage that was already there when Homebridge started.
    connectivityStartupTimer = null;
    // Optional homebridge-pagerduty signals (off unless pagerdutySignals is true)
    signals = null;
    hasLoggedPagerDutySupport = false;
    // Track HomeKit writes (running, and finish time) to avoid logging them as "external"
    recentHomeKitCommands = new Map();
    // Devices whose switch reported a change of its own (a paddle press, its
    // timer) since the last HomeKit write to them started.
    switchActedSinceWrite = new Set();
    inFlightHomeKitWrites = new Map();
    // HomeKit writes waiting out WRITE_COALESCE_MS, keyed by device id
    pendingWrites = new Map();
    // Generation of the latest HomeKit write per device. An older write's retries
    // stop once a newer generation starts, so they cannot undo it.
    writeGeneration = new Map();
    // AbortController for the in-flight write per device, so a newer command can
    // cancel it instead of waiting for the budget.
    activeWriteAbort = new Map();
    // The latest started write per device id, until it finishes
    runningWrites = new Map();
    // When a write per device last started or finished, so a write soon after
    // another one is not ended by the earlier write's echo.
    lastWriteActivity = new Map();
    // What the in-flight write per device sends, so a newer write can carry it on.
    activeWriteStates = new Map();
    // What a failed write asked for, per device, until the re-read after it.
    failedWriteTargets = new Map();
    // One re-read per device just after the trust window ends, when a read was dropped.
    trustExpiryReads = new Map();
    // Pending re-reads after failed writes, keyed by device id
    writeRecheckTimers = new Map();
    // Latest trusted state per device (from a WebSocket update or a confirmed
    // HomeKit write). `at` is when the last one came, whatever it said. A status
    // read that disagrees with a value inside that value's PUSH_TRUST_WINDOW_MS is
    // dropped as stale.
    lastPushes = new Map();
    // How long the last switch report took, by Leviton's clock and this one. A
    // report that took longer is that much late, also when the clocks differ.
    lastSwitchDeliveryMs = null;
    lastPollCycleStartedAt = 0;
    // When the last status read that was applied to each device was sent.
    lastReadAt = new Map();
    // When a poll last read each device that is in no list, answered or not.
    lastSingleReadAt = new Map();
    // How often in a row Leviton refused to read each of them.
    refusedSingleReads = new Map();
    // The one more poll after the last reconnect (see RECONNECT_REREAD_MS), and
    // when it is due. A read sent before then does not count for the time since.
    reconnectRereadTimer = null;
    rereadDueAt = 0;
    // Cached accessories kept although an incomplete discovery did not list them,
    // and those Leviton then refused, which are no longer polled this run.
    unconfirmedDeviceIds = new Set();
    unpolledDeviceIds = new Set();
    // Latest cloud command seen per device, so the switch's follow-up report gets its label
    lastCloudCommands = new Map();
    // Opt-in diagnostics subsystem (off unless diagnosticsInterval > 0)
    diagnostics;
    diagnosticsTimer = null;
    lastDiagnosticsHealth = null;
    lastTokenRefreshAt = null;
    lastCloudDeviceCount = 0;
    lastStatelessCount = 0;
    lastExcludedCount = 0;
    wsHasDisconnected = false;
    discoveryComplete = false;
    wsPushConnected = false;
    // When the current WebSocket became ready; null while none is. Unlike
    // wsPushConnected, it is null during a deliberate reconnect too.
    pushReadyAt = null;
    lastRestReachabilityAt = null;
    // When the WebSocket last received something, set when it drops or is replaced.
    lastPushContactAt = null;
    constructor(homebridgeLog, config, api) {
        this.config = config;
        this.api = api;
        // Setup logging with optional structured JSON output
        this.log = (0, logger_1.createStructuredLogger)(homebridgeLog, {
            structured: config?.structuredLogs || false,
            level: config?.loglevel || 'info',
        });
        // Diagnostics collector is created before the client so the client's metrics
        // hook can feed it. Counters always accumulate (cheap, in-memory); reports
        // are only emitted when diagnosticsInterval > 0.
        this.diagnostics = new collector_1.DiagnosticsCollector({
            pluginVersion: PLUGIN_VERSION,
            config: config ?? {},
        });
        // Setup API client. Each platform instance owns its own client (and thus its
        // own circuit breaker, rate limiter, and cache) so multiple configured
        // accounts don't share resilience state and trip each other.
        this.client = new client_1.LevitonApiClient({
            timeout: config?.connectionTimeout || 10000,
            logger: {
                debug: (msg) => this.log.debug(msg),
                info: (msg) => this.log.info(msg),
                warn: (msg) => this.log.warn(msg),
            },
            metrics: sample => this.diagnostics.apiRequest(sample.durationMs, sample.ok, sample.networked),
            onCircuitOpen: () => this.diagnostics.breakerTrip(),
        });
        // Older versions saved device states to this file. HomeKit's own accessory
        // cache keeps the last state, so the file is no longer written; remove it.
        removeLegacyStateFile(api, message => this.log.debug(message));
        // Validate configuration
        if (!this.validateConfig()) {
            this.signInStoppedReason = 'the plugin configuration is invalid; see the Homebridge log';
            return;
        }
        if (this.config.pagerdutySignals === true) {
            this.signals = (0, leviton_signals_1.createLevitonSignals)({
                plugin: PLUGIN_NAME,
                storagePath: api.user.storagePath(),
                log: { warn: (msg) => this.log.warn(msg) },
            });
        }
        // Initialize on Homebridge launch. Homebridge ignores what the listener
        // returns; the promise never rejects, and test doubles wait on it.
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        api.on('didFinishLaunching', async () => {
            try {
                this.signals?.start();
                this.watchConnectivityFromLaunch();
                await this.initialize();
                if (this.discoveryComplete) {
                    this.startDiagnostics();
                }
            }
            catch (err) {
                // initialize() handles its own failures; this keeps anything else
                // from becoming an unhandled rejection that stops Homebridge.
                this.log.error(`Startup failed: ${(0, sanitizers_1.sanitizeError)(err)}`);
            }
        });
        // Cleanup on shutdown
        api.on('shutdown', () => {
            this.isShuttingDown = true;
            this.cleanup();
            this.signals?.close();
        });
    }
    /**
     * Validates plugin configuration using comprehensive schema validation
     */
    validateConfig() {
        if (!this.config) {
            this.log.error(`No config for ${PLUGIN_NAME} defined.`);
            return false;
        }
        try {
            this.config = (0, validators_1.validateConfig)(this.config);
            return true;
        }
        catch (err) {
            if (err instanceof errors_1.ConfigurationError) {
                this.log.error(`Configuration error: ${err.message}`);
                if (err.details && err.details.length > 0) {
                    err.details.forEach((detail) => this.log.error(`  - ${detail}`));
                }
            }
            else {
                this.log.error(`Invalid configuration: ${(0, sanitizers_1.sanitizeError)(err)}`);
            }
            return false;
        }
    }
    /**
     * Initializes the platform, retrying on transient failures so a temporary
     * outage at startup doesn't leave the plugin permanently inert.
     */
    async initialize() {
        if (this.isInitializing) {
            return;
        }
        this.isInitializing = true;
        try {
            await this.discoverAndSetup();
            this.initAttempt = 0;
        }
        catch (error) {
            // An invalid configuration will not fix itself.
            if (error instanceof errors_1.ConfigurationError) {
                this.log.error(`Initialization failed, not trying again: ${(0, sanitizers_1.sanitizeError)(error)}`);
                if (!this.currentLoginResponse) {
                    this.signInStoppedReason = 'the plugin configuration is invalid; see the Homebridge log';
                    this.answerSignInWaiters(new Error(this.signInStoppedReason));
                }
                return;
            }
            // A failed sign-in is retried on its own schedule (see
            // enterSignInFailed), which runs startup again once sign-in works.
            if (this.signInFailure !== null) {
                this.scheduleSignInRetry();
                return;
            }
            // A 401 or 403 after a successful sign-in pages, and startup is retried
            // like any other failure.
            if (error instanceof errors_1.AuthenticationError) {
                this.isAccountAccessRefused = true;
                this.signals?.recordSignInResult(true);
            }
            this.initAttempt++;
            // Retry indefinitely with capped exponential backoff. A home plugin runs
            // unattended, so a long Leviton/network outage must never leave it
            // permanently inert; it should recover on its own once the cloud returns.
            const delay = Math.min(INITIAL_INIT_RETRY_MS * Math.pow(2, this.initAttempt - 1), MAX_INIT_RETRY_MS);
            this.log.warn(`Initialization failed (attempt ${this.initAttempt}): ${(0, sanitizers_1.sanitizeError)(error)}. Trying again in ${Math.round(delay / 1000)} seconds.`);
            this.scheduleInitializeRetry(delay);
        }
        finally {
            this.isInitializing = false;
        }
    }
    /**
     * Logs once that signals are on, before the first request, so the line
     * still appears when sign-in fails. Discovery retries must not repeat it.
     */
    logPagerDutySupport() {
        if (this.signals === null || this.hasLoggedPagerDutySupport) {
            return;
        }
        this.hasLoggedPagerDutySupport = true;
        this.log.info(`homebridge-pagerduty support is enabled (${leviton_signals_1.SIGNAL_CLOUD_OFFLINE}, ${leviton_signals_1.SIGNAL_AUTH_FAILED})`);
    }
    /**
     * Schedules a delayed re-initialization attempt unless the platform is
     * shutting down. Only one retry is ever queued at a time.
     */
    scheduleInitializeRetry(delayMs) {
        if (this.isShuttingDown || this.initRetryTimer) {
            return;
        }
        this.initRetryTimer = setTimeout(() => {
            this.initRetryTimer = null;
            void this.initialize();
        }, delayMs);
    }
    /**
     * Schedules another discovery after one that loaded only part of the account
     * (or no devices at all). Without it, the devices of a residence that failed
     * once would have no live updates, or not be in HomeKit, until a restart.
     * Only one is ever queued at a time.
     */
    scheduleRediscovery(reason = 'Part of your My Leviton account did not load') {
        if (this.isShuttingDown || this.rediscoveryTimer) {
            return;
        }
        const delay = Math.min(INITIAL_INIT_RETRY_MS * Math.pow(2, this.rediscoveryAttempt), MAX_INIT_RETRY_MS);
        const message = `${reason}: trying again in ${Math.round(delay / 1000)} seconds`;
        if (this.rediscoveryAttempt === 0) {
            this.log.info(message);
        }
        else {
            this.log.debug(message);
        }
        this.rediscoveryAttempt++;
        this.rediscoveryTimer = setTimeout(() => {
            this.rediscoveryTimer = null;
            void this.rediscover();
        }, delay);
    }
    /** Runs discovery again while the platform keeps working with what it has. */
    async rediscover() {
        try {
            await this.discoverAndSetup(true);
        }
        catch (err) {
            this.log.debug(`Could not load the rest of the My Leviton account: ${(0, sanitizers_1.sanitizeError)(err)}`);
            this.scheduleRediscovery();
        }
    }
    /**
     * Performs device discovery and accessory setup. Throws on failure so the
     * caller can decide whether to retry.
     *
     * @param isRetry True when an earlier discovery already set up part of the
     *   account. It uses the current session, and logs only what is new.
     */
    async discoverAndSetup(isRetry = false) {
        const logStep = (message) => isRetry ? this.log.debug(message) : this.log.info(message);
        logStep('Starting My Leviton Decora Smart platform...');
        this.logPagerDutySupport();
        try {
            // Clean up any duplicate cache entries before processing
            // This is defensive - duplicates can occur due to race conditions in older versions
            this.deduplicateAccessories();
            const { devices, residenceId, isComplete, incompleteReasons, hasFailedRequest } = await this.discoverDevices(isRetry);
            this.unconfirmedDeviceIds.clear();
            if (!isRetry) {
                this.unpolledDeviceIds.clear();
            }
            this.residenceId = residenceId;
            // Discovery succeeded — we just reached the cloud. Set up the optional
            // connectivity sensor and mark it online before processing devices.
            this.setupConnectivitySensor();
            this.lastRestReachabilityAt = Date.now();
            this.recomputeCloudConnectivity(true);
            if (devices.length === 0) {
                if (isRetry) {
                    this.log.debug('Still no devices in your My Leviton account');
                }
                else {
                    this.log.error('No devices found in your My Leviton account');
                }
                // Cached accessories still get their HomeKit handlers and are kept: an
                // empty answer is never taken as proof that every device is gone.
                const reasons = incompleteReasons.length > 0 ? incompleteReasons : ['Leviton listed no devices for your account'];
                await this.handleUnlistedAccessories(devices, false, reasons, isRetry);
                this.discoveryComplete = true;
                this.startDiagnostics();
                this.startPolling();
                this.scheduleRediscovery('Leviton listed no devices');
                return;
            }
            // Get exclusion lists
            const excludedModels = (this.config.excludedModels || []).map(m => m.toUpperCase());
            const excludedSerials = (this.config.excludedSerials || []).map(s => s.toUpperCase());
            const listedSerials = new Set(devices.map(device => normalizeSerial(device.serial)));
            let newDevices = 0;
            let excludedCount = 0;
            let statelessCount = 0;
            let cachedCount = 0;
            for (const device of devices) {
                if (this.isDeviceExcluded(device, excludedModels, excludedSerials)) {
                    const existingAccessory = this.findAccessoryByDevice(device, listedSerials);
                    if (existingAccessory) {
                        this.removeCachedAccessory(existingAccessory);
                    }
                    excludedCount++;
                    continue;
                }
                // Button controllers have no on/off or level to show. Older versions
                // registered them as empty accessories, which HomeKit shows as "Not
                // Supported", so drop any such cached accessory.
                if ((0, device_models_1.isStatelessControllerModel)(device.model)) {
                    const existingAccessory = this.findAccessoryByDevice(device, listedSerials);
                    if (existingAccessory) {
                        this.removeCachedAccessory(existingAccessory);
                    }
                    statelessCount++;
                    continue;
                }
                // Check if we have a cached accessory for this device
                const existingAccessory = this.findAccessoryByDevice(device, listedSerials);
                if (existingAccessory) {
                    // Update cached accessory with fresh device data
                    existingAccessory.context.device = cacheableDevice(device);
                    if (existingAccessory.context.missingSince !== undefined) {
                        delete existingAccessory.context.missingSince;
                        this.log.info(`${existingAccessory.displayName} is back in your My Leviton account`);
                    }
                    // Scrub any auth token persisted by older versions. The token is never
                    // read from context (requests use the in-memory login response), and
                    // persisting it leaks a live credential into the on-disk accessory cache.
                    delete existingAccessory.context.token;
                    this.syncAccessoryMetadata(existingAccessory, device);
                    // Persist the updated context to cache file
                    this.api.updatePlatformAccessories([existingAccessory]);
                    // Setup service handlers (deferred from configureAccessory)
                    await this.setupService(existingAccessory);
                    this.unpolledDeviceIds.delete(String(device.id));
                    cachedCount++;
                }
                else {
                    // New device - create accessory
                    await this.addAccessory(device);
                    newDevices++;
                }
            }
            const removedCount = await this.handleUnlistedAccessories(devices, isComplete, incompleteReasons, isRetry);
            this.lastCloudDeviceCount = devices.length;
            this.lastStatelessCount = statelessCount;
            this.lastExcludedCount = excludedCount;
            const controllableCount = devices.length - excludedCount - statelessCount;
            const removedText = removedCount > 0 ? `, ${removedCount} removed` : '';
            const summary = `Found ${devices.length} Leviton devices: ${controllableCount} controllable (${cachedCount} cached, ${newDevices} new), ${statelessCount} stateless skipped, ${excludedCount} excluded by config${removedText}`;
            // A retry that is still missing the same part of the account has no news.
            if (isRetry && hasFailedRequest && newDevices === 0) {
                this.log.debug(summary);
            }
            else {
                this.log.info(summary);
            }
            // Start polling
            this.startPolling();
            this.discoveryComplete = true;
            this.lastRestReachabilityAt = Date.now();
            this.startDiagnostics();
            logStep('Platform ready');
            if (hasFailedRequest) {
                this.scheduleRediscovery();
            }
            else {
                this.rediscoveryAttempt = 0;
            }
        }
        finally {
            // Later setups (and polls) read Leviton, not this discovery's records.
            this.discoveredStates.clear();
        }
    }
    /**
     * The number the log uses for an account or residence, from 1 in the order
     * they were first seen.
     */
    logNumber(kind, id) {
        const numbers = this.logNumbers[kind];
        const key = String(id);
        const known = numbers.get(key);
        if (known !== undefined) {
            return known;
        }
        const next = numbers.size + 1;
        numbers.set(key, next);
        return next;
    }
    /**
     * Discovers devices from Leviton API
     *
     * @param isRetry True after an earlier discovery that loaded only part of
     *   the account: it uses the current session, and what it cannot load now
     *   but the earlier one did stays polled and subscribed.
     */
    async discoverDevices(isRetry = false) {
        const debugLog = (msg) => this.log.debug(msg);
        const logStep = (msg) => isRetry ? this.log.debug(msg) : this.log.info(msg);
        // A retry fails for the same reason again and again: the log says it once.
        const warn = (msg) => isRetry ? this.log.debug(msg) : this.log.warn(msg);
        // Login
        logStep('Connecting to My Leviton...');
        const loginResponse = isRetry ? await this.currentSession() : await this.signIn(debugLog);
        // Usable from here on: writes to cached accessories can go through even if
        // the rest of discovery fails and is retried.
        if (!isRetry) {
            this.setLoginResponse(loginResponse);
        }
        const personId = loginResponse.userId;
        logStep('Authentication successful');
        // Get residential permissions — iterate all accounts/residences and merge devices.
        logStep('Loading residence information...');
        const permissions = await this.withTokenRetry(token => this.client.getResidentialPermissions(personId, token, debugLog), `person:${personId}`);
        if (this.isAccountAccessRefused || !this.hasLoadedAccount) {
            this.isAccountAccessRefused = false;
            this.hasLoadedAccount = true;
            this.signals?.recordSignInResult(false);
        }
        if (!permissions.length) {
            throw new Error('No residential permissions found');
        }
        logStep('Discovering devices...');
        const deviceById = new Map();
        let residenceId = '';
        // Why a device missing from this discovery might only be missing from
        // Leviton's answer. Empty means every account and residence answered with
        // a usable, non-empty list, which is the only time a missing device counts
        // toward removing its accessory.
        const incomplete = [];
        let hasFailedRequest = false;
        let hasSharedResidence = false;
        const residenceIds = new Set();
        for (const permission of permissions) {
            const accountId = permission.residentialAccountId;
            if (!accountId) {
                // A permission on a single shared residence has no account, and its
                // devices are not read. One of them may have a cached accessory from
                // when the person had the whole account, so a device missing from the
                // other lists is not proof that it is gone. A permission that names
                // nothing at all is a malformed answer.
                if (permission.residenceId) {
                    hasSharedResidence = true;
                }
                else {
                    incomplete.push('a residential permission named no account or residence');
                }
                continue;
            }
            // The account's number, not its id, which identifies the user.
            const accountName = `account ${this.logNumber('account', accountId)}`;
            const accountResource = `account:${accountId}`;
            let account;
            try {
                account = await this.withTokenRetry(token => this.client.getResidentialAccount(accountId, token, debugLog), accountResource);
            }
            catch (err) {
                hasFailedRequest ||= this.isWorthRetrying(err, accountResource);
                incomplete.push(`residential ${accountName} did not load`);
                warn(`Failed to load residential ${accountName}: ${(0, sanitizers_1.sanitizeError)(err)}`);
                continue;
            }
            if (!account.id) {
                incomplete.push(`Leviton's answer for residential ${accountName} had no account id`);
                continue;
            }
            const accountResidences = new Set();
            if (account.primaryResidenceId) {
                accountResidences.add(String(account.primaryResidenceId));
            }
            const residencesResource = `residences:${accountId}`;
            try {
                const residences = await this.withTokenRetry(token => this.client.getResidences(account.id, token, debugLog), residencesResource);
                if (!Array.isArray(residences)) {
                    hasFailedRequest = true;
                    incomplete.push(`the residence list for ${accountName} was not a list`);
                }
                else if (residences.length === 0) {
                    incomplete.push(`the residence list for ${accountName} was empty`);
                }
                else {
                    const listed = new Set();
                    for (const residence of residences) {
                        if (residence?.id) {
                            listed.add(String(residence.id));
                        }
                        else {
                            incomplete.push(`the residence list for ${accountName} had an entry with no id`);
                        }
                    }
                    if (account.primaryResidenceId && !listed.has(String(account.primaryResidenceId))) {
                        incomplete.push(`the residence list for ${accountName} left out its primary residence`);
                    }
                    for (const id of listed) {
                        accountResidences.add(id);
                    }
                }
            }
            catch (err) {
                hasFailedRequest ||= this.isWorthRetrying(err, residencesResource);
                incomplete.push(`the residence list for ${accountName} did not load`);
                warn(`Could not list all residences for ${accountName}: ${(0, sanitizers_1.sanitizeError)(err)}`);
            }
            if (accountResidences.size === 0) {
                incomplete.push(`${accountName} has no residences`);
                warn(`No residences found for ${accountName}: skipping it`);
                continue;
            }
            for (const id of accountResidences) {
                residenceIds.add(id);
            }
        }
        this.hasSharedResidence = hasSharedResidence;
        if (hasSharedResidence) {
            incomplete.push('a residence is shared with you directly, which the plugin does not read');
        }
        this.discoveredStates.clear();
        const deviceResidence = new Map();
        const listedResidenceIds = new Set();
        for (const rid of residenceIds) {
            const residenceName = `residence ${this.logNumber('residence', rid)}`;
            const residenceResource = `residence:${rid}`;
            try {
                const requestedAt = Date.now();
                const residenceDevices = await this.withTokenRetry(token => this.client.getDevices(rid, token, debugLog), residenceResource);
                if (!Array.isArray(residenceDevices)) {
                    hasFailedRequest = true;
                    incomplete.push(`the device list for ${residenceName} was not a list`);
                    continue;
                }
                if (residenceDevices.length === 0) {
                    incomplete.push(`${residenceName} has no devices in My Leviton (if you no longer use it, delete it in the My Leviton app)`);
                }
                else {
                    listedResidenceIds.add(rid);
                }
                for (const device of residenceDevices) {
                    // A deleted device can still be listed; it is treated as gone.
                    if (device?.deleted === true) {
                        continue;
                    }
                    // A serial that is only spaces counts as missing: the accessory's
                    // identity comes from it, so a blank one would look like a new device.
                    if (!device?.id || !normalizeSerial(device.serial)) {
                        incomplete.push(`${residenceName} listed a device with no id or serial`);
                        continue;
                    }
                    deviceById.set(String(device.id), device);
                    deviceResidence.set(String(device.id), rid);
                    this.discoveredStates.set(String(device.id), { raw: device, requestedAt });
                }
                if (!residenceId) {
                    residenceId = rid;
                }
            }
            catch (err) {
                hasFailedRequest ||= this.isWorthRetrying(err, residenceResource);
                incomplete.push(`the device list for ${residenceName} did not load`);
                warn(`Failed to load devices for ${residenceName}: ${(0, sanitizers_1.sanitizeError)(err)}`);
            }
        }
        for (const reason of incomplete) {
            this.log.debug(`Discovery incomplete: ${reason}`);
        }
        const devices = Array.from(deviceById.values());
        if (!residenceId && deviceById.size === 0) {
            throw new Error(hasSharedResidence && residenceIds.size === 0
                ? 'Every residence is shared with you directly, which the plugin does not read'
                : 'No valid residence found in residential permissions');
        }
        // Subscribe only to controllable, non-excluded devices (skip stateless controllers).
        const excludedModels = (this.config.excludedModels || []).map(m => m.toUpperCase());
        const excludedSerials = (this.config.excludedSerials || []).map(s => s.toUpperCase());
        const wsDevices = devices.filter(d => !this.isDeviceExcluded(d, excludedModels, excludedSerials) && !(0, device_models_1.isStatelessControllerModel)(d.model));
        if (isRetry && incomplete.length > 0) {
            // This try can miss a residence that an earlier one read. Its devices stay
            // polled and subscribed.
            for (const rid of this.pollResidenceIds) {
                residenceIds.add(rid);
            }
            for (const device of this.subscribedDevices) {
                const rid = this.deviceResidence.get(String(device.id));
                if (rid !== undefined && !listedResidenceIds.has(rid) && !deviceById.has(String(device.id))) {
                    wsDevices.push(device);
                }
            }
            for (const [id, rid] of this.deviceResidence) {
                if (!deviceResidence.has(id)) {
                    deviceResidence.set(id, rid);
                }
            }
        }
        this.pollResidenceIds = Array.from(residenceIds);
        this.deviceResidence = deviceResidence;
        const result = { devices, residenceId, isComplete: incomplete.length === 0, incompleteReasons: incomplete, hasFailedRequest };
        // A retry that found no other devices leaves the live socket alone.
        if (isRetry && this.webSocket && sameDeviceIds(this.subscribedDevices, wsDevices)) {
            return result;
        }
        // Setup WebSocket for real-time updates. Close any socket left over from a
        // previous (failed) initialization attempt before creating a new one.
        if (this.webSocket) {
            this.notePushInterrupted();
            this.webSocket.close();
            this.webSocket = null;
        }
        // Homebridge may have shut down while discovery waited on Leviton; a
        // socket opened now would outlive it.
        if (this.isShuttingDown) {
            return result;
        }
        this.subscribedDevices = wsDevices;
        try {
            this.webSocket = (0, websocket_1.createWebSocket)(
            // A refused token was replaced during discovery.
            this.currentLoginResponse ?? loginResponse, wsDevices, this.handleWebSocketUpdate.bind(this), {
                debug: (msg) => this.log.debug(msg),
                info: (msg) => this.log.info(msg),
                warn: (msg) => this.log.warn(msg),
                error: (msg) => this.log.error(msg),
            }, {
                ...(this.config.connectionTimeout ? { connectionTimeout: this.config.connectionTimeout } : {}),
                // Surface real-time push connectivity on the optional status sensor and
                // feed reconnect counts into diagnostics.
                onConnectionChange: (connected) => this.handleWsConnectionChange(connected),
                // Leviton goes silent on a token it no longer accepts.
                onTokenRejected: () => this.handleWsTokenRejected(),
            });
        }
        catch (err) {
            this.log.warn(`WebSocket unavailable: ${(0, sanitizers_1.sanitizeError)(err)}`);
        }
        return result;
    }
    /**
     * True for a failed discovery request that can work later: no answer, a server
     * error, too many requests or an answer that cannot be read. A 404, or a 401
     * or 403 that a new token did not change, is Leviton's answer about that
     * account or residence, and stays the same.
     */
    isWorthRetrying(error, resource) {
        if (error instanceof errors_1.AuthenticationError) {
            return !this.refusedResources.has(resource);
        }
        if (!(error instanceof errors_1.LevitonError) || error.httpStatus === undefined) {
            return true;
        }
        return error.httpStatus >= 500 || error.httpStatus === 429;
    }
    /**
     * Records the latest known state of a device (from a WebSocket update or a
     * confirmed HomeKit write). For {@link PUSH_TRUST_WINDOW_MS} afterwards, a
     * status read that disagrees with it is treated as stale. A value keeps its own
     * time: an update without it, such as motion, does not make it newer.
     */
    recordTrustedState(deviceId, state) {
        const now = Date.now();
        const previous = this.lastPushes.get(deviceId);
        this.lastPushes.set(deviceId, {
            at: now,
            power: state.power === undefined ? previous?.power : { value: state.power, at: now },
            brightness: state.brightness === undefined ? previous?.brightness : { value: state.brightness, at: now },
        });
    }
    /** The power and level of a device that were still trusted at `time`. */
    trustedStateAt(deviceId, time) {
        const push = this.lastPushes.get(String(deviceId));
        const ifTrusted = (entry) => entry !== undefined && time - entry.at <= PUSH_TRUST_WINDOW_MS ? entry : undefined;
        return { power: ifTrusted(push?.power), brightness: ifTrusted(push?.brightness) };
    }
    /**
     * Handles WebSocket update messages
     */
    handleWebSocketUpdate(payload) {
        if (!payload?.id) {
            this.log.warn('Received invalid WebSocket payload');
            return;
        }
        const deviceId = String(payload.id);
        const receivedAt = Date.now();
        this.recordTrustedState(deviceId, payload);
        const elapsed = payload.lastUpdated === undefined ? undefined : receivedAt - payload.lastUpdated;
        const delivery = elapsed !== undefined && elapsed >= 0 && elapsed <= MAX_DELIVERY_MS ? elapsed : undefined;
        const lateBy = delivery === undefined || this.lastSwitchDeliveryMs === null ? 0 : Math.max(0, delivery - this.lastSwitchDeliveryMs);
        this.runningWrites.get(deviceId)?.onReport?.(payload, receivedAt, receivedAt - lateBy);
        if (delivery !== undefined && payload.sender === 'switch') {
            this.lastSwitchDeliveryMs = delivery;
        }
        const source = this.classifyPush(deviceId, payload, receivedAt);
        const timing = delivery === undefined ? undefined : `Delivery: ${delivery}ms`;
        // A change the switch made itself is a real change even right after a
        // HomeKit write. The switch's reports after it describe the switch, not the
        // write, until the next HomeKit write starts.
        const switchOwnChange = isSwitchOwnChange(payload);
        if (switchOwnChange) {
            this.switchActedSinceWrite.add(deviceId);
            // A read that still shows what a failed write asked for is now out of date.
            this.failedWriteTargets.delete(deviceId);
        }
        this.applyDeviceUpdate(payload, { source, timing, switchOwnChange });
    }
    /**
     * Works out where a WebSocket update came from. A cloud message is a command:
     * from an API client when it has a client_id, otherwise from Leviton (app,
     * web, scenes). A switch message is labeled by its chgReason, except that a
     * confirmation of a cloud command just before it gets that command's label.
     */
    classifyPush(deviceId, payload, receivedAt) {
        if (payload.sender === 'cloud') {
            const source = payload.hasClientId ? 'otherApiClient' : 'leviton';
            // The echo of a HomeKit write is not a cloud command; recording it would
            // label a paddle press just after the echo as that command.
            if (!this.hasRecentHomeKitCommand(deviceId)) {
                this.lastCloudCommands.set(deviceId, { at: receivedAt, source, power: payload.power });
            }
            return source;
        }
        if (payload.sender !== 'switch') {
            return 'levitonOrSwitch';
        }
        const reason = payload.changeReason;
        if (reason === undefined || reason === CHANGE_REASON_COMMAND) {
            const command = this.lastCloudCommands.get(deviceId);
            const confirmsCommand = command !== undefined &&
                receivedAt - command.at <= CLOUD_COMMAND_FOLLOW_UP_MS &&
                (payload.power === undefined || payload.power === command.power);
            if (confirmsCommand) {
                return command.source;
            }
        }
        return reason === undefined ? 'atSwitch' : SWITCH_REASON_SOURCES[reason] ?? 'atSwitch';
    }
    /** Text inside the parentheses after a change, such as `At switch | Delivery: 40ms`. */
    describeChange(origin) {
        const label = CHANGE_SOURCE_LABELS[origin.source];
        return origin.timing ? `${label} | ${origin.timing}` : label;
    }
    /**
     * Applies a device state report (WebSocket push or status read) to HomeKit
     *
     * @param reportedAt When a status read was sent; a WebSocket update counts from now.
     */
    applyDeviceUpdate(payload, origin, reportedAt = Date.now()) {
        const accessory = this.accessories.find(acc => String(acc.context?.device?.id) === String(payload.id));
        if (!accessory) {
            this.log.debug(`No accessory found for device ID: ${payload.id}`);
            return;
        }
        const { id, power, brightness, occupancy, motion } = payload;
        const device = accessory.context?.device;
        // What this update changed, for the one log line about it
        let powerChange;
        let levelChange;
        // Get service
        const fanService = accessory.getService(hap.Service.Fan);
        const lightService = accessory.getService(hap.Service.Lightbulb);
        const switchService = accessory.getService(hap.Service.Switch);
        const outletService = accessory.getService(hap.Service.Outlet);
        const primaryService = fanService || lightService || switchService || outletService;
        if (!primaryService) {
            this.log.warn(`No service found for accessory: ${accessory.displayName}`);
            return;
        }
        this.noteStateReport(id, payload, reportedAt);
        // Get current state before updating
        const currentPower = primaryService.getCharacteristic(hap.Characteristic.On).value;
        const currentPowerState = currentPower ? POWER_ON : POWER_OFF;
        // Update brightness/rotation speed
        if (brightness !== undefined) {
            // Get current brightness for change detection
            let currentBrightness;
            let newBrightness;
            // Clamp to the range each characteristic actually advertises. A device
            // can report a level above its own ceiling, and pushing that through
            // makes HAP reject the value and log it on every WebSocket update.
            if (fanService) {
                // Fans allow 0 rotation speed
                const speedChar = fanService.getCharacteristic(hap.Characteristic.RotationSpeed);
                newBrightness = (0, validators_1.clampLevel)(brightness, speedChar.props?.minValue ?? 0, speedChar.props?.maxValue ?? 100);
                currentBrightness = speedChar.value;
                speedChar.updateValue(newBrightness);
            }
            else if (lightService) {
                // Dimmers have minimum brightness of 1
                const brightnessChar = lightService.getCharacteristic(hap.Characteristic.Brightness);
                newBrightness = (0, validators_1.clampLevel)(brightness, brightnessChar.props?.minValue ?? 1, brightnessChar.props?.maxValue ?? 100);
                currentBrightness = brightnessChar.value;
                brightnessChar.updateValue(newBrightness);
            }
            // No else — switches/outlets don't have brightness, just skip to power update
            if (newBrightness !== undefined && currentBrightness !== undefined && currentBrightness !== newBrightness) {
                levelChange = newBrightness;
            }
        }
        // Update power state
        if (power !== undefined) {
            const newPowerBool = power === POWER_ON;
            primaryService.getCharacteristic(hap.Characteristic.On).updateValue(newPowerBool);
            if (currentPowerState !== power) {
                powerChange = power;
            }
        }
        const changed = powerChange !== undefined || levelChange !== undefined;
        const key = String(id);
        // While a write is running, a report without a reason may be its echo.
        const afterSwitchChange = payload.sender === 'switch' && this.switchActedSinceWrite.has(key) &&
            (this.inFlightHomeKitWrites.get(key) ?? 0) === 0;
        const external = origin.switchOwnChange === true || afterSwitchChange || !this.hasRecentHomeKitCommand(device?.id);
        if (changed && external) {
            this.diagnostics.externalChange(origin.source);
            const text = [powerChange, levelChange === undefined ? undefined : `${levelChange}%`].filter(Boolean).join(' ');
            this.log.info(`${accessory.displayName}: ${text} (${this.describeChange(origin)})`, {
                deviceId: device?.id,
                operation: powerChange === undefined ? 'externalBrightnessUpdate' : 'externalPowerUpdate',
                ...(powerChange === undefined ? {} : { power: powerChange }),
                ...(levelChange === undefined ? {} : { brightness: levelChange }),
                source: origin.source,
            });
        }
        // Update motion sensor
        const motionService = accessory.getService(hap.Service.MotionSensor);
        if (motionService && (occupancy !== undefined || motion !== undefined)) {
            const motionDetected = occupancy === true || motion === true;
            motionService.getCharacteristic(hap.Characteristic.MotionDetected).updateValue(motionDetected);
        }
        // Every status read reports every device, so only reads that changed something are logged
        if (origin.source !== 'pluginPoll' || changed) {
            const via = origin.source === 'pluginPoll' ? 'Poll' : 'WebSocket';
            const state = [power, brightness === undefined ? undefined : `${brightness}%`].filter(Boolean).join(' ');
            this.log.debug(`${via}: ${accessory.displayName} (${id}): ${state || 'no power or level'}`);
        }
        // Invalidate API cache for this device so next getStatus() fetches fresh data
        // This ensures cached API responses don't become stale after real-time updates
        this.client.invalidateDeviceCache(String(payload.id));
    }
    /**
     * Checks if device should be excluded
     */
    isDeviceExcluded(device, excludedModels, excludedSerials) {
        if (!device?.model || !device?.serial) {
            return false;
        }
        return excludedModels.includes(device.model.toUpperCase()) ||
            excludedSerials.includes(device.serial.toUpperCase());
    }
    /**
     * Adds a new accessory
     */
    async addAccessory(device) {
        if (!device?.serial || !device?.name) {
            this.log.error('Invalid device object provided to addAccessory');
            return;
        }
        this.log.info(`Adding device: ${device.name} (${device.model})`);
        const uuid = hap.uuid.generate(UUID_PREFIX + device.serial);
        const accessory = new this.api.platformAccessory(this.getHapDeviceName(device), uuid);
        // Note: the auth token is intentionally NOT stored in context. It's never
        // read back (requests use the in-memory login response) and persisting it
        // would write a live credential to the on-disk accessory cache.
        accessory.context = { device: cacheableDevice(device) };
        this.syncAccessoryMetadata(accessory, device);
        // Setup service
        await this.setupService(accessory);
        // Register with Homebridge
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.accessories.push(accessory);
    }
    /**
     * Creates (or removes) the optional cloud-connectivity status sensor.
     *
     * Exposed as a HomeKit ContactSensor: "contact detected" means the plugin can
     * reach the Leviton cloud, "contact not detected" means it cannot — so users
     * can build automations or notifications on loss of connectivity. The state is
     * driven by the WebSocket connection callback and the polling heartbeat.
     */
    setupConnectivitySensor() {
        const uuid = hap.uuid.generate(CONNECTIVITY_UUID_SEED);
        const existing = this.accessories.find(acc => acc.UUID === uuid);
        // Disabled: remove any previously-created sensor so toggling off takes effect.
        if (!this.config.connectivitySensor) {
            if (existing) {
                this.log.info('Removing connectivity sensor (disabled in config)');
                this.removeCachedAccessory(existing);
            }
            this.connectivityService = null;
            return;
        }
        const name = (0, sanitizers_1.sanitizeHapName)(this.config.connectivitySensorName || DEFAULT_CONNECTIVITY_NAME, DEFAULT_CONNECTIVITY_NAME);
        let accessory = existing;
        if (!accessory) {
            accessory = new this.api.platformAccessory(name, uuid);
            accessory.context = { connectivity: true };
            this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
            this.accessories.push(accessory);
            this.log.info(`Added connectivity sensor: ${name}`);
        }
        else {
            accessory.context = { connectivity: true };
            this.updateAccessoryDisplayName(accessory, name);
        }
        const service = accessory.getService(hap.Service.ContactSensor) ||
            accessory.addService(hap.Service.ContactSensor, name);
        service.setCharacteristic(hap.Characteristic.Name, name);
        service.getCharacteristic(hap.Characteristic.StatusActive).updateValue(true);
        const infoService = accessory.getService(hap.Service.AccessoryInformation);
        if (infoService) {
            infoService
                .setCharacteristic(hap.Characteristic.Name, name)
                .setCharacteristic(hap.Characteristic.Manufacturer, 'homebridge-myleviton')
                .setCharacteristic(hap.Characteristic.Model, 'Cloud Connectivity')
                .setCharacteristic(hap.Characteristic.SerialNumber, CONNECTIVITY_UUID_SEED);
        }
        this.connectivityService = service;
        this.api.updatePlatformAccessories([accessory]);
    }
    /**
     * Makes a sensor restored from the cache report an outage that was already
     * there at launch: discovery, which sets the sensor up, only gets that far
     * once the cloud answers. The cloud has one reachability window to answer
     * first, so a normal restart, or a sign-in that works at the second try, does
     * not open the sensor.
     */
    watchConnectivityFromLaunch() {
        if (!this.connectivityService || this.isShuttingDown) {
            return;
        }
        this.connectivityStartupTimer = setTimeout(() => {
            this.connectivityStartupTimer = null;
            if (!this.isCloudReachable()) {
                this.updateConnectivity(false);
            }
        }, this.reachabilityWindowMs());
    }
    /**
     * Reflects the latest cloud-connectivity state on the status sensor.
     * No-op when the sensor is disabled.
     */
    updateConnectivity(online) {
        if (!this.connectivityService) {
            return;
        }
        const changed = online !== this.isCloudOnline;
        this.isCloudOnline = online;
        this.connectivityService
            .getCharacteristic(hap.Characteristic.ContactSensorState)
            .updateValue(online
            ? hap.Characteristic.ContactSensorState.CONTACT_DETECTED
            : hap.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED);
        this.connectivityService
            .getCharacteristic(hap.Characteristic.StatusFault)
            .updateValue(online
            ? hap.Characteristic.StatusFault.NO_FAULT
            : hap.Characteristic.StatusFault.GENERAL_FAULT);
        if (changed) {
            if (online) {
                this.log.info('Leviton cloud connectivity restored');
            }
            else {
                this.log.warn('Leviton cloud connectivity lost');
            }
        }
    }
    /**
     * Gets a HAP-valid name while keeping the Leviton device name as the source.
     */
    getHapDeviceName(device) {
        return (0, sanitizers_1.sanitizeHapName)(device.name || 'Unknown Device', 'Unknown Device');
    }
    /**
     * Updates an accessory's display name on both the PlatformAccessory wrapper
     * and the underlying HAP Accessory. Homebridge serializes the wrapper field
     * but the HAP Accessory.displayName is what HAP-NodeJS validates at construction
     * during cache deserialization, so both must stay in sync. `updateDisplayName`
     * writes both.
     */
    updateAccessoryDisplayName(accessory, name) {
        accessory.updateDisplayName(name);
    }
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
    normalizeServiceDisplayNames(accessory) {
        const services = accessory.services;
        if (!Array.isArray(services) || services.length === 0) {
            return false;
        }
        let mutated = false;
        const accessoryFallback = (typeof accessory.displayName === 'string' && accessory.displayName) ||
            'Leviton Device';
        for (const service of services) {
            const original = typeof service?.displayName === 'string' ? service.displayName : '';
            if (!original || (0, sanitizers_1.isValidHapName)(original)) {
                continue;
            }
            const sanitized = (0, sanitizers_1.sanitizeHapName)(original, accessoryFallback);
            if (sanitized === original) {
                continue;
            }
            service.displayName = sanitized;
            mutated = true;
            if (typeof service.testCharacteristic === 'function' &&
                service.testCharacteristic(hap.Characteristic.Name)) {
                try {
                    service.setCharacteristic(hap.Characteristic.Name, sanitized);
                }
                catch {
                    // Some services reject Name updates (e.g. read-only on certain HAP versions);
                    // mutating displayName above is what actually affects the cache file.
                }
            }
        }
        return mutated;
    }
    /**
     * Keeps cached Homebridge metadata aligned with the latest Leviton device record.
     * Also normalizes every service's `displayName` field, since that value is what
     * HAP-NodeJS validates during cache deserialization on subsequent restarts.
     */
    syncAccessoryMetadata(accessory, device) {
        const deviceName = this.getHapDeviceName(device);
        this.updateAccessoryDisplayName(accessory, deviceName);
        const infoService = accessory.getService(hap.Service.AccessoryInformation);
        if (infoService) {
            infoService
                .setCharacteristic(hap.Characteristic.Name, deviceName)
                .setCharacteristic(hap.Characteristic.SerialNumber, device.serial || 'Unknown')
                .setCharacteristic(hap.Characteristic.Manufacturer, device.manufacturer || 'Leviton')
                .setCharacteristic(hap.Characteristic.Model, device.model || 'Unknown')
                .setCharacteristic(hap.Characteristic.FirmwareRevision, device.version || 'Unknown');
        }
        this.syncExistingServiceNames(accessory, device);
        this.normalizeServiceDisplayNames(accessory);
    }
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
    configureAccessory(accessory) {
        this.accessories.push(accessory);
        // Homebridge does not catch errors from configureAccessory, and one would
        // stop it from starting, so a cached accessory that cannot be read is logged.
        try {
            const repaired = this.repairCachedContext(accessory);
            this.log.debug(`Configuring cached accessory: ${accessory.displayName}`);
            // Homebridge publishes cached accessories before startup finishes. Without
            // handlers, HAP would answer a HomeKit read with the state from before the
            // restart, and accept a write and send it nowhere.
            this.attachCachedReadHandlers(accessory);
            this.restoreConnectivitySensor(accessory);
            this.attachCachedWriteHandlers(accessory);
            const renamed = this.normalizeCachedAccessoryNames(accessory);
            if (repaired || renamed) {
                this.persistCachedAccessory(accessory);
            }
        }
        catch (err) {
            this.log.warn(`Could not prepare ${accessory.displayName} for HomeKit changes before startup finishes: ${(0, sanitizers_1.sanitizeError)(err)}`);
        }
    }
    /** Rewrites the cache file after a repair. A failure only means it is repaired again at the next start. */
    persistCachedAccessory(accessory) {
        try {
            this.api.updatePlatformAccessories([accessory]);
        }
        catch (err) {
            this.log.warn(`Failed to persist sanitized cache for ${accessory.displayName}: ${(0, sanitizers_1.sanitizeError)(err)}`);
        }
    }
    /**
     * Attaches the read handlers to a cached accessory's existing services. Until
     * Leviton reports the device, Home shows No Response for it, not its state
     * from before the restart. That includes a run in which it never does: the
     * settings are not valid, the password is rejected, the device is gone, or
     * the cache no longer says which device it is.
     */
    attachCachedReadHandlers(accessory) {
        const device = accessory.context.device;
        if ((0, device_models_1.isStatelessControllerModel)(device?.model)) {
            return;
        }
        for (const serviceType of [hap.Service.Fan, hap.Service.Lightbulb, hap.Service.Switch, hap.Service.Outlet]) {
            const service = accessory.getService(serviceType);
            if (!service) {
                continue;
            }
            this.answerReads(service.getCharacteristic(hap.Characteristic.On), device, 'power');
            for (const level of [hap.Characteristic.Brightness, hap.Characteristic.RotationSpeed]) {
                if (this.serviceHasCharacteristic(service, level)) {
                    this.answerReads(service.getCharacteristic(level), device, 'level');
                }
            }
        }
        const motionService = accessory.getService(hap.Service.MotionSensor);
        if (motionService) {
            this.answerReads(motionService.getCharacteristic(hap.Characteristic.MotionDetected), device, 'motion');
        }
    }
    /**
     * Keeps hold of the connectivity sensor from the cache, so it can report an
     * outage before discovery works. With settings that are not valid the plugin
     * never connects, so the sensor says that at once.
     */
    restoreConnectivitySensor(accessory) {
        if (!accessory.context?.connectivity) {
            return;
        }
        this.connectivityService = accessory.getService(hap.Service.ContactSensor) ?? null;
        if (this.signInStoppedReason !== null) {
            this.updateConnectivity(false);
        }
    }
    /**
     * Attaches the On and level handlers to a cached accessory's existing
     * services, so a HomeKit write before discovery reaches Leviton (or fails
     * visibly). setupService replaces them once discovery has run.
     */
    attachCachedWriteHandlers(accessory) {
        const device = accessory.context.device;
        if ((0, device_models_1.isStatelessControllerModel)(device?.model)) {
            return;
        }
        // An excluded device is removed by discovery; until then a write to it
        // fails instead of being sent (no handler at all would report success).
        // The config is not checked yet when it is invalid, so read it with care.
        const excluded = device !== undefined && this.isDeviceExcluded(device, upperCaseStrings(this.config?.excludedModels), upperCaseStrings(this.config?.excludedSerials));
        const refuse = (_value, callback) => {
            callback(new Error(excluded
                ? `${accessory.displayName} is excluded in the plugin settings`
                : `the Homebridge cache does not say which device ${accessory.displayName} is`));
        };
        const target = excluded || !device?.id ? undefined : device;
        for (const serviceType of [hap.Service.Fan, hap.Service.Lightbulb, hap.Service.Switch, hap.Service.Outlet]) {
            const service = accessory.getService(serviceType);
            if (!service) {
                continue;
            }
            const on = service.getCharacteristic(hap.Characteristic.On);
            on.removeAllListeners('set');
            on.on('set', target ? this.createPowerSetter(target) : refuse);
            for (const level of [hap.Characteristic.Brightness, hap.Characteristic.RotationSpeed]) {
                if (this.serviceHasCharacteristic(service, level)) {
                    const characteristic = service.getCharacteristic(level);
                    characteristic.removeAllListeners('set');
                    characteristic.on('set', target ? this.createLevelSetter(target) : refuse);
                }
            }
        }
    }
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
    repairCachedContext(accessory) {
        const saved = accessory.context;
        let changed = false;
        if (!(0, validators_1.isRecord)(saved)) {
            accessory.context = {};
            changed = true;
        }
        const context = accessory.context;
        if ('token' in context) {
            delete context.token;
            changed = true;
        }
        const { device } = context;
        if ((0, validators_1.isRecord)(device)) {
            const kept = cacheableDevice(device);
            const keptFields = new Map(Object.entries(kept));
            if (!Object.entries(device).every(([field, value]) => keptFields.get(field) === value)) {
                context.device = kept;
                changed = true;
            }
        }
        else if ('device' in context) {
            delete context.device;
            changed = true;
        }
        if (!context.device && !context.connectivity && accessory.UUID === hap.uuid.generate(CONNECTIVITY_UUID_SEED)) {
            context.connectivity = true;
            changed = true;
        }
        if (!context.device?.id && !context.connectivity) {
            this.log.warn(`The Homebridge cache no longer says which device ${accessory.displayName} is: Home shows No Response for it until Leviton lists that device`);
        }
        return changed;
    }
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
    normalizeCachedAccessoryNames(accessory) {
        const cachedDevice = accessory.context?.device;
        const sourceName = (typeof accessory.displayName === 'string' && accessory.displayName) ||
            cachedDevice?.name ||
            '';
        if (!sourceName) {
            return false;
        }
        const sanitizedName = (0, sanitizers_1.sanitizeHapName)(sourceName, 'Leviton Device');
        const accessoryNeedsRewrite = !cachedDevice
            ? accessory.displayName !== sanitizedName
            : (cachedDevice.name !== sanitizedName ||
                accessory.displayName !== sanitizedName);
        // Detect service rewrites BEFORE syncAccessoryMetadata, since that path also
        // normalizes services (idempotently) and would mask the bool we need to
        // decide whether the on-disk cache requires a flush.
        const servicesMutated = this.normalizeServiceDisplayNames(accessory);
        if (cachedDevice) {
            cachedDevice.name = sanitizedName;
            this.syncAccessoryMetadata(accessory, cachedDevice);
        }
        else {
            this.updateAccessoryDisplayName(accessory, sanitizedName);
            const infoService = accessory.getService(hap.Service.AccessoryInformation);
            if (infoService) {
                infoService.setCharacteristic(hap.Characteristic.Name, sanitizedName);
            }
        }
        return accessoryNeedsRewrite || servicesMutated;
    }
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
    deduplicateAccessories() {
        const seen = new Set();
        const duplicates = [];
        const unique = [];
        for (const accessory of this.accessories) {
            // Skip accessories without a valid UUID (shouldn't happen, but defensive)
            if (!accessory.UUID) {
                this.log.warn(`Skipping accessory without UUID: ${accessory.displayName}`);
                continue;
            }
            if (seen.has(accessory.UUID)) {
                duplicates.push(accessory);
                this.log.debug(`Duplicate cache entry: ${accessory.displayName} (UUID: ${accessory.UUID})`);
            }
            else {
                seen.add(accessory.UUID);
                unique.push(accessory);
            }
        }
        if (duplicates.length > 0) {
            // Unregister duplicates from Homebridge (removes from cache file)
            this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, duplicates);
            // Update our array to only contain unique accessories
            this.accessories.length = 0;
            this.accessories.push(...unique);
            this.log.info(`Removed ${duplicates.length} duplicate cache entries (${unique.length} unique accessories)`);
        }
        return duplicates.length;
    }
    /**
     * Finds the cached accessory of a device: by serial number (in any case),
     * then by device id, then by UUID.
     */
    findAccessoryByDevice(device, listedSerials = new Set()) {
        const deviceSerial = normalizeSerial(device.serial);
        if (!deviceSerial) {
            return undefined;
        }
        const bySerial = this.accessories.find(acc => normalizeSerial(acc.context?.device?.serial) === deviceSerial);
        if (bySerial) {
            return bySerial;
        }
        // Leviton kept the device's id but changed its serial. Reuse the cached
        // accessory (and so its rooms and scenes) unless its own serial is still
        // listed for another device.
        const byId = this.accessories.find(acc => !acc.context?.connectivity
            && acc.context?.device !== undefined
            && String(acc.context.device.id) === String(device.id)
            && !listedSerials.has(normalizeSerial(acc.context.device.serial)));
        if (byId) {
            return byId;
        }
        // The cache lost the accessory's serial. Its UUID was made from it, and a
        // second accessory with that UUID would never reach HomeKit.
        const uuid = hap.uuid.generate(UUID_PREFIX + device.serial);
        return this.accessories.find(acc => acc.UUID === uuid && !normalizeSerial(acc.context?.device?.serial));
    }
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
    async handleUnlistedAccessories(devices, isComplete, incompleteReasons, isRetry) {
        const unlisted = this.findUnlistedAccessories(devices);
        if (unlisted.length === 0) {
            return 0;
        }
        if (!isComplete) {
            const because = incompleteReasons.length > 0 ? incompleteReasons.join('; ') : 'part of your account did not load';
            const kept = `Kept ${countOf(unlisted.length, 'cached accessory', 'cached accessories')} that ${unlisted.length === 1 ? 'is' : 'are'} not in Leviton's device list, because ${because}.`;
            if (isRetry) {
                this.log.debug(kept);
            }
            else {
                this.log.warn(kept);
            }
            for (const accessory of unlisted) {
                // Any device not already missing probably still exists, so it is
                // polled. Its state is not read one by one here: the list that would
                // have shown it failed, and reading every such device in turn during
                // an outage can hold up startup for minutes. Home shows No Response for
                // it until a poll, or a later discovery, reads it.
                const id = String(accessory.context.device?.id);
                if (accessory.context.missingSince === undefined && !this.unpolledDeviceIds.has(id)) {
                    this.unconfirmedDeviceIds.add(id);
                }
                await this.setupService(accessory, false);
            }
            return 0;
        }
        const now = Date.now();
        const removalOn = this.config.removeMissingDevices !== false;
        const due = [];
        for (const accessory of unlisted) {
            // Leviton no longer has the device, so nothing reports it any more.
            this.stateReports.delete(String(accessory.context.device?.id));
            const missingSince = accessory.context.missingSince;
            // A mark from before this check existed, or far in the future, came from
            // a wrong clock (a Raspberry Pi without a real-time clock can start with
            // the wrong time). Start counting again from now.
            const markIsValid = typeof missingSince === 'number'
                && Number.isFinite(missingSince)
                && missingSince >= MISSING_MARK_EARLIEST
                && missingSince <= now + MISSING_DEVICE_GRACE_MS;
            if (!markIsValid) {
                accessory.context.missingSince = now;
                this.api.updatePlatformAccessories([accessory]);
                this.log.info(removalOn
                    ? `${accessory.displayName} is no longer in your My Leviton account: removed at the first startup after 24 hours.`
                    : `${accessory.displayName} is no longer in your My Leviton account: 'removeMissingDevices' is off. Remove manually.`);
            }
            else if (now - missingSince >= MISSING_DEVICE_GRACE_MS) {
                due.push(accessory);
            }
        }
        let removing = [];
        if (due.length > 0) {
            const names = due.map(accessory => accessory.displayName).join(', ');
            if (!removalOn) {
                this.log.warn(`${due.length} accessories have been missing from your My Leviton account for over 24 hours: ${names}. Remove manually.`);
            }
            else if (due.length > MAX_REMOVALS_PER_DISCOVERY) {
                this.log.warn(`${due.length} accessories have been missing from your My Leviton account for over 24 hours, too many to remove at once: ${names}. Remove manually.`);
            }
            else {
                removing = due;
            }
        }
        for (const accessory of removing) {
            this.log.info(`Removing ${accessory.displayName}: no longer in your My Leviton account`);
            this.removeCachedAccessory(accessory);
        }
        for (const accessory of unlisted) {
            if (!removing.includes(accessory)) {
                await this.setupService(accessory, false);
            }
        }
        return removing.length;
    }
    /**
     * Cached device accessories whose serial is not in `devices`.
     */
    findUnlistedAccessories(devices) {
        const liveSerials = new Set(devices.map(device => normalizeSerial(device.serial)).filter(serial => serial.length > 0));
        return this.accessories.filter((accessory) => {
            // The connectivity sensor is synthesized by the plugin, not discovered.
            if (accessory.context?.connectivity) {
                return false;
            }
            const serial = normalizeSerial(accessory.context?.device?.serial);
            // An accessory with no serial cannot be matched against discovery, so it
            // is left alone rather than deleted on a guess. An accessory matched to a
            // device by id already carries that device's new serial here.
            return serial.length > 0 && !liveSerials.has(serial);
        });
    }
    /**
     * Removes an accessory from Homebridge cache and local tracking
     */
    removeCachedAccessory(accessory) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        const index = this.accessories.indexOf(accessory);
        if (index !== -1) {
            this.accessories.splice(index, 1);
        }
    }
    /**
     * Sets up the appropriate service for a device
     *
     * @param readStatus False for an accessory whose device is missing from the
     *   account: Leviton is not asked, and Home shows No Response for it until
     *   something reports it.
     */
    async setupService(accessory, readStatus = true) {
        const device = accessory.context?.device;
        if (!device) {
            this.log.error(`Missing device in accessory context: ${accessory.displayName}`);
            return;
        }
        const model = device.model || '';
        // Button controllers don't have controllable state - skip them
        if ((0, device_models_1.isStatelessControllerModel)(model)) {
            this.log.debug(`Skipping controller device: ${device.name} (${model})`);
            return;
        }
        // A HomeKit write running or just finished (for example one made during
        // startup) is newer than anything a status read could return.
        if (this.hasRecentHomeKitCommand(device.id)) {
            readStatus = false;
        }
        if (device_models_1.FAN_MODELS.includes(model)) {
            await this.setupFanService(accessory, device, readStatus);
        }
        else if (device_models_1.MOTION_DIMMER_MODELS.includes(model)) {
            await this.setupMotionDimmerService(accessory, device, readStatus);
        }
        else if (device_models_1.DIMMER_MODELS.includes(model)) {
            await this.setupLightbulbService(accessory, device, readStatus);
        }
        else if (device_models_1.OUTLET_MODELS.includes(model)) {
            await this.setupBasicService(accessory, device, hap.Service.Outlet, readStatus);
        }
        else if (device_models_1.SWITCH_MODELS.includes(model)) {
            await this.setupBasicService(accessory, device, hap.Service.Switch, readStatus);
        }
        else {
            // Unknown model - treat as switch
            this.log.info(`Unknown device model '${model}' for ${device.name}: treating it as a switch`);
            await this.setupBasicService(accessory, device, hap.Service.Switch, readStatus);
        }
    }
    /**
     * What is known of a device's state when its services are set up: what
     * Leviton reported, and for the rest `cached`, the values HomeKit already
     * holds. A part that neither has is left out, never guessed. HomeKit reads
     * everything Leviton has not reported in this run as No Response.
     */
    async getStatus(device, cached = {}, readStatus = true) {
        // Discovery already listed this device with its state: no request needed.
        const listed = this.discoveredStates.get(String(device.id));
        if (listed) {
            this.discoveredStates.delete(String(device.id));
            const state = this.stateFromRead(device, listed.raw);
            if (!readStatus) {
                // A HomeKit write is newer than the list. It changes only power and level.
                const { power: _power, brightness: _brightness, ...rest } = state;
                this.noteStateReport(device.id, rest, this.reportTimeOf(device.id, listed.requestedAt));
                return { ...cached, ...rest };
            }
            const reported = { ...this.stateReports.get(String(device.id)) };
            this.noteStateReport(device.id, state, this.reportTimeOf(device.id, listed.requestedAt));
            if (state.power !== undefined && this.isStaleStatus(device.id, listed.requestedAt, state) !== 'fresh') {
                // A WebSocket update or confirmed write came after the list was
                // requested: keep the list's level range, but not its power or level.
                this.log.debug(`Ignored the listed state for ${device.name}: a newer update arrived`);
                const trusted = this.trustedStateAt(device.id, listed.requestedAt);
                // HomeKit's own value counts only when it is from this run.
                return {
                    ...cached,
                    ...state,
                    power: trusted.power?.value ?? (reported.power === undefined ? undefined : cached.power) ?? state.power,
                    brightness: trusted.brightness?.value ?? (reported.level === undefined ? undefined : cached.brightness) ?? state.brightness,
                };
            }
            return { ...cached, ...state };
        }
        if (!readStatus) {
            return cached;
        }
        try {
            const requestedAt = Date.now();
            const raw = await this.withTokenRetry(token => this.client.getDeviceStatus(device.id, token), String(device.id));
            this.noteDeviceRequestSucceeded();
            const state = this.stateFromRead(device, raw);
            this.noteStateReport(device.id, state, this.reportTimeOf(device.id, requestedAt));
            return { ...cached, ...state };
        }
        catch (err) {
            this.log.error(`Failed to get status for ${device.name}: ${(0, sanitizers_1.sanitizeError)(err)}`);
            return cached;
        }
    }
    /** The valid parts of a Leviton record. Logs a power that is missing or not valid. */
    stateFromRead(device, raw) {
        const { state, invalid } = (0, validators_1.readDeviceState)(raw);
        if (invalid.includes('power')) {
            this.log.error(`Failed to get status for ${device.name}: Leviton's status had a power that is not valid`);
        }
        else if (state.power === undefined) {
            this.log.debug(`Leviton's status for ${device.name} had no power`);
        }
        return state;
    }
    /**
     * Records which parts of a device's state were reported, or confirmed by a
     * HomeKit write, and when. A read that was sent before a newer report does not
     * make that report older.
     */
    noteStateReport(deviceId, state, reportedAt = Date.now()) {
        const key = String(deviceId);
        const reports = this.stateReports.get(key) ?? {};
        const note = (field) => {
            reports[field] = Math.max(reports[field] ?? 0, reportedAt);
        };
        if (state.power !== undefined) {
            note('power');
        }
        if (state.brightness !== undefined) {
            note('level');
        }
        if (state.occupancy !== undefined || state.motion !== undefined) {
            note('motion');
        }
        this.stateReports.set(key, reports);
        this.unlistedSince.delete(key);
    }
    /**
     * Forgets what a failed HomeKit write asked for: Leviton may have applied it,
     * so neither the old value nor the new one is known to be right until the
     * device is read again. That includes the power for every write, because a
     * level sent without power turns the light on.
     */
    forgetStateReport(deviceId, state) {
        this.lastReadAt.delete(deviceId);
        const reports = this.stateReports.get(deviceId);
        delete reports?.power;
        if (state.brightness !== undefined) {
            delete reports?.level;
        }
    }
    /**
     * True when the WebSocket would have delivered any change since a report: it
     * is subscribed to the device, and it was ready before the report was asked
     * for. It says nothing about any other device, or about the time before it.
     */
    isCoveredByPush(deviceId, reportedAt) {
        return this.pushReadyAt !== null && reportedAt >= this.pushReadyAt && this.isSubscribed(deviceId);
    }
    isSubscribed(deviceId) {
        return this.subscribedDevices.some(device => String(device.id) === deviceId);
    }
    /**
     * The time a status read counts from: when it was sent. Just after a reconnect
     * it can still describe the time before that, so the WebSocket does not cover
     * it yet. A device that the WebSocket never covers has no use for that.
     */
    reportTimeOf(deviceId, requestedAt) {
        if (this.pushReadyAt === null || requestedAt >= this.rereadDueAt || !this.isSubscribed(String(deviceId))) {
            return requestedAt;
        }
        return Math.min(requestedAt, this.pushReadyAt - 1);
    }
    /**
     * True while HomeKit's value for one part of a device's state can be shown as
     * current. Leviton must have reported it in this run. After that it stays
     * current while the WebSocket covers it (see {@link isCoveredByPush}), and
     * for {@link stateWindowMs} after the last report. That window keeps a brief
     * drop, a reconnect or a failed poll from showing No Response. A device that
     * is no longer in its residence's list gets the same window from when it was
     * first missing.
     */
    isStateCurrent(deviceId, field) {
        const key = String(deviceId);
        const reportedAt = this.stateReports.get(key)?.[field];
        if (reportedAt === undefined) {
            return false;
        }
        const oldest = Date.now() - this.stateWindowMs();
        if ((this.unlistedSince.get(key) ?? oldest) < oldest) {
            return false;
        }
        return this.isCoveredByPush(key, reportedAt) || reportedAt >= oldest;
    }
    /** How long a reported state counts as current with no contact: always long enough for two polls, so one can fail. */
    stateWindowMs() {
        return Math.max(this.disconnectedPollSeconds() * 2 + POLL_ANSWER_MARGIN_SEC, STATE_WINDOW_SEC) * 1000;
    }
    /**
     * Answers HomeKit's reads of a characteristic from memory: with its value, or
     * with an error, which Home shows as No Response, when that value is not known
     * to be current. It never asks Leviton, so a read is never slow.
     */
    answerReads(characteristic, device, field) {
        characteristic.removeAllListeners('get');
        characteristic.on('get', callback => {
            if (device?.id && this.isStateCurrent(device.id, field)) {
                callback(null, characteristic.value);
            }
            else {
                callback(new Error(`The current state of ${device?.name ?? 'this accessory'} is not known`));
            }
        });
    }
    /**
     * Captures the current HomeKit state before reconfiguring a cached accessory.
     */
    getCurrentServiceStatus(service, levelCharacteristic) {
        const onValue = service.getCharacteristic(hap.Characteristic.On).value;
        if (typeof onValue !== 'boolean') {
            return undefined;
        }
        const status = {
            power: onValue ? POWER_ON : POWER_OFF,
            minLevel: 1,
            maxLevel: 100,
        };
        if (levelCharacteristic) {
            const levelValue = this.readCharacteristicValue(service, levelCharacteristic);
            if (levelValue !== undefined) {
                status.brightness = levelValue;
            }
        }
        return status;
    }
    serviceHasCharacteristic(service, characteristic) {
        return typeof service.testCharacteristic === 'function'
            && service.testCharacteristic(characteristic);
    }
    /**
     * Reads a level characteristic only when it already exists on the service.
     * Never auto-adds characteristics (Homebridge warns when Brightness is added
     * to Outlet/Fan/Switch services).
     */
    readCharacteristicValue(service, characteristic) {
        if (!this.serviceHasCharacteristic(service, characteristic)) {
            return undefined;
        }
        const value = service.getCharacteristic(characteristic).value;
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    }
    /**
     * Sets up the On characteristic that every controllable device has. Its value
     * is kept current by WebSocket updates and polling, and only pushed here when
     * it is known.
     */
    setupOnCharacteristic(service, device, status) {
        const onChar = service.getCharacteristic(hap.Characteristic.On);
        this.answerReads(onChar, device, 'power');
        onChar.removeAllListeners('set');
        onChar.on('set', this.createPowerSetter(device));
        if (status.power !== undefined) {
            onChar.updateValue(status.power === POWER_ON);
        }
    }
    /**
     * Sets up a lightbulb service
     * @returns The device status used for initialization (allows callers to reuse it)
     */
    async setupLightbulbService(accessory, device, readStatus = true) {
        const serviceName = this.getHapDeviceName(device);
        const existingService = this.getServiceOfType(accessory, hap.Service.Lightbulb);
        const cachedStatus = existingService
            ? this.getCurrentServiceStatus(existingService, hap.Characteristic.Brightness)
            : undefined;
        const status = await this.getStatus(device, cachedStatus, readStatus);
        const service = existingService || accessory.addService(hap.Service.Lightbulb, serviceName);
        this.syncServiceName(service, serviceName);
        // Calculate valid brightness range
        const minBrightness = status.minLevel || 1;
        const maxBrightness = status.maxLevel || 100;
        // Ensure brightness is within valid range (0 is invalid for HomeKit Brightness which has minValue=1)
        const safeBrightness = (0, validators_1.clampLevel)(status.brightness, minBrightness, maxBrightness);
        this.setupOnCharacteristic(service, device, status);
        // Setup Brightness characteristic
        // Use getCharacteristic which always returns a valid Characteristic object
        const brightnessChar = service.getCharacteristic(hap.Characteristic.Brightness);
        // For cached accessories, update value to safe minimum BEFORE setting restrictive props
        // This prevents HAP validation error when cached value (e.g., 0) violates new minValue
        brightnessChar.updateValue(safeBrightness);
        brightnessChar.setProps({ minValue: minBrightness, maxValue: maxBrightness, minStep: 1 });
        this.answerReads(brightnessChar, device, 'level');
        brightnessChar.removeAllListeners('set');
        brightnessChar.on('set', this.createLevelSetter(device));
        return status;
    }
    /**
     * Sets up a motion dimmer service
     */
    async setupMotionDimmerService(accessory, device, readStatus = true) {
        // Reuse the status returned by setupLightbulbService to avoid a second API call
        const status = await this.setupLightbulbService(accessory, device, readStatus);
        const motionName = (0, sanitizers_1.sanitizeHapName)(`${device.name} Motion`, 'Motion Sensor');
        const motionService = accessory.getService(hap.Service.MotionSensor) ||
            accessory.addService(hap.Service.MotionSensor, motionName);
        this.syncServiceName(motionService, motionName);
        const motionChar = motionService.getCharacteristic(hap.Characteristic.MotionDetected);
        this.answerReads(motionChar, device, 'motion');
        // Only what Leviton reported: a guess of "no motion" would tell automations
        // that somebody has left the room.
        if (status.occupancy !== undefined || status.motion !== undefined) {
            motionChar.updateValue(status.occupancy === true || status.motion === true);
        }
    }
    /**
     * Sets up a fan service
     */
    async setupFanService(accessory, device, readStatus = true) {
        const serviceName = this.getHapDeviceName(device);
        const existingService = this.getServiceOfType(accessory, hap.Service.Fan);
        const cachedStatus = existingService
            ? this.getCurrentServiceStatus(existingService, hap.Characteristic.RotationSpeed)
            : undefined;
        const status = await this.getStatus(device, cachedStatus, readStatus);
        const service = existingService || accessory.addService(hap.Service.Fan, serviceName);
        this.syncServiceName(service, serviceName);
        this.setupOnCharacteristic(service, device, status);
        // Setup RotationSpeed characteristic
        //
        // minLevel is the device's dimming floor, not a step size: using it as
        // minStep would let HomeKit request only multiples of it and round every
        // speed in between away. As with Brightness above, the value is written
        // before the narrower props so a cached reading cannot fail validation.
        const maxSpeed = status.maxLevel || 100;
        const speedChar = service.getCharacteristic(hap.Characteristic.RotationSpeed);
        speedChar.updateValue((0, validators_1.clampLevel)(status.brightness, 0, maxSpeed));
        speedChar.setProps({ minValue: 0, maxValue: maxSpeed, minStep: 1 });
        this.answerReads(speedChar, device, 'level');
        speedChar.removeAllListeners('set');
        speedChar.on('set', this.createLevelSetter(device));
    }
    /**
     * Sets up a basic switch/outlet service
     */
    async setupBasicService(accessory, device, ServiceType, readStatus = true) {
        const serviceName = this.getHapDeviceName(device);
        const existingService = this.getServiceOfType(accessory, ServiceType);
        const cachedStatus = existingService
            ? this.getCurrentServiceStatus(existingService)
            : undefined;
        const status = await this.getStatus(device, cachedStatus, readStatus);
        const service = existingService || accessory.addService(ServiceType, serviceName);
        this.syncServiceName(service, serviceName);
        this.setupOnCharacteristic(service, device, status);
    }
    // Homebridge's getService takes a single argument, so the name cannot narrow
    // this lookup. Accessories here carry one service per type, which is what
    // makes lookup by type sufficient.
    getServiceOfType(accessory, ServiceType) {
        return accessory.getService(ServiceType);
    }
    syncServiceName(service, serviceName) {
        service.setCharacteristic(hap.Characteristic.Name, serviceName);
    }
    syncExistingServiceNames(accessory, device) {
        const serviceName = this.getHapDeviceName(device);
        const serviceTypes = [
            hap.Service.Lightbulb,
            hap.Service.Fan,
            hap.Service.Switch,
            hap.Service.Outlet,
        ];
        for (const serviceType of serviceTypes) {
            const service = accessory.getService(serviceType);
            if (service) {
                this.syncServiceName(service, serviceName);
            }
        }
        const motionService = accessory.getService(hap.Service.MotionSensor);
        if (motionService) {
            this.syncServiceName(motionService, (0, sanitizers_1.sanitizeHapName)(`${device.name} Motion`, 'Motion Sensor'));
        }
    }
    /**
     * Creates the On set handler. HAP ignores what a set handler returns; the
     * returned promise resolves when the write is finished, never rejects, and
     * lets tests wait for the write.
     */
    createPowerSetter(device) {
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        return (value, callback) => this.queueDeviceWrite(device, { power: value ? POWER_ON : POWER_OFF }, callback);
    }
    /**
     * Creates the Brightness (or fan RotationSpeed) set handler. HAP has already
     * checked that the value is a number in the characteristic's range.
     */
    createLevelSetter(device) {
        // Returns a promise that never rejects, as createPowerSetter does.
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        return (value, callback) => this.queueDeviceWrite(device, { level: Number(value) }, callback);
    }
    /**
     * Adds a HomeKit write to the device's pending request, starting one if
     * none is waiting. The returned promise settles once the request finishes.
     */
    queueDeviceWrite(device, change, callback) {
        const pending = this.pendingWrites.get(String(device.id)) ?? this.startPendingWrite(device);
        if (change.power !== undefined) {
            pending.power = change.power;
        }
        if (change.level !== undefined) {
            pending.level = change.level;
        }
        pending.callbacks.push(callback);
        return pending.settled;
    }
    startPendingWrite(device) {
        this.switchActedSinceWrite.delete(String(device.id));
        // Counted as running from now, so a status read inside the window is not
        // reported as an external change.
        this.inFlightHomeKitWrites.set(String(device.id), (this.inFlightHomeKitWrites.get(String(device.id)) ?? 0) + 1);
        let settle = () => { };
        const settled = new Promise(resolve => { settle = resolve; });
        const pending = {
            callbacks: [],
            settled,
            settle,
            timer: setTimeout(() => {
                this.pendingWrites.delete(String(device.id));
                void this.runDeviceWrite(device, pending).finally(settle);
            }, WRITE_COALESCE_MS),
        };
        this.pendingWrites.set(String(device.id), pending);
        return pending;
    }
    /**
     * Sends a device's pending HomeKit writes to Leviton as one request within
     * {@link WRITE_BUDGET_MS}, and reports the real outcome to every write. A
     * write that a newer one replaces gets the newer one's outcome. On failure,
     * schedules a re-read of the device.
     */
    async runDeviceWrite(device, write) {
        const key = String(device.id);
        const generation = (this.writeGeneration.get(key) ?? 0) + 1;
        this.writeGeneration.set(key, generation);
        const previous = this.runningWrites.get(key);
        const running = { replaced: [], isSent: previous?.isSent };
        if (previous) {
            previous.replacedBy = running;
        }
        this.runningWrites.set(key, running);
        // Stop any earlier write for this device so its retries cannot undo this one.
        const previousAbort = this.activeWriteAbort.get(key);
        const replaced = previousAbort && !previousAbort.signal.aborted ? this.activeWriteStates.get(key) : undefined;
        if (previousAbort && !previousAbort.signal.aborted) {
            previousAbort.abort(new Error(WRITE_SUPERSEDED_MESSAGE));
        }
        const state = {};
        if (write.power !== undefined) {
            state.power = write.power;
        }
        // A level would turn the light back on, so OFF goes alone.
        if (write.level !== undefined && write.power !== POWER_OFF) {
            state.brightness = write.level;
        }
        // The replaced write gets this write's outcome, so whatever it set that
        // this one does not change is sent again here.
        if (replaced) {
            if (state.brightness === undefined && replaced.brightness !== undefined && state.power !== POWER_OFF) {
                state.brightness = replaced.brightness;
            }
            if (state.power === undefined && replaced.power !== undefined && !(replaced.power === POWER_OFF && state.brightness !== undefined)) {
                state.power = replaced.power;
            }
        }
        const label = [state.power, state.brightness === undefined ? undefined : `${state.brightness}%`]
            .filter(Boolean)
            .join(' ');
        const operation = state.brightness === undefined
            ? 'setPower'
            : state.power === undefined ? 'setBrightness' : 'setPowerAndBrightness';
        const answer = (err) => {
            running.outcome = { error: err };
            // Replaced writes first: HomeKit keeps the value of the write it hears about last.
            for (const settle of running.replaced.splice(0)) {
                settle(err);
            }
            for (const callback of write.callbacks) {
                if (err) {
                    callback(err);
                }
                else {
                    callback();
                }
            }
        };
        const isCurrent = () => this.writeGeneration.get(String(device.id)) === generation;
        const startTime = Date.now();
        // Leviton may apply a change and echo it on the WebSocket while its answer
        // to the request is lost or late. It echoes a command from an API client,
        // marked with the client's client_id, as one or two updates that each
        // show part of the command. Once the echoes that arrived
        // after the request was first sent show everything it asked for, the
        // write ends as done. The switch's own reports do not count: they can come
        // many seconds later and describe an earlier command. A status read never
        // counts either: it can lag the switch by seconds.
        const lastWriteAt = this.lastWriteActivity.get(key);
        const mayEchoEarlierWrite = lastWriteAt !== undefined && startTime - lastWriteAt < EARLIER_WRITE_ECHO_MS;
        this.lastWriteActivity.set(key, startTime);
        let sentAt;
        let lastSentAt = 0;
        let confirmedByReport = false;
        const echoed = {};
        // What the switch reported from its own first change after the request was
        // last sent, such as a paddle press. It is newer than the write.
        let changedAtSwitch;
        // What its own changes since the first request asked for. Only they stop a
        // retry: any other report can be the echo of an older HomeKit change.
        let madeAtSwitch;
        // A level sent without power turns the light on.
        const writtenPower = state.power ?? (state.brightness !== undefined && state.brightness > 0 ? POWER_ON : undefined);
        const isUndoneAtSwitch = () => {
            const { power, brightness } = madeAtSwitch ?? {};
            return (power !== undefined && writtenPower !== undefined && power !== writtenPower)
                || (brightness !== undefined && state.brightness !== undefined && brightness !== state.brightness);
        };
        const confirmed = new Promise(resolve => {
            running.onReport = (report, reportedAt, changedAt) => {
                if (sentAt === undefined || reportedAt < sentAt) {
                    return;
                }
                // A press can be reported after a request that was sent later.
                const isOwnChange = isSwitchOwnChange(report);
                if (isOwnChange && changedAt >= sentAt) {
                    madeAtSwitch = withReport(madeAtSwitch, report);
                }
                if (changedAtSwitch || (isOwnChange && changedAt >= lastSentAt)) {
                    changedAtSwitch = withReport(changedAtSwitch, report);
                }
                if (mayEchoEarlierWrite) {
                    return;
                }
                if (report.sender !== 'cloud' || report.hasClientId !== true) {
                    return;
                }
                echoed.power = report.power ?? echoed.power;
                echoed.brightness = report.brightness ?? echoed.brightness;
                if (reportShowsWrite(echoed, state)) {
                    confirmedByReport = true;
                    resolve();
                }
            };
        });
        this.pruneRecentHomeKitCommands();
        this.diagnostics.command();
        let writeController;
        // Requests sent for this write, retries and a resend after a new sign-in included.
        let attempts = 0;
        try {
            await this.withinWriteBudget(signal => this.waitForFirstSignIn(signal).then(() => this.withTokenRetry(async (token) => {
                // Sent again, it would undo what somebody just did at the switch.
                if (isUndoneAtSwitch()) {
                    throw new Error('the switch was changed before it could be sent again');
                }
                sentAt ??= Date.now();
                await this.client.setDeviceState(device.id, token, state, {
                    signal,
                    canRetry: () => isCurrent() && !isUndoneAtSwitch(),
                    attemptTimeoutMs: WRITE_ATTEMPT_TIMEOUT_MS,
                    maxAttempts: WRITE_MAX_ATTEMPTS,
                    onAttempt: () => {
                        attempts++;
                        lastSentAt = Date.now();
                        running.isSent = true;
                        changedAtSwitch = undefined;
                    },
                });
            }, key)), controller => {
                writeController = controller;
                this.activeWriteAbort.set(key, controller);
                this.activeWriteStates.set(key, state);
            }, confirmed);
            const latency = Date.now() - startTime;
            // Only an answered request shows that REST works.
            if (!confirmedByReport) {
                this.noteDeviceRequestSucceeded();
            }
            // Leviton confirmed it, so a status read that disagrees soon after is stale.
            // A later change at the switch wins over both.
            this.recordTrustedState(String(device.id), {
                power: changedAtSwitch?.power ?? writtenPower,
                brightness: changedAtSwitch?.brightness ?? state.brightness,
            });
            this.noteStateReport(key, state, sentAt);
            this.failedWriteTargets.delete(key);
            // Which of Leviton's replies came first is only worth showing when a
            // request had to be sent again: then it says whether one was answered,
            // or the WebSocket update confirmed the write instead.
            const details = [`${latency}ms`];
            if (attempts > 1) {
                details.push(`${attempts} attempts`);
                if (confirmedByReport) {
                    details.push('ws confirmed');
                }
            }
            this.log.info(`${device.name}: ${label} (HomeKit | ${details.join(', ')})`, {
                deviceId: device.id,
                operation,
                duration: latency,
                attempts,
                confirmedBy: confirmedByReport ? 'websocket' : 'answer',
            });
            if (confirmedByReport) {
                this.log.debug(`${device.name}: ${label} (HomeKit) ended on Leviton's WebSocket update: request cancelled`);
            }
            answer();
            // HAP stored the requested value just now, over what the switch reported.
            if (changedAtSwitch) {
                this.applyDeviceUpdate({ id: String(device.id), ...changedAtSwitch }, { source: 'atSwitch' });
            }
        }
        catch (err) {
            // A newer command for this device already started (or this abort was it).
            // This write succeeds or fails with it, so a write that was never sent is
            // not reported as done.
            if (!isCurrent() || (err instanceof Error && err.message === WRITE_SUPERSEDED_MESSAGE)) {
                this.log.debug(`${device.name}: ${label} (HomeKit) superseded by a newer command`);
                const settleThis = this.settleOnce(write.callbacks, startTime + WRITE_BUDGET_MS);
                this.passOutcomeOn(running, [...running.replaced.splice(0), settleThis]);
                return;
            }
            this.recordThrottleIfRateLimited(err);
            const message = (0, sanitizers_1.sanitizeError)(err);
            this.log.warn(`${device.name}: ${label} (HomeKit) failed after ${Date.now() - startTime}ms: ${message}`, {
                deviceId: device.id,
                operation,
            });
            if (changedAtSwitch && isUndoneAtSwitch()) {
                // The switch has said since what it does.
                this.failedWriteTargets.delete(key);
            }
            else if (running.isSent) {
                // Leviton may have applied it anyway, or the write it replaced; the
                // re-read accepts a status that matches it, even against a trusted
                // earlier state.
                this.forgetStateReport(key, { ...replaced, ...state });
                this.failedWriteTargets.set(key, state);
            }
            answer(new Error(message));
            this.scheduleWriteFailureRecheck(device);
        }
        finally {
            running.onReport = undefined;
            this.lastWriteActivity.set(key, Date.now());
            if (writeController && this.activeWriteAbort.get(key) === writeController) {
                this.activeWriteAbort.delete(key);
                this.activeWriteStates.delete(key);
            }
            if (this.runningWrites.get(key) === running) {
                this.runningWrites.delete(key);
            }
            this.finishHomeKitWrite(key);
        }
    }
    /**
     * Gives the answers of replaced writes to the newest write that replaced
     * them, or that write's outcome at once when it is already known.
     */
    passOutcomeOn(from, settles) {
        let target = from.replacedBy;
        while (target?.replacedBy) {
            target = target.replacedBy;
        }
        for (const settle of settles) {
            if (!target) {
                settle(new Error(WRITE_SUPERSEDED_MESSAGE));
            }
            else if (target.outcome) {
                // The newer write was already answered. A success now would make
                // HomeKit show this older value, so it fails instead.
                settle(target.outcome.error ?? new Error(WRITE_SUPERSEDED_MESSAGE));
            }
            else {
                target.replaced.push(settle);
            }
        }
    }
    /**
     * Returns a function that answers `callbacks` once, with the first outcome
     * it gets, or with a timeout at `deadline` so HomeKit is not left waiting.
     */
    settleOnce(callbacks, deadline) {
        let done = false;
        const finish = (err) => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            for (const callback of callbacks) {
                if (err) {
                    callback(err);
                }
                else {
                    callback();
                }
            }
        };
        // finish only runs after this line, so it never sees `timer` unset.
        const timer = setTimeout(() => finish(new Error(REPLACED_WRITE_TIMEOUT_MESSAGE)), Math.max(0, deadline - Date.now()));
        return finish;
    }
    /**
     * Ends in-flight tracking for one write and starts the echo window from now,
     * so a slow write's late echo or failure re-read is not logged as external.
     */
    finishHomeKitWrite(deviceId) {
        const remaining = (this.inFlightHomeKitWrites.get(deviceId) ?? 1) - 1;
        if (remaining > 0) {
            this.inFlightHomeKitWrites.set(deviceId, remaining);
        }
        else {
            this.inFlightHomeKitWrites.delete(deviceId);
        }
        this.recentHomeKitCommands.set(deviceId, Date.now());
    }
    /**
     * Runs `operation` and rejects once {@link WRITE_BUDGET_MS} elapses. The signal
     * aborts the in-flight request and stops any retry from starting.
     *
     * `register` receives the AbortController so a newer write for the same device
     * (or shutdown) can cancel this one. A cancelled write stops waiting at once,
     * even while its request waits to retry, so it is answered before the newer
     * write and HomeKit keeps the newer value.
     */
    async withinWriteBudget(operation, register, confirmed) {
        const controller = new AbortController();
        register?.(controller);
        const budgetError = new errors_1.TimeoutError(WRITE_BUDGET_MS);
        let timer;
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => {
                controller.abort(budgetError);
                reject(budgetError);
            }, WRITE_BUDGET_MS);
        });
        let onAbort = () => { };
        const cancelled = new Promise((_, reject) => {
            onAbort = () => {
                const reason = controller.signal.reason;
                reject(reason instanceof Error ? reason : new Error('HomeKit write cancelled'));
            };
            controller.signal.addEventListener('abort', onAbort, { once: true });
        });
        const pending = operation(controller.signal);
        // The losing side of the race still settles later; keep that from surfacing
        // as an unhandled rejection.
        pending.catch(() => { });
        let confirmedFirst = false;
        const races = [pending, deadline, cancelled];
        if (confirmed) {
            races.push(confirmed.then(() => { confirmedFirst = true; }));
        }
        try {
            await Promise.race(races);
        }
        finally {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', onAbort);
            // Leviton already reported the requested state: stop the request and its
            // retries. The abort reason tells the client that this is not a failure.
            if (confirmedFirst && !controller.signal.aborted) {
                controller.abort(new errors_1.AlreadyConfirmedError());
            }
        }
    }
    /**
     * Re-reads a device shortly after a failed write so HomeKit shows what the
     * device actually did. Repeated failures for one device share one re-read.
     */
    scheduleWriteFailureRecheck(device) {
        // Without a session the re-read would only start another sign-in.
        if (this.isShuttingDown || !this.currentLoginResponse) {
            return;
        }
        const existing = this.writeRecheckTimers.get(String(device.id));
        if (existing) {
            clearTimeout(existing);
        }
        const timer = setTimeout(() => {
            this.writeRecheckTimers.delete(String(device.id));
            // Not counted in the circuit breaker's health tracking, like the write itself.
            this.fetchAndApplyDeviceStatus(device, { bypassCircuitBreaker: true }).catch(err => {
                this.log.debug(`Re-read after failed write skipped for ${device.name}: ${(0, sanitizers_1.sanitizeError)(err)}`);
            });
        }, WRITE_FAILURE_RECHECK_MS);
        this.writeRecheckTimers.set(String(device.id), timer);
    }
    /**
     * Resolves once there is a session. A write that arrives before the first
     * sign-in waits for the attempt that is running, and fails at once when none
     * is running or startup has stopped for good. When the write budget runs out
     * first the error says so; any other abort (a newer command, shutdown)
     * passes its own reason through.
     */
    waitForFirstSignIn(signal) {
        if (this.currentLoginResponse) {
            return Promise.resolve();
        }
        if (this.signInStoppedReason !== null) {
            return Promise.reject(new Error(this.signInStoppedReason));
        }
        if (this.signInFailure !== null) {
            return Promise.reject(this.signInFailureError());
        }
        if (this.signInAttempts === 0 && this.hasStartedSigningIn) {
            return Promise.reject(new Error(`${NOT_SIGNED_IN_MESSAGE}: the next sign-in attempt has not started`));
        }
        return new Promise((resolve, reject) => {
            const waiter = {
                resolve: () => {
                    signal.removeEventListener('abort', onAbort);
                    resolve();
                },
                reject: (error) => {
                    signal.removeEventListener('abort', onAbort);
                    reject(error);
                },
            };
            const onAbort = () => {
                this.signInWaiters.delete(waiter);
                const reason = signal.reason;
                if (reason instanceof errors_1.TimeoutError) {
                    reject(new Error(`${NOT_SIGNED_IN_MESSAGE}: the sign-in did not finish in time`));
                }
                else {
                    reject(reason instanceof Error ? reason : new Error(NOT_SIGNED_IN_MESSAGE));
                }
            };
            if (signal.aborted) {
                onAbort();
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
            this.signInWaiters.add(waiter);
        });
    }
    /** Lets every waiting write go (no error) or fail with `error`. */
    answerSignInWaiters(error) {
        const waiters = [...this.signInWaiters];
        this.signInWaiters.clear();
        for (const waiter of waiters) {
            if (error) {
                waiter.reject(error);
            }
            else {
                waiter.resolve();
            }
        }
    }
    /**
     * Store login response and compute token expiry
     */
    setLoginResponse(loginResponse) {
        this.currentLoginResponse = loginResponse;
        this.lastSignInAt = Date.now();
        this.answerSignInWaiters(null);
        if (typeof loginResponse.ttl === 'number' && Number.isFinite(loginResponse.ttl)) {
            this.tokenExpiresAt = Date.now() + loginResponse.ttl * 1000;
        }
        else {
            this.tokenExpiresAt = Date.now() + DEFAULT_TOKEN_TTL_SEC * 1000;
            this.log.debug(`Login response missing ttl: assuming ${DEFAULT_TOKEN_TTL_SEC}s token lifetime`);
        }
    }
    /**
     * Check if the token is close to expiring
     */
    isTokenExpiringSoon() {
        if (!this.tokenExpiresAt) {
            return false;
        }
        return Date.now() >= this.tokenExpiresAt - TOKEN_REFRESH_BUFFER_MS;
    }
    /** The current token, until it expires. */
    usableToken() {
        const token = this.currentLoginResponse?.id;
        if (!token) {
            return null;
        }
        if (this.tokenExpiresAt !== null && Date.now() >= this.tokenExpiresAt) {
            return null;
        }
        return token;
    }
    /**
     * Runs `operation` with the current token. If Leviton refuses it, signs in
     * again once and retries, unless a newer token is already in use (then that
     * one is used) or `resource` was refused even with a fresh token before.
     * `resource` names what was asked for: a device id, or an id with its kind,
     * such as `residence:<id>` (see {@link describeResource}).
     */
    async withTokenRetry(operation, resource) {
        const token = await this.ensureValidToken();
        try {
            const result = await operation(token);
            if (resource !== undefined) {
                this.refusedResources.delete(resource);
            }
            return result;
        }
        catch (err) {
            if (!(err instanceof errors_1.AuthenticationError)) {
                throw err;
            }
            // Another request already signed in again: use its token.
            const current = this.currentLoginResponse?.id;
            if (current && current !== token) {
                return await operation(current);
            }
            // This device or residence was already refused with a token that had just
            // been issued: it, not the token, is the problem.
            if (resource !== undefined && this.refusedResources.has(resource)) {
                throw err;
            }
            this.log.debug('Leviton refused the token: signing in again');
            const login = await this.refreshToken();
            this.diagnostics.retry();
            try {
                return await operation(login.id);
            }
            catch (retryErr) {
                if (retryErr instanceof errors_1.AuthenticationError && resource !== undefined) {
                    this.refusedResources.add(resource);
                    this.log.debug(`Leviton refused ${this.describeResource(resource)} with a new token: not signing in again for it`);
                }
                throw retryErr;
            }
        }
    }
    /** What a refused `resource` was, for the log, without the ids that identify the user. */
    describeResource(resource) {
        if (resource.startsWith('person:')) {
            return 'the list of residences';
        }
        if (resource.startsWith('account:')) {
            return `account ${this.logNumber('account', resource.slice('account:'.length))}`;
        }
        if (resource.startsWith('residences:')) {
            return `the residence list for account ${this.logNumber('account', resource.slice('residences:'.length))}`;
        }
        if (resource.startsWith('residence:')) {
            return `residence ${this.logNumber('residence', resource.slice('residence:'.length))}`;
        }
        return this.accessories.find(acc => String(acc.context?.device?.id) === resource)?.displayName ?? 'a device';
    }
    /** The error for any request that needs a token while sign-in fails. */
    signInFailureError() {
        if (this.signInFailure === 'rejected') {
            return new errors_1.AuthenticationError(`Leviton rejected the sign-in. Trying again within ${this.describeRetry()}.`);
        }
        return new Error(`Could not sign in to My Leviton. Trying again within ${this.describeRetry()}.`);
    }
    describeRetry() {
        if (this.signInRetryMs < 60_000) {
            return `${Math.round(this.signInRetryMs / 1000)} seconds`;
        }
        const minutes = Math.round(this.signInRetryMs / 60_000);
        return minutes === 1 ? '1 minute' : `${minutes} minutes`;
    }
    /**
     * A sign-in failed. Sign-in is tried again on a growing interval instead of
     * on every poll and write: from 1 minute up to 30 when Leviton rejected the
     * password, from 15 seconds up to 5 minutes for any other failure. Requests
     * keep using the current token until it expires, and Leviton accepts or
     * refuses each one; with no token left, they fail at once.
     */
    enterSignInFailed(kind, err) {
        // The sign-in retry below runs startup again; a pending startup retry would
        // sign in outside the backoff.
        if (this.initRetryTimer) {
            clearTimeout(this.initRetryTimer);
            this.initRetryTimer = null;
        }
        const previous = this.signInFailure;
        if (kind === 'rejected') {
            if (previous !== 'rejected') {
                this.signInFailure = 'rejected';
                this.signInRetryMs = SIGN_IN_RETRY_MIN_MS;
                this.log.error('Leviton rejected the sign-in. Check credentials in the plugin settings.');
            }
            else {
                this.signInRetryMs = Math.min(this.signInRetryMs * 2, SIGN_IN_RETRY_MAX_MS);
                this.log.warn(`Leviton still rejects the sign-in: trying again in ${this.describeRetry()}`);
            }
            this.answerSignInWaiters(this.signInFailureError());
        }
        else if (previous === 'rejected') {
            // A network failure says nothing about the password: keep the slower schedule.
            this.log.debug(`Sign-in retry failed: ${(0, sanitizers_1.sanitizeError)(err)}. Trying again in ${this.describeRetry()}.`);
        }
        else if (previous === null) {
            this.signInFailure = 'unavailable';
            this.signInRetryMs = SIGN_IN_UNAVAILABLE_RETRY_MIN_MS;
            this.log.warn(`Could not sign in to My Leviton: ${(0, sanitizers_1.sanitizeError)(err)}. Trying again in ${this.describeRetry()}.`);
        }
        else {
            this.signInRetryMs = Math.min(this.signInRetryMs * 2, SIGN_IN_UNAVAILABLE_RETRY_MAX_MS);
            this.log.debug(`Sign-in still fails: ${(0, sanitizers_1.sanitizeError)(err)}. Trying again in ${this.describeRetry()}.`);
        }
        this.scheduleSignInRetry();
    }
    leaveSignInFailed() {
        if (this.signInFailure === null) {
            return;
        }
        this.signInFailure = null;
        this.signInRetryMs = SIGN_IN_RETRY_MIN_MS;
        if (this.signInRetryTimer) {
            clearTimeout(this.signInRetryTimer);
            this.signInRetryTimer = null;
        }
        this.log.info('Sign-in to My Leviton works again');
    }
    scheduleSignInRetry() {
        if (this.isShuttingDown || this.signInRetryTimer) {
            return;
        }
        this.signInRetryTimer = setTimeout(() => {
            this.signInRetryTimer = null;
            if (!this.discoveryComplete) {
                // A startup that is still running would ignore a second start, and
                // this retry would be lost: wait one more interval instead.
                if (this.isInitializing) {
                    this.scheduleSignInRetry();
                    return;
                }
                // Startup never finished: run it again, which signs in first.
                void this.initialize();
                return;
            }
            this.refreshToken(true).catch(err => {
                this.log.debug(`Sign-in retry failed: ${(0, sanitizers_1.sanitizeError)(err)}`);
                // enterSignInFailed has scheduled the next attempt; make sure of it.
                if (this.signInFailure !== null) {
                    this.scheduleSignInRetry();
                }
            });
        }, this.signInRetryMs);
    }
    /**
     * Returns a token for a request: the current one until it expires, whether
     * or not a sign-in has failed since. Leviton accepts or refuses each request.
     * With no token left while sign-in fails, the request fails at once.
     */
    async ensureValidToken() {
        const token = this.usableToken();
        if (this.signInFailure !== null) {
            if (token) {
                return token;
            }
            throw this.signInFailureError();
        }
        if (token && !this.isTokenExpiringSoon()) {
            return token;
        }
        try {
            const loginResponse = await this.refreshToken();
            return loginResponse.id;
        }
        catch (err) {
            // A sign-in a few minutes before expiry failed: the token still works.
            const stillValid = this.usableToken();
            if (stillValid) {
                return stillValid;
            }
            throw err;
        }
    }
    /** The session in use, signed in again first when its token is about to expire. */
    async currentSession() {
        await this.ensureValidToken();
        if (!this.currentLoginResponse) {
            throw new Error(NOT_SIGNED_IN_MESSAGE);
        }
        return this.currentLoginResponse;
    }
    /**
     * Signs in to My Leviton and reports the outcome to the PagerDuty signals.
     * Network failures are not reported: they say nothing about the credentials.
     */
    async signIn(debugLog) {
        this.signInAttempts++;
        this.hasStartedSigningIn = true;
        try {
            const loginResponse = await this.client.login(this.config.email, this.config.password, debugLog);
            // A working sign-in ends the auth-failed signal when this run saw the
            // sign-in rejected, or once the account has loaded, unless discovery is
            // refused. Before the account first loads, auth-failed may hold a
            // refusal from the previous run, and only loading the account ends it.
            if (!this.isAccountAccessRefused && (this.hasLoadedAccount || this.signInFailure === 'rejected')) {
                this.signals?.recordSignInResult(false);
            }
            this.leaveSignInFailed();
            return loginResponse;
        }
        catch (err) {
            if (err instanceof errors_1.AuthenticationError) {
                this.signals?.recordSignInResult(true);
                this.enterSignInFailed('rejected', err);
            }
            else if (!(err instanceof errors_1.ConfigurationError)) {
                this.enterSignInFailed('unavailable', err);
            }
            if (!this.currentLoginResponse) {
                this.answerSignInWaiters(new Error(`${NOT_SIGNED_IN_MESSAGE}: the sign-in failed`));
            }
            throw err;
        }
        finally {
            this.signInAttempts--;
        }
    }
    /**
     * Signs in again for a new token. While sign-in fails, only the retry timer
     * (`fromRetry`) signs in; anything else gets the failure at once.
     */
    async refreshToken(fromRetry = false) {
        if (this.tokenRefreshPromise) {
            return this.tokenRefreshPromise;
        }
        if (this.signInFailure !== null && !fromRetry) {
            throw this.signInFailureError();
        }
        this.tokenRefreshPromise = (async () => {
            const loginResponse = await this.signIn();
            this.setLoginResponse(loginResponse);
            // Update WebSocket with new login response and force reconnect so stale auth is not reused.
            if (this.webSocket) {
                this.notePushInterrupted();
                this.webSocket.updateLoginResponse(loginResponse);
                this.webSocket.forceReconnect();
            }
            this.lastTokenRefreshAt = Date.now();
            this.diagnostics.tokenRefresh();
            this.log.info('Token refreshed successfully');
            return loginResponse;
        })();
        try {
            return await this.tokenRefreshPromise;
        }
        finally {
            this.tokenRefreshPromise = null;
        }
    }
    /**
     * Starts polling for device updates
     */
    startPolling() {
        // Not after shutdown: startup may finish after Homebridge stopped it.
        if (this.pollingInterval || this.isShuttingDown) {
            return;
        }
        if (this.config.pollInterval === undefined && this.config.pollingInterval !== undefined) {
            this.log.warn("Config option 'pollingInterval' is deprecated: use 'pollInterval'");
        }
        const interval = this.disconnectedPollSeconds() * 1000;
        this.pollingInterval = setInterval(() => {
            const isRecent = Date.now() - this.lastPollCycleStartedAt < this.connectedPollSeconds() * 1000 - 1000;
            if (this.wsPushConnected && isRecent && !this.isEarlyPollDue()) {
                return;
            }
            void this.runPollCycle('interval');
        }, interval);
    }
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
    isEarlyPollDue() {
        const isLongestIntervalOver = this.isReadDue(this.lastPollCycleStartedAt, this.uncoveredReadIntervalMs());
        return this.pollTargets().some(device => {
            const key = String(device.id);
            const unlistedSince = this.unlistedSince.get(key);
            if (unlistedSince !== undefined) {
                return Date.now() - unlistedSince < this.stateWindowMs();
            }
            const residenceId = this.deviceResidence.get(key);
            if (residenceId === undefined) {
                // While a list fails, a poll does not read it on its own.
                return this.isSingleReadDue(key) && (!this.hasFailedList() || isLongestIntervalOver);
            }
            const readAt = this.lastReadAt.get(key) ?? 0;
            if (this.isCoveredByPush(key, readAt) && (readAt >= this.rereadDueAt || Date.now() < this.rereadDueAt)) {
                return false;
            }
            return isLongestIntervalOver || (this.isSubscribed(key) && !this.refusedLists.has(residenceId));
        });
    }
    /**
     * True while a list fails that can have a device that is in no other list. One
     * that Leviton refuses does not count when a residence is only shared: that one
     * has no list, and its devices would never be read.
     */
    hasFailedList() {
        return this.pollResidenceIds.some(id => this.residenceListFailures.has(id) && !(this.hasSharedResidence && this.refusedLists.has(id)));
    }
    /**
     * True when a device that is in no list has to be read on its own in this poll.
     * One that Leviton keeps refusing waits twice as long each time.
     */
    isSingleReadDue(deviceId) {
        const interval = this.uncoveredReadIntervalMs();
        const refusals = this.refusedResources.has(deviceId) ? this.refusedSingleReads.get(deviceId) ?? 0 : 0;
        const backoff = Math.min(interval * Math.pow(2, Math.max(0, refusals - 1)), MAX_REFUSED_READ_INTERVAL_MS);
        return this.isReadDue(this.lastSingleReadAt.get(deviceId) ?? 0, Math.max(interval, backoff));
    }
    /** True when a read has to come with this poll, because the next poll is later than `interval` after the last read. */
    isReadDue(lastAskedAt, interval) {
        return Date.now() - lastAskedAt + this.disconnectedPollSeconds() * 1000 > interval;
    }
    /**
     * The longest time between two reads of a device that the WebSocket does not
     * cover. One read can fail, and the one after it still comes before the state
     * is too old.
     */
    uncoveredReadIntervalMs() {
        return Math.min(this.connectedPollSeconds(), (this.stateWindowMs() / 1000 - POLL_ANSWER_MARGIN_SEC) / 2) * 1000;
    }
    /** Poll interval while the WebSocket is down, in seconds. */
    disconnectedPollSeconds() {
        const intervalSeconds = this.config.pollInterval ?? this.config.pollingInterval ?? 30;
        return Math.max(intervalSeconds, 10);
    }
    /** Poll interval while the WebSocket is connected, in seconds. Never shorter than the disconnected interval. */
    connectedPollSeconds() {
        const seconds = this.config.connectedPollInterval ?? DEFAULT_CONNECTED_POLL_INTERVAL_SEC;
        return Math.max(seconds, this.disconnectedPollSeconds());
    }
    /**
     * Runs one poll cycle unless one is already in progress.
     */
    async runPollCycle(reason) {
        if (this.isPolling) {
            if (reason === 'reconnect') {
                // The running cycle may have read devices before the socket came back.
                this.isResyncPending = true;
                this.log.debug('Queued resync poll until the running poll cycle finishes');
                return;
            }
            this.log.debug('Skipping poll tick because previous poll cycle is still running');
            return;
        }
        this.isPolling = true;
        this.lastPollCycleStartedAt = Date.now();
        try {
            await this.pollDevices();
        }
        catch (err) {
            this.log.debug(`Polling cycle failed: ${(0, sanitizers_1.sanitizeError)(err)}`);
        }
        finally {
            this.isPolling = false;
        }
        if (this.isResyncPending && !this.isShuttingDown) {
            this.isResyncPending = false;
            await this.runPollCycle('reconnect');
        }
    }
    /**
     * Fetches one device's status from the API and applies it to HomeKit.
     * Throws on API failure so the caller decides how to report it; HomeKit
     * state is left unchanged in that case.
     */
    async fetchAndApplyDeviceStatus(device, options = {}) {
        const requestedAt = Date.now();
        // Fetch actual device status from API (bypass getStatus to avoid fallback values)
        const raw = await this.withTokenRetry(token => options.bypassCircuitBreaker
            ? this.client.getDeviceStatus(device.id, token, undefined, { bypassCircuitBreaker: true })
            : this.client.getDeviceStatus(device.id, token), String(device.id));
        this.noteDeviceRequestSucceeded();
        this.applyStatusRead(device, raw, requestedAt);
    }
    /**
     * Applies a device's record from Leviton (a single read or a residence list)
     * to HomeKit, unless a HomeKit write or a newer WebSocket update makes it out
     * of date. `requestedAt` is when the request that returned it was sent.
     */
    applyStatusRead(device, raw, requestedAt) {
        const { state, invalid } = (0, validators_1.readDeviceState)(raw);
        const reportedAt = this.reportTimeOf(device.id, requestedAt);
        if (invalid.length > 0) {
            this.log.debug(`Ignored a power or level that is not valid in the status read for ${device.name}: ${invalid.join(', ')}`);
        }
        // A HomeKit write that is waiting or running is newer than any read.
        if ((this.inFlightHomeKitWrites.get(String(device.id)) ?? 0) > 0) {
            this.log.debug(`Ignored status read for ${device.name}: a HomeKit write to it is running`);
            return;
        }
        // A failed write that Leviton applied after all: the read shows what it asked for.
        const failedTarget = this.failedWriteTargets.get(String(device.id));
        if (failedTarget) {
            this.failedWriteTargets.delete(String(device.id));
            const matches = (failedTarget.power === undefined || state.power === failedTarget.power)
                && (failedTarget.brightness === undefined || state.brightness === failedTarget.brightness);
            if (matches) {
                this.recordTrustedState(String(device.id), state);
                this.lastReadAt.set(String(device.id), requestedAt);
                this.applyDeviceUpdate({ id: device.id, power: state.power, brightness: state.brightness, occupancy: state.occupancy, motion: state.motion }, { source: 'pluginPoll' }, reportedAt);
                return;
            }
        }
        const staleness = this.isStaleStatus(device.id, requestedAt, state);
        if (staleness !== 'fresh') {
            this.log.debug(`Ignored status read for ${device.name}: it disagrees with a recent WebSocket update or HomeKit write`);
            if (staleness === 'disagrees') {
                this.scheduleTrustExpiryRead(device);
            }
            return;
        }
        this.lastReadAt.set(String(device.id), requestedAt);
        // Include motion/occupancy so motion sensors stay current via polling when
        // the WebSocket push channel is unavailable.
        this.applyDeviceUpdate({
            id: device.id,
            power: state.power,
            brightness: state.brightness,
            occupancy: state.occupancy,
            motion: state.motion,
        }, { source: 'pluginPoll' }, reportedAt);
    }
    /**
     * True when a status read should not override the latest WebSocket update for
     * the device: the update arrived after the read was sent, or the read disagrees
     * with a value that arrived within {@link PUSH_TRUST_WINDOW_MS} before it.
     */
    isStaleStatus(deviceId, requestedAt, status) {
        const push = this.lastPushes.get(String(deviceId));
        if (!push) {
            return 'fresh';
        }
        if (push.at >= requestedAt) {
            return 'overtaken';
        }
        const { power, brightness } = this.trustedStateAt(deviceId, requestedAt);
        const powerDiffers = power !== undefined && status.power !== undefined && status.power !== power.value;
        const levelDiffers = brightness !== undefined && status.brightness !== undefined && status.brightness !== brightness.value;
        return powerDiffers || levelDiffers ? 'disagrees' : 'fresh';
    }
    /**
     * Reads the device once more just after its trust window ends. A read that
     * disagreed inside the window might have been a real change whose push was
     * missed; this read shows it at most about a minute late, whatever the poll
     * interval is.
     */
    scheduleTrustExpiryRead(device) {
        const key = String(device.id);
        if (this.isShuttingDown || this.trustExpiryReads.has(key)) {
            return;
        }
        const { power, brightness } = this.trustedStateAt(key, Date.now());
        const trustedAt = Math.max(power?.at ?? 0, brightness?.at ?? 0);
        const delay = Math.max(0, trustedAt + PUSH_TRUST_WINDOW_MS + 1000 - Date.now());
        const timer = setTimeout(() => {
            this.trustExpiryReads.delete(key);
            this.fetchAndApplyDeviceStatus(device).catch(err => {
                this.log.debug(`Re-read after the trust window skipped for ${device.name}: ${(0, sanitizers_1.sanitizeError)(err)}`);
            });
        }, delay);
        this.trustExpiryReads.set(key, timer);
    }
    /**
     * The devices a poll reads. One that is missing from the account is not
     * polled: Leviton cannot answer for it, and an authorization error would make
     * every poll sign in again.
     */
    pollTargets() {
        return this.accessories
            .filter(accessory => accessory.context?.missingSince === undefined)
            .filter(accessory => !this.unpolledDeviceIds.has(String(accessory.context?.device?.id)))
            .map(accessory => accessory.context?.device)
            .filter((device) => Boolean(device?.id) && !(0, device_models_1.isStatelessControllerModel)(device?.model));
    }
    /**
     * Polls all devices for updates
     *
     * This is a fallback mechanism when WebSocket updates are unavailable.
     * Fetches actual device status from the API for each accessory.
     *
     * IMPORTANT: On API failure, we preserve current HomeKit state rather than
     * updating with fallback values. This prevents incorrect state during outages.
     */
    async pollDevices() {
        if (!this.residenceId) {
            return;
        }
        const pollTargets = this.pollTargets();
        // Track whether any device fetch succeeded this cycle so the polling loop
        // can double as a cloud-reachability heartbeat for the connectivity sensor.
        let anyPollSucceeded = false;
        let pollOk = 0;
        let pollFailed = 0;
        const cycleStart = Date.now();
        if (pollTargets.length === 0) {
            await this.pollRestReachabilityHeartbeat();
            return;
        }
        // One list request per residence reads every device in it. A device listed
        // in more than one residence is taken from the residence it was last seen
        // in, otherwise from the last list that has it, as discovery does.
        const targetsById = new Map(pollTargets.map(device => [String(device.id), device]));
        const listed = new Map();
        const listedResidences = new Set();
        for (const residenceId of this.pollResidenceIds) {
            const requestedAt = Date.now();
            const resource = `residence:${residenceId}`;
            let records;
            try {
                records = await this.withTokenRetry(token => this.client.getDevices(residenceId, token), resource);
            }
            catch (err) {
                this.noteResidenceListFailed(residenceId, (0, sanitizers_1.sanitizeError)(err), !this.isWorthRetrying(err, resource));
                continue;
            }
            if (!Array.isArray(records)) {
                this.noteResidenceListFailed(residenceId, 'the answer was not a list');
                continue;
            }
            this.noteDeviceRequestSucceeded();
            this.noteResidenceListRead(residenceId);
            anyPollSucceeded = true;
            listedResidences.add(residenceId);
            for (const record of records) {
                const id = (0, validators_1.isRecord)(record) && record.deleted !== true ? record.id : undefined;
                const device = typeof id === 'string' || typeof id === 'number' ? targetsById.get(String(id)) : undefined;
                if (!device) {
                    continue;
                }
                const key = String(device.id);
                if (listed.get(key)?.residenceId === this.deviceResidence.get(key)) {
                    continue;
                }
                listed.set(key, { device, record, residenceId, requestedAt });
            }
        }
        for (const [key, entry] of listed) {
            this.deviceResidence.set(key, entry.residenceId);
            this.applyStatusRead(entry.device, entry.record, entry.requestedAt);
            pollOk++;
        }
        // Devices that no list answered for.
        const singleReads = [];
        for (const device of pollTargets) {
            const id = String(device.id);
            if (listed.has(id)) {
                continue;
            }
            const residenceId = this.deviceResidence.get(id);
            if (residenceId !== undefined && listedResidences.has(residenceId)) {
                // Gone from its residence since startup; the next discovery decides what to do.
                this.log.debug(`Not polling ${device.name}: it is no longer in the device list for residence ${this.logNumber('residence', residenceId)}`);
                if (!this.unlistedSince.has(id)) {
                    this.unlistedSince.set(id, Date.now());
                }
            }
            else if (this.hasFailedList()) {
                // Its list failed, or it may be in a list that failed: keep what Home
                // shows, rather than reading devices one by one during an outage.
                pollFailed++;
            }
            else if (this.isSingleReadDue(id)) {
                // In no list at all (kept from the cache): read it on its own.
                this.lastSingleReadAt.set(id, Date.now());
                singleReads.push(device);
            }
        }
        const pollSingleDevice = async (device) => {
            try {
                await this.fetchAndApplyDeviceStatus(device);
                this.refusedSingleReads.delete(String(device.id));
                anyPollSucceeded = true;
                pollOk++;
            }
            catch (err) {
                // On API failure, preserve current HomeKit state - don't update with fallback values
                pollFailed++;
                this.log.debug(`Polling skipped for ${device.name}: ${(0, sanitizers_1.sanitizeError)(err)}`);
                const id = String(device.id);
                if (err instanceof errors_1.AuthenticationError && this.refusedResources.has(id)) {
                    this.refusedSingleReads.set(id, (this.refusedSingleReads.get(id) ?? 0) + 1);
                }
                // A device that was not in the device list and that Leviton does not
                // know (404) is not polled again until the next startup. A 401 or 403
                // is not enough: it also comes from a failed or throttled sign-in.
                const unknownToLeviton = err instanceof errors_1.ApiResponseError && err.httpStatus === 404;
                if (unknownToLeviton && this.unconfirmedDeviceIds.has(id)) {
                    this.unconfirmedDeviceIds.delete(id);
                    this.unpolledDeviceIds.add(id);
                    this.stateReports.delete(id);
                    this.log.info(`Stopped polling ${device.name} until the next startup: not in Leviton's device list`);
                }
            }
        };
        const workerCount = Math.min(POLL_DEVICE_CONCURRENCY, singleReads.length);
        let nextIndex = 0;
        // Workers share one index, so fan-out stays bounded while requests run in parallel.
        const takeNextTarget = () => singleReads[nextIndex++];
        const workers = Array.from({ length: workerCount }, async () => {
            for (let target = takeNextTarget(); target !== undefined; target = takeNextTarget()) {
                await pollSingleDevice(target);
            }
        });
        await Promise.all(workers);
        this.diagnostics.pollCycle(pollOk, pollFailed, Date.now() - cycleStart);
        // The poll cycle reached (or failed to reach) the cloud — use that as a
        // heartbeat for the connectivity sensor, covering the case where the
        // WebSocket is down but REST still works (or vice versa).
        this.recomputeCloudConnectivity(anyPollSucceeded);
    }
    /**
     * A residence's device list could not be read in a poll. Its devices keep
     * what Home shows; after a few polls in a row the log says so once.
     */
    noteResidenceListFailed(residenceId, reason, isRefused = false) {
        const failures = (this.residenceListFailures.get(residenceId) ?? 0) + 1;
        this.residenceListFailures.set(residenceId, failures);
        if (isRefused) {
            this.refusedLists.add(residenceId);
        }
        else {
            this.refusedLists.delete(residenceId);
        }
        const message = `Could not read the device list for residence ${this.logNumber('residence', residenceId)}`;
        this.log.debug(`${message}: ${reason}`);
        if (failures === RESIDENCE_LIST_WARN_AFTER) {
            this.log.warn(`${message} in ${failures} polls in a row: ${reason}`);
        }
    }
    /** A residence's device list was read; logs once if it had been failing. */
    noteResidenceListRead(residenceId) {
        const failures = this.residenceListFailures.get(residenceId) ?? 0;
        this.residenceListFailures.delete(residenceId);
        this.refusedLists.delete(residenceId);
        if (failures >= RESIDENCE_LIST_WARN_AFTER) {
            this.log.info(`The device list for residence ${this.logNumber('residence', residenceId)} can be read again`);
        }
    }
    /**
     * Combines WebSocket push and REST poll signals for the connectivity sensor.
     */
    recomputeCloudConnectivity(restReachable) {
        if (restReachable === true) {
            this.lastRestReachabilityAt = Date.now();
        }
        const isOnline = this.isCloudReachable();
        this.updateConnectivity(isOnline);
        this.signals?.setCloudReachable(isOnline);
    }
    /**
     * True while the WebSocket is connected, and for {@link reachabilityWindowMs}
     * after it last received something or a device request last succeeded.
     */
    isCloudReachable() {
        const lastContactAt = Math.max(this.lastRestReachabilityAt ?? -Infinity, this.lastPushContactAt ?? -Infinity);
        return this.wsPushConnected || Date.now() - lastContactAt <= this.reachabilityWindowMs();
    }
    /**
     * How long one contact with the cloud keeps it counted as reachable. A
     * WebSocket drop switches polling to the short interval at once, so a window
     * based on that alone would flip the sensor offline and back on almost every
     * brief reconnect. It is capped so a real outage still shows
     * within minutes, but never shorter than two polls while the WebSocket is down.
     */
    reachabilityWindowMs() {
        const connected = Math.min(this.connectedPollSeconds() * 2, MAX_REACHABILITY_WINDOW_SEC);
        return Math.max(this.disconnectedPollSeconds() * 2, connected) * 1000;
    }
    /** Records that a request reading or controlling a device succeeded. */
    noteDeviceRequestSucceeded() {
        this.lastRestReachabilityAt = Date.now();
    }
    /**
     * Proves REST reachability when there are no device poll targets (e.g. all
     * excluded, zero devices, connectivity-only). Keeps the optional connectivity
     * sensor accurate when WebSocket is down.
     */
    async pollRestReachabilityHeartbeat() {
        try {
            const personId = this.currentLoginResponse?.userId;
            if (!personId) {
                this.recomputeCloudConnectivity(false);
                return;
            }
            // Like other requests: a refused token starts one sign-in, and an answer
            // Leviton refuses even with a new token causes no further sign-ins.
            await this.withTokenRetry(token => this.client.getResidentialPermissions(personId, token), `person:${personId}`);
            this.recomputeCloudConnectivity(true);
        }
        catch (err) {
            this.log.debug(`REST connectivity heartbeat failed: ${(0, sanitizers_1.sanitizeError)(err)}`);
            this.recomputeCloudConnectivity(false);
        }
    }
    /**
     * True while a HomeKit write to the device is running and for
     * {@link HOMEKIT_ECHO_WINDOW_MS} after it finishes, so the device's echo of
     * that write is not reported as an external change.
     */
    hasRecentHomeKitCommand(deviceId) {
        if (deviceId === undefined || deviceId === '') {
            return false;
        }
        const key = String(deviceId);
        if ((this.inFlightHomeKitWrites.get(key) ?? 0) > 0) {
            return true;
        }
        const lastCommandTime = this.recentHomeKitCommands.get(key);
        return lastCommandTime !== undefined && Date.now() - lastCommandTime < HOMEKIT_ECHO_WINDOW_MS;
    }
    /**
     * Prunes stale HomeKit command timestamps to prevent unbounded map growth.
     */
    pruneRecentHomeKitCommands(now = Date.now()) {
        for (const [deviceId, timestamp] of this.recentHomeKitCommands) {
            if (now - timestamp > RECENT_HOMEKIT_COMMAND_TTL_MS) {
                this.recentHomeKitCommands.delete(deviceId);
            }
        }
    }
    /**
     * Cleans up resources
     */
    cleanup() {
        // Emit the cumulative stop snapshot before tearing down the heartbeat timer.
        if (this.diagnosticsTimer) {
            try {
                this.emitDiagnostic('info', this.diagnostics.snapshot('diagnostics.stop', this.buildDiagnosticsReaders()));
            }
            catch (err) {
                this.log.debug(`Failed to emit diagnostics stop snapshot: ${(0, sanitizers_1.sanitizeError)(err)}`);
            }
            clearInterval(this.diagnosticsTimer);
            this.diagnosticsTimer = null;
        }
        if (this.pollingInterval) {
            clearInterval(this.pollingInterval);
            this.pollingInterval = null;
        }
        if (this.initRetryTimer) {
            clearTimeout(this.initRetryTimer);
            this.initRetryTimer = null;
        }
        if (this.signInRetryTimer) {
            clearTimeout(this.signInRetryTimer);
            this.signInRetryTimer = null;
        }
        if (this.rediscoveryTimer) {
            clearTimeout(this.rediscoveryTimer);
            this.rediscoveryTimer = null;
        }
        if (this.connectivityStartupTimer) {
            clearTimeout(this.connectivityStartupTimer);
            this.connectivityStartupTimer = null;
        }
        for (const [deviceId, pending] of this.pendingWrites) {
            clearTimeout(pending.timer);
            this.finishHomeKitWrite(deviceId);
            for (const callback of pending.callbacks) {
                callback(new Error('Homebridge is shutting down'));
            }
            pending.settle();
        }
        this.pendingWrites.clear();
        for (const controller of this.activeWriteAbort.values()) {
            if (!controller.signal.aborted) {
                controller.abort(new Error('Homebridge is shutting down'));
            }
        }
        this.activeWriteAbort.clear();
        this.answerSignInWaiters(new Error('Homebridge is shutting down'));
        for (const timer of this.writeRecheckTimers.values()) {
            clearTimeout(timer);
        }
        this.writeRecheckTimers.clear();
        for (const timer of this.trustExpiryReads.values()) {
            clearTimeout(timer);
        }
        this.trustExpiryReads.clear();
        if (this.reconnectRereadTimer) {
            clearTimeout(this.reconnectRereadTimer);
            this.reconnectRereadTimer = null;
        }
        if (this.webSocket) {
            this.webSocket.close();
            this.webSocket = null;
        }
    }
    /**
     * Records a rate-limit rejection on the diagnostics collector when a write
     * was throttled client-side (HTTP 429 from the rate limiter).
     */
    recordThrottleIfRateLimited(err) {
        if (err instanceof errors_1.ApiResponseError && err.httpStatus === 429) {
            this.diagnostics.throttle();
        }
    }
    /**
     * The WebSocket answered the challenge twice in a row and Leviton never said
     * ready, which is how it treats a token it no longer accepts. Sign in again,
     * unless a sign-in just happened (then the token is not the problem).
     */
    handleWsTokenRejected() {
        if (this.lastSignInAt !== null && Date.now() - this.lastSignInAt < RECENT_SIGN_IN_MS) {
            this.log.debug('WebSocket did not accept the token, but a sign-in just happened: not signing in again');
            return;
        }
        this.log.debug('WebSocket did not accept the token: signing in again');
        this.refreshToken().then(() => this.log.info('Signed in again because the WebSocket did not accept the token'), err => {
            this.log.debug(`Sign-in after the WebSocket refused the token failed: ${(0, sanitizers_1.sanitizeError)(err)}`);
            // Reconnecting with a token Leviton does not accept only fails again;
            // the next sign-in that works reconnects the socket.
            if (this.signInFailure !== null) {
                this.webSocket?.pause();
            }
        });
    }
    /**
     * Handles WebSocket connection-state changes: drives the connectivity sensor
     * and counts reconnections (a recovery after a prior disconnect) for diagnostics.
     */
    handleWsConnectionChange(connected) {
        if (connected) {
            this.pushReadyAt = Date.now();
        }
        else {
            this.notePushInterrupted();
        }
        if (connected && this.wsHasDisconnected) {
            // Not for a deliberate reconnect, which is no recovery from a drop.
            if (!this.wsPushConnected) {
                this.diagnostics.wsReconnect();
            }
            this.wsHasDisconnected = false;
            // Changes made while the socket was down were never pushed; resync now
            // instead of waiting up to a full poll interval.
            if (!this.isShuttingDown) {
                this.log.debug('WebSocket reconnected: resyncing device state');
                this.scheduleReconnectReread();
                void this.runPollCycle('reconnect');
            }
        }
        this.wsPushConnected = connected;
        this.recomputeCloudConnectivity();
    }
    /** Polls once more after a reconnect (see {@link RECONNECT_REREAD_MS}). A newer reconnect starts the wait again. */
    scheduleReconnectReread() {
        if (this.reconnectRereadTimer) {
            clearTimeout(this.reconnectRereadTimer);
        }
        this.rereadDueAt = Date.now() + RECONNECT_REREAD_MS;
        this.reconnectRereadTimer = setTimeout(() => {
            this.reconnectRereadTimer = null;
            // A timer can run a moment before the clock says so; this poll counts.
            this.rereadDueAt = Math.min(this.rereadDueAt, Date.now());
            void this.runPollCycle('reconnect');
        }, RECONNECT_REREAD_MS);
    }
    /**
     * The WebSocket dropped, or is about to be replaced (a new token, other
     * devices). What it covered was right until the last thing it received, so
     * those reports count from then. The changes until a new one is ready are not
     * delivered, so every device is read again once it is.
     */
    notePushInterrupted() {
        this.wsHasDisconnected = true;
        if (this.pushReadyAt === null) {
            return;
        }
        const lastContactAt = this.webSocket?.getStatus().lastInboundAt ?? Date.now();
        this.lastPushContactAt = lastContactAt;
        for (const [deviceId, reports] of this.stateReports) {
            for (const field of ['power', 'level', 'motion']) {
                const reportedAt = reports[field];
                if (reportedAt !== undefined && this.isCoveredByPush(deviceId, reportedAt)) {
                    reports[field] = Math.max(reportedAt, lastContactAt);
                }
            }
        }
        this.pushReadyAt = null;
    }
    /**
     * Diagnostics heartbeat interval in milliseconds (0 when disabled).
     */
    diagnosticsIntervalMs() {
        const seconds = this.config?.diagnosticsInterval;
        if (typeof seconds !== 'number' || seconds <= 0) {
            return 0;
        }
        return seconds * 1000;
    }
    /**
     * Effective polling cadence in seconds (mirrors startPolling's clamping).
     */
    pollingCadenceSeconds() {
        return this.wsPushConnected ? this.connectedPollSeconds() : this.disconnectedPollSeconds();
    }
    /**
     * Starts the diagnostics subsystem: emits the boot snapshot and schedules the
     * heartbeat. No-op unless diagnosticsInterval > 0.
     */
    startDiagnostics() {
        const interval = this.diagnosticsIntervalMs();
        if (interval <= 0 || this.isShuttingDown || this.diagnosticsTimer) {
            return;
        }
        // Diagnostics must never be able to crash the host. A failure here only
        // means we skip the boot snapshot; the heartbeat is still scheduled.
        try {
            const startReport = this.diagnostics.snapshot('diagnostics.start', this.buildDiagnosticsReaders());
            this.lastDiagnosticsHealth = startReport.lifecycle.health;
            this.emitDiagnostic('info', startReport);
        }
        catch (err) {
            this.log.debug(`Failed to emit diagnostics start snapshot: ${(0, sanitizers_1.sanitizeError)(err)}`);
        }
        this.diagnosticsTimer = setInterval(() => this.diagnosticsHeartbeat(), interval);
    }
    /**
     * Emits one heartbeat. The line is a warning on the interval where health
     * flips to degraded, and info otherwise. A reader failure stays inside the
     * timer so it cannot crash Homebridge.
     */
    diagnosticsHeartbeat() {
        try {
            const report = this.diagnostics.buildHeartbeat(this.buildDiagnosticsReaders());
            const health = report.lifecycle.health;
            const becameDegraded = this.lastDiagnosticsHealth === 'healthy' && health === 'degraded';
            this.emitDiagnostic(becameDegraded ? 'warn' : 'info', report);
            this.lastDiagnosticsHealth = health;
        }
        catch (err) {
            this.log.debug(`Diagnostics heartbeat failed: ${(0, sanitizers_1.sanitizeError)(err)}`);
        }
    }
    /**
     * Builds the synchronous, in-memory readers the collector uses. Never performs
     * network I/O.
     */
    buildDiagnosticsReaders() {
        return {
            clientStatus: () => this.client.getStatus(),
            wsStatus: () => (this.webSocket ? this.webSocket.getStatus() : null),
            devices: () => this.collectDeviceGauges(),
            tokenExpiresInSec: () => this.tokenExpiresAt === null
                ? null
                : Math.round((this.tokenExpiresAt - Date.now()) / 1000),
            tokenLastRefreshAt: () => this.lastTokenRefreshAt,
            tokenRefreshFailureActive: () => this.signInFailure !== null,
            pollingCadenceSec: () => this.pollingCadenceSeconds(),
        };
    }
    /**
     * Computes absolute device gauges from the current accessories (the optional
     * connectivity sensor and stateless controllers are excluded).
     */
    collectDeviceGauges() {
        const byType = {};
        let total = 0;
        let on = 0;
        for (const accessory of this.accessories) {
            if (accessory.context?.connectivity) {
                continue;
            }
            const device = accessory.context?.device;
            if (!device?.model) {
                continue;
            }
            const type = (0, device_models_1.deviceTypeForModel)(device.model);
            if (type === null) {
                continue;
            }
            total++;
            byType[type] = (byType[type] || 0) + 1;
            const service = this.getPrimaryService(accessory);
            if (service && service.getCharacteristic(hap.Characteristic.On).value === true) {
                on++;
            }
        }
        return { cloud: this.lastCloudDeviceCount, total, on, byType, stateless: this.lastStatelessCount, excluded: this.lastExcludedCount };
    }
    /**
     * Returns the primary controllable service for an accessory, if any.
     */
    getPrimaryService(accessory) {
        return (accessory.getService(hap.Service.Fan) ||
            accessory.getService(hap.Service.Lightbulb) ||
            accessory.getService(hap.Service.Switch) ||
            accessory.getService(hap.Service.Outlet) ||
            undefined);
    }
    /**
     * Emits a diagnostics report as a human-readable line plus structured JSON
     * fields (when structuredLogs is enabled). The report is already redacted.
     */
    emitDiagnostic(level, report) {
        const { lifecycle, ...groups } = report;
        const context = {
            ...groups,
            ...lifecycle,
        };
        this.log[level](formatDiagnosticLine(report), context);
    }
}
exports.LevitonDecoraSmartPlatform = LevitonDecoraSmartPlatform;
/** Human-readable label for a diagnostics channel (structured JSON keeps `msg`). */
function diagnosticLabel(msg) {
    switch (msg) {
        case 'health':
            return 'Health';
        case 'diagnostics.start':
            return 'Diagnostics start';
        case 'diagnostics.stop':
            return 'Diagnostics stop';
        default:
            return msg;
    }
}
/**
 * Builds the concise human-readable summary line for a diagnostics report.
 */
function formatDiagnosticLine(report) {
    const { lifecycle, devices, websocket, api } = report;
    const reasonText = lifecycle.reasons.length > 0 ? ` [${lifecycle.reasons.join(', ')}]` : '';
    return (`${diagnosticLabel(report.msg)}: ${lifecycle.health}${reasonText} | ` +
        `devices ${devices.on}/${devices.total} on | ` +
        `ws ${websocket.state} | ` +
        `api p50 ${api.p50Ms}ms p95 ${api.p95Ms}ms (req ${api.requests}, err ${api.errors})`);
}
/**
 * Homebridge plugin registration
 */
function registerPlatform(homebridge) {
    hap = homebridge.hap;
    homebridge.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, LevitonDecoraSmartPlatform);
}
exports.default = registerPlatform;
//# sourceMappingURL=platform.js.map