import * as google from "googleapis";
import * as Events from './Events';
import {Logger} from "homebridge";
import _ from "lodash";
import {describeApiError, isRateLimited} from "./ApiError";

export abstract class Device {
    protected smartdevicemanagement: google.smartdevicemanagement_v1.Smartdevicemanagement;
    protected device: google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1Device;
    protected lastRefresh: number;
    protected displayName: string|null|undefined;
    protected log: Logger;
    constructor(smartdevicemanagement: google.smartdevicemanagement_v1.Smartdevicemanagement,
                device: google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1Device,
                log: Logger) {
        this.smartdevicemanagement = smartdevicemanagement;
        this.device = device;
        this.lastRefresh = Date.now();
        const parent = <google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1ParentRelation|undefined>_.find(device.parentRelations, relation => relation.displayName);
        this.displayName = parent?.displayName;
        this.log = log;
    }

    event(event: Events.Event): void {
        if ((event as any).resourceUpdate && (event as any).resourceUpdate.traits) {
            const traitEvent = event as Events.ResourceTraitEvent;
            _.forEach(traitEvent.resourceUpdate.traits, (value, key) => {
                if (this.device.traits)
                    this.device.traits[key] = value;
            })
        }
    };

    abstract getDisplayName() : string;

    /**
     * The user-assigned device name from the Info trait, or null when unset.
     * Renames in the Google Home app land HERE (Info.customName) — the
     * parentRelations displayName is the ROOM relation and does not change on
     * a device rename. Reading it live from traits means SDM Info events and
     * the daily refresh pick renames up without a plugin restart.
     */
    protected getCustomName(): string | null {
        const info = this.device?.traits ? this.device.traits['sdm.devices.traits.Info'] as {customName?: string} | undefined : undefined;
        const name = info?.customName?.trim();
        return name ? name : null;
    }

    /**
     * Display name for an accessory: the Google Home custom name if the user set
     * one, otherwise the room relation plus a device-type suffix (e.g. "Office
     * Camera"), or "Unknown" when neither is known. Shared so every device type
     * resolves names the same way.
     */
    protected resolveDisplayName(typeSuffix: string): string {
        return this.getCustomName() ?? (this.displayName ? `${this.displayName} ${typeSuffix}` : 'Unknown');
    }

    getName(): string {
        return <string>this.device.name;
    }

    async refresh() {
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.get({name: this.getName()});
            this.log.debug(`Request for device info for ${this.getDisplayName()} had value ${JSON.stringify(response.data)}`);
            this.device = response.data;
            this.lastRefresh = Date.now();
        } catch (error: any) {
            if (isRateLimited(error)) {
                this.log.error(`Google rate-limited the GetDevice API (HTTP 429). Device state is refreshed periodically; the cached state is used until this clears — usually within a minute.`, this.getDisplayName());
            } else {
                this.log.error(`Could not execute device GET request: ${describeApiError(error)}`, this.getDisplayName());
            }
        }
    }

    async getTrait<T>(name: string): Promise<T | null> {
        const howLongAgo: number = Date.now() - this.lastRefresh;
        //Events will update traits as necessary
        //no need to refresh more than once per day
        if (howLongAgo > 1000 * 60 * 60 * 24) {
            await this.refresh();
            this.log.debug(`Last refresh for ${this.getDisplayName()} was ${howLongAgo/1000}s, refreshing.`)
        }

        const value = this.device?.traits ? this.device?.traits[name] : null;
        //this.log.debug(`Request for trait ${name} had value ${JSON.stringify(value)}`, this.getDisplayName());
        return value;
    }

    async executeCommand<T, U>(name: string, params?: T, throwOnError = false): Promise<U | undefined> {
        this.log.debug(`Executing command ${name} with parameters ${JSON.stringify(params)}`, this.getDisplayName());
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.executeCommand({
                name: this.device?.name || undefined,
                requestBody: {
                    command: name,
                    // The cast satisfies TypeScript 5, which (unlike 4.4) will not accept an
                    // unconstrained generic where googleapis asks for an object. Without it the
                    // whole executeCommand overload fails to resolve, and the knock-on effect is
                    // that response.data appears not to exist at all.
                    params: params as { [key: string]: any } | undefined
                }
            });
            this.log.debug(`Execution of command ${name} returned ${JSON.stringify(response.data.results)}`, this.getDisplayName());
            return <U>response.data.results;
        } catch (error: any) {
            if (isRateLimited(error)) {
                this.log.error(`Google rate-limited the ${name} command (HTTP 429). Too many camera commands in a short period — wait about a minute before retrying.`, this.getDisplayName());
            } else {
                this.log.error(`Could not execute device command: ${describeApiError(error)}`, this.getDisplayName());
            }
            if (throwOnError) {
                throw error;
            }
        }

        return undefined;
    }
}
