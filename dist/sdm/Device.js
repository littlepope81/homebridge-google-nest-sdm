"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Device = void 0;
const lodash_1 = __importDefault(require("lodash"));
const ApiError_1 = require("./ApiError");
class Device {
    constructor(smartdevicemanagement, device, log) {
        // Google's timestamp of the event each trait was last updated from.
        this.traitUpdatedAt = {};
        this.smartdevicemanagement = smartdevicemanagement;
        this.device = device;
        this.lastRefresh = Date.now();
        this.stateFetchedAt = this.lastRefresh;
        const parent = lodash_1.default.find(device.parentRelations, relation => relation.displayName);
        this.displayName = parent === null || parent === void 0 ? void 0 : parent.displayName;
        this.log = log;
    }
    event(event) {
        this.applyTraitUpdates(event);
    }
    ;
    /**
     * Stores the trait values an event carries and returns the ones it stored. Pub/Sub redelivers
     * events late and out of order: after the bridge was down for five days, it replayed that whole
     * backlog on reconnect, and storing it set thermostats back to days-old setpoints. So a value is
     * skipped when it is older than the last full fetch of the device, which already reflects it,
     * or older than the value already stored for that trait.
     */
    applyTraitUpdates(event) {
        var _a;
        const traits = (_a = event.resourceUpdate) === null || _a === void 0 ? void 0 : _a.traits;
        const applied = {};
        if (!traits || !this.device.traits)
            return applied;
        // An unparseable timestamp can't be ordered, so it is applied as before.
        const at = new Date(event.timestamp).getTime();
        const skipped = [];
        lodash_1.default.forEach(traits, (value, key) => {
            var _a;
            if (!Number.isNaN(at)) {
                if (at < this.stateFetchedAt - Device.EVENT_CLOCK_SKEW_MS || at < ((_a = this.traitUpdatedAt[key]) !== null && _a !== void 0 ? _a : -Infinity)) {
                    skipped.push(key);
                    return;
                }
                this.traitUpdatedAt[key] = at;
            }
            this.device.traits[key] = value;
            applied[key] = value;
        });
        if (skipped.length)
            this.log.debug(`Ignoring out-of-date ${skipped.join(', ')} from an event at ${event.timestamp}.`, this.getDisplayName());
        return applied;
    }
    /**
     * The user-assigned device name from the Info trait, or null when unset.
     * Renames in the Google Home app land HERE (Info.customName) — the
     * parentRelations displayName is the ROOM relation and does not change on
     * a device rename. Reading it live from traits means SDM Info events and
     * the daily refresh pick renames up without a plugin restart.
     */
    getCustomName() {
        var _a, _b;
        const info = ((_a = this.device) === null || _a === void 0 ? void 0 : _a.traits) ? this.device.traits['sdm.devices.traits.Info'] : undefined;
        const name = (_b = info === null || info === void 0 ? void 0 : info.customName) === null || _b === void 0 ? void 0 : _b.trim();
        return name ? name : null;
    }
    /**
     * Display name for an accessory: the Google Home custom name if the user set
     * one, otherwise the room relation plus a device-type suffix (e.g. "Office
     * Camera"), or "Unknown" when neither is known. Shared so every device type
     * resolves names the same way.
     */
    resolveDisplayName(typeSuffix) {
        var _a;
        return (_a = this.getCustomName()) !== null && _a !== void 0 ? _a : (this.displayName ? `${this.displayName} ${typeSuffix}` : 'Unknown');
    }
    getName() {
        return this.device.name;
    }
    async refresh() {
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.get({ name: this.getName() });
            this.log.debug(`Request for device info for ${this.getDisplayName()} had value ${JSON.stringify(response.data)}`);
            this.device = response.data;
            this.lastRefresh = Date.now();
            this.stateFetchedAt = this.lastRefresh;
        }
        catch (error) {
            // Try again in a few minutes rather than on the very next read, which would hit an API
            // that is already refusing (often with a 429) once for every characteristic HomeKit reads.
            this.lastRefresh = Date.now() - Device.REFRESH_INTERVAL_MS + Device.REFRESH_RETRY_MS;
            if ((0, ApiError_1.isRateLimited)(error)) {
                this.log.error(`Google rate-limited the GetDevice API (HTTP 429). Device state is refreshed periodically; the cached state is used until this clears — usually within a minute.`, this.getDisplayName());
            }
            else {
                this.log.error(`Could not execute device GET request: ${(0, ApiError_1.describeApiError)(error)}`, this.getDisplayName());
            }
        }
    }
    async getTrait(name) {
        var _a, _b;
        const howLongAgo = Date.now() - this.lastRefresh;
        // Events keep the traits current, so a full refresh is only a once-a-day safety net. It runs
        // in the background: the cached traits are answered at once, because HomeKit reads arrive in
        // bursts and each one waiting on Google made them slow. One refresh is shared by every read
        // that finds it due; before, each read started its own and the burst drew 429s.
        if (howLongAgo > Device.REFRESH_INTERVAL_MS && !this.refreshing) {
            this.log.debug(`Last refresh for ${this.getDisplayName()} was ${howLongAgo / 1000}s, refreshing.`);
            this.refreshing = this.refresh().finally(() => this.refreshing = undefined);
        }
        const value = ((_a = this.device) === null || _a === void 0 ? void 0 : _a.traits) ? (_b = this.device) === null || _b === void 0 ? void 0 : _b.traits[name] : null;
        //this.log.debug(`Request for trait ${name} had value ${JSON.stringify(value)}`, this.getDisplayName());
        return value;
    }
    async executeCommand(name, params, throwOnError = false) {
        var _a;
        this.log.debug(`Executing command ${name} with parameters ${JSON.stringify(params)}`, this.getDisplayName());
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.executeCommand({
                name: ((_a = this.device) === null || _a === void 0 ? void 0 : _a.name) || undefined,
                requestBody: {
                    command: name,
                    // The cast satisfies TypeScript 5, which (unlike 4.4) will not accept an
                    // unconstrained generic where googleapis asks for an object. Without it the
                    // whole executeCommand overload fails to resolve, and the knock-on effect is
                    // that response.data appears not to exist at all.
                    params: params
                }
            });
            this.log.debug(`Execution of command ${name} returned ${JSON.stringify(response.data.results)}`, this.getDisplayName());
            return response.data.results;
        }
        catch (error) {
            if ((0, ApiError_1.isRateLimited)(error)) {
                this.log.error(`Google rate-limited the ${name} command (HTTP 429). Too many camera commands in a short period — wait about a minute before retrying.`, this.getDisplayName());
            }
            else {
                this.log.error(`Could not execute device command: ${(0, ApiError_1.describeApiError)(error)}`, this.getDisplayName());
            }
            if (throwOnError) {
                throw error;
            }
        }
        return undefined;
    }
}
exports.Device = Device;
Device.REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
Device.REFRESH_RETRY_MS = 5 * 60 * 1000;
// Allowance for the bridge's clock running ahead of Google's when comparing event timestamps.
Device.EVENT_CLOCK_SKEW_MS = 60 * 1000;
//# sourceMappingURL=Device.js.map