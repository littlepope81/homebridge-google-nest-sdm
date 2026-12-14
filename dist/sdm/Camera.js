"use strict";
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
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Camera = void 0;
const Device_1 = require("./Device");
const Events = __importStar(require("./Events"));
const Events_1 = require("./Events");
const Commands = __importStar(require("./Commands"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const lodash_1 = __importDefault(require("lodash"));
const Traits = __importStar(require("./Traits"));
const ApiError_1 = require("./ApiError");
class Camera extends Device_1.Device {
    constructor() {
        super(...arguments);
        this.image = null;
    }
    getDisplayName() {
        return this.resolveDisplayName('Camera');
    }
    async getSnapshot() {
        if (this.image)
            return this.image;
        //Nest cams do not have any method to get a current snapshot,
        //starting streams up just to retrieve one is slow and will cause
        //the SDM API to hit a rate limit of creating too many streams
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.RTSP)
            return await fs_1.default.promises.readFile(path_1.default.join(__dirname, "..", "res", "nest-logo.jpg"));
        else
            return await fs_1.default.promises.readFile(path_1.default.join(__dirname, "..", "res", "google-logo.jpg"));
    }
    getCachedEventImage() {
        return this.image;
    }
    getResolutions() {
        return [
            [320, 180, 30],
            [320, 240, 15], // Apple Watch requires this configuration
            [320, 240, 30],
            [480, 270, 30],
            [480, 360, 30],
            [640, 360, 30],
            [640, 480, 30],
            [1280, 720, 30],
            [1280, 960, 30],
            [1920, 1080, 30],
            [1600, 1200, 30]
        ];
    }
    async getEventImage(eventId, date) {
        const dateDiff = (Date.now() - date.getTime()) / 1000;
        if (dateDiff > Camera.MAX_EVENT_AGE_SECONDS) {
            this.log.debug(`Camera event image is too old (${dateDiff} sec), ignoring.`, this.getDisplayName());
            return;
        }
        try {
            const generateResponse = await this.executeCommand(Commands.Constants.CameraEventImage_GenerateImage, {
                eventId: eventId
            });
            if (!generateResponse)
                return;
            const imageResponse = await fetch(generateResponse.url, {
                headers: {
                    'Authorization': 'Basic ' + generateResponse.token
                }
            });
            if (!imageResponse.ok)
                throw new Error(`HTTP ${imageResponse.status}`);
            this.image = Buffer.from(await imageResponse.arrayBuffer());
            setTimeout(() => this.image = null, 10000);
        }
        catch (error) {
            this.log.error(`Could not execute event image GET request: ${(0, ApiError_1.describeApiError)(error)}`, this.getDisplayName());
        }
    }
    async getCameraLiveStream() {
        return await this.getTrait(Traits.Constants.CameraLiveStream);
    }
    async getVideoProtocol() {
        var _a;
        if ((_a = (await this.getCameraLiveStream())) === null || _a === void 0 ? void 0 : _a.supportedProtocols.includes(Traits.ProtocolType.WEB_RTC)) {
            return Traits.ProtocolType.WEB_RTC;
        }
        else {
            return Traits.ProtocolType.RTSP;
        }
    }
    /**
     * Asks Google for a stream. Throws with Google's own reason when it refuses, and for a
     * short while afterwards throws without asking again (see STREAM_REFUSED_WAIT_MS).
     */
    async generateStream(params) {
        var _a;
        const refusal = this.streamRefusal;
        const now = Date.now();
        if (refusal && now < refusal.untilMs) {
            throw new Error(`Unable to start stream for ${this.getDisplayName()}: Google refused one `
                + `${Math.round((now - refusal.atMs) / 1000)}s ago (${refusal.reason}); `
                + `not asking again for ${Math.ceil((refusal.untilMs - now) / 1000)}s.`);
        }
        let result;
        try {
            if ((await this.getVideoProtocol()) === Traits.ProtocolType.WEB_RTC) {
                if (!params)
                    throw new Error('Must specify params for WebRTC streams.');
                result = await this.executeCommand(Commands.Constants.CameraLiveStream_GenerateWebRtcStream, {
                    offerSdp: params
                }, true);
            }
            else {
                result = await this.executeCommand(Commands.Constants.CameraLiveStream_GenerateRtspStream, undefined, true);
            }
        }
        catch (error) {
            // Never rethrow the request error itself: it carries the request, Authorization
            // header included, and the caller logs what it gets. Only an answer from Google
            // starts the wait; a network failure or a mistake of ours does not.
            const reason = (0, ApiError_1.describeApiError)(error);
            if (((_a = error === null || error === void 0 ? void 0 : error.response) === null || _a === void 0 ? void 0 : _a.status) !== undefined) {
                const waitMs = (0, ApiError_1.isRateLimited)(error) ? Camera.STREAM_RATE_LIMITED_WAIT_MS : Camera.STREAM_REFUSED_WAIT_MS;
                this.streamRefusal = { atMs: Date.now(), untilMs: Date.now() + waitMs, reason };
            }
            throw new Error(`Unable to start stream for ${this.getDisplayName()}: ${reason}`);
        }
        this.streamRefusal = undefined;
        return result;
    }
    async stopStream(id) {
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.WEB_RTC) {
            await this.executeCommand(Commands.Constants.CameraLiveStream_StopWebRtcStream, {
                mediaSessionId: id
            });
        }
        else {
            await this.executeCommand(Commands.Constants.CameraLiveStream_StopRtspStream, {
                streamExtensionToken: id
            });
        }
    }
    async extendWebRtcStream(mediaSessionId) {
        return this.executeCommand(Commands.Constants.CameraLiveStream_ExtendWebRtcStream, { mediaSessionId });
    }
    isEventStale(event) {
        const ageSeconds = (Date.now() - new Date(event.timestamp).getTime()) / 1000;
        // Both a missing timestamp and an unparseable one land here: new Date(undefined)
        // and new Date('nonsense') each yield NaN from getTime(). Fail OPEN in that case
        // — treat the event as fresh and let it through. A malformed or absent timestamp
        // must never be able to silently swallow real motion or a doorbell ring; the cost
        // of being wrong that way is a missed alert, versus a duplicate one the other way.
        if (Number.isNaN(ageSeconds))
            return false;
        if (ageSeconds > Camera.MAX_EVENT_AGE_SECONDS) {
            this.log.debug(`Camera event is too old (${ageSeconds} sec), ignoring.`, this.getDisplayName());
            return true;
        }
        return false;
    }
    event(event) {
        super.event(event);
        if (this.isEventStale(event))
            return;
        lodash_1.default.forEach(event.resourceUpdate.events, (value, key) => {
            switch (key) {
                case Events.Constants.CameraMotion:
                case Events.Constants.CameraPerson:
                    if (event.eventThreadState && event.eventThreadState != Events_1.ThreadStateType.STARTED)
                        return;
                    this.getVideoProtocol()
                        .then(protocol => {
                        if (protocol === Traits.ProtocolType.WEB_RTC) {
                            if (this.onMotion)
                                this.onMotion();
                        }
                        else {
                            this.getEventImage(value.eventId, new Date(event.timestamp))
                                .then(() => {
                                if (this.onMotion)
                                    this.onMotion();
                            });
                        }
                    });
                    break;
                case Events.Constants.CameraSound:
                    if (event.eventThreadState && event.eventThreadState != Events_1.ThreadStateType.STARTED)
                        return;
                    this.getVideoProtocol()
                        .then(protocol => {
                        if (protocol === Traits.ProtocolType.RTSP) {
                            this.getEventImage(value.eventId, new Date(event.timestamp));
                        }
                    });
                    break;
            }
        });
    }
}
exports.Camera = Camera;
Camera.MAX_EVENT_AGE_SECONDS = 30;
// After Google refuses a stream, further requests for this camera fail here without
// calling Google until the wait is over. The Home app retries a failed live view many
// times a second: on 12/11 an unavailable doorbell drew ~50 requests in 30s, and the
// resulting HTTP 429s refused streams for the other cameras too.
Camera.STREAM_REFUSED_WAIT_MS = 10000;
Camera.STREAM_RATE_LIMITED_WAIT_MS = 60000;
//# sourceMappingURL=Camera.js.map