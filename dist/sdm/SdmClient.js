"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SdmClient = void 0;
class SdmClient {
    constructor(auth, rootUrl = 'https://smartdevicemanagement.googleapis.com/v1/') {
        this.auth = auth;
        this.rootUrl = rootUrl;
        this.enterprises = {
            devices: {
                list: (params) => this.request('GET', `${params.parent}/devices`),
                get: (params) => this.request('GET', params.name),
                executeCommand: (params) => this.request('POST', `${params.name}:executeCommand`, params.requestBody),
            }
        };
    }
    async request(method, path, body) {
        // retry: as googleapis did by default. It only repeats GETs, never a command.
        const response = await this.auth.request({
            url: this.rootUrl + path,
            method,
            data: body,
            responseType: 'json',
            retry: true
        });
        return { data: response.data };
    }
}
exports.SdmClient = SdmClient;
//# sourceMappingURL=SdmClient.js.map