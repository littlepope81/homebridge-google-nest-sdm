import {OAuth2Client} from 'google-auth-library';

/**
 * The three Smart Device Management calls this plugin makes, over google-auth-library, which
 * Pub/Sub already loads. The googleapis package did this before, but importing it loads the
 * client for every Google API: about 50 MB of memory to make three REST calls.
 *
 * Mirrors the googleapis shape (`enterprises.devices.get({name})` resolving to `{data}`), and
 * errors keep the `response.status` / `response.data.error` fields that ApiError reads.
 */
export interface SdmParentRelation {
    parent?: string | null;
    displayName?: string | null;
}

export interface SdmDevice {
    name?: string | null;
    type?: string | null;
    traits?: {[trait: string]: any} | null;
    parentRelations?: SdmParentRelation[];
}

export interface SdmCommand {
    command: string;
    params?: {[key: string]: any};
}

export interface SdmResponse<T> {
    data: T;
}

export class SdmClient {
    readonly enterprises = {
        devices: {
            list: (params: {parent: string}) =>
                this.request<{devices?: SdmDevice[]}>('GET', `${params.parent}/devices`),
            get: (params: {name: string}) =>
                this.request<SdmDevice>('GET', params.name),
            executeCommand: (params: {name: string, requestBody: SdmCommand}) =>
                this.request<{results?: any}>('POST', `${params.name}:executeCommand`, params.requestBody),
        }
    };

    constructor(
        private readonly auth: OAuth2Client,
        private readonly rootUrl = 'https://smartdevicemanagement.googleapis.com/v1/'
    ) {}

    private async request<T>(method: 'GET' | 'POST', path: string, body?: SdmCommand): Promise<SdmResponse<T>> {
        // retry: as googleapis did by default. It only repeats GETs, never a command.
        const response = await this.auth.request<T>({
            url: this.rootUrl + path,
            method,
            data: body,
            responseType: 'json',
            retry: true
        });
        return {data: response.data};
    }
}
