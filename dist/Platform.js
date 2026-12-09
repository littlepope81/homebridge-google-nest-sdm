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
Object.defineProperty(exports, "__esModule", { value: true });
exports.Platform = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const Settings_1 = require("./Settings");
const CameraAccessory_1 = require("./CameraAccessory");
const Api_1 = require("./sdm/Api");
const ThermostatAccessory_1 = require("./ThermostatAccessory");
const Camera_1 = require("./sdm/Camera");
const Thermostat_1 = require("./sdm/Thermostat");
const Doorbell_1 = require("./sdm/Doorbell");
const DoorbellAccessory_1 = require("./DoorbellAccessory");
const EcoMode = require("./EcoMode");
const FanAccessory_1 = require("./FanAccessory");
const UnknownDevice_1 = require("./sdm/UnknownDevice");
const FfmpegPath_1 = require("./FfmpegPath");
let IEcoMode;
/**
 * HomebridgePlatform
 * This class is the main constructor for your plugin, this is where you should
 * parse the user config and discover/register accessories with Homebridge.
 */
class Platform {
    constructor(log, platformConfig, api) {
        var _a;
        this.log = log;
        this.platformConfig = platformConfig;
        this.api = api;
        this.accessories = [];
        this.debugMode = process.argv.includes('-D') || process.argv.includes('--debug');
        // Owner-only dir for the per-camera snapshot JPEGs (interior frames). An
        // empty value means "unavailable" so a bad directory degrades to the
        // placeholder tile instead of failing the whole FFmpeg command (and the
        // stream). Created 0700 since these are pictures of the user's home.
        let snapshotDir = path.join(api.user.storagePath(), 'nest-camera-snapshots');
        try {
            fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
            fs.chmodSync(snapshotDir, 0o700);
        }
        catch (error) {
            this.log.warn(`Could not create snapshot directory ${snapshotDir}; camera tiles will show the placeholder image.`, (_a = error === null || error === void 0 ? void 0 : error.message) !== null && _a !== void 0 ? _a : error);
            snapshotDir = '';
        }
        this.snapshotDir = snapshotDir;
        this.EcoMode = EcoMode(api);
        IEcoMode = this.EcoMode;
        this.config = platformConfig;
        // Resolved before the validation bail-out below so the field is always assigned.
        this.ffmpegPath = (0, FfmpegPath_1.resolveFfmpegPath)(this.config);
        if (!this.config || !this.config.projectId || !this.config.clientId || !this.config.clientSecret || !this.config.refreshToken || !this.config.subscriptionId) {
            log.error(`${platformConfig.platform} is not configured correctly. The configuration provided was: ${JSON.stringify(this.config)}`);
            return;
        }
        this.smartDeviceManagement = new Api_1.SmartDeviceManagement(this.config, log);
        // When this event is fired it means Homebridge has restored all cached accessories from disk.
        // Dynamic Platform plugins should only register new accessories after this event was fired,
        // in order to ensure they weren't added to homebridge already. This event can also be used
        // to start discovery of new accessories.
        this.api.on('didFinishLaunching', async () => {
            log.debug('Executed didFinishLaunching callback');
            // Probed BEFORE the cameras are built so a misconfigured binary is named in the
            // log above the failures it causes, rather than below them. Bounded by its own
            // timeout so a binary on a stalled mount cannot hold up startup indefinitely.
            await this.checkFfmpeg();
            // run the method to discover / register your devices as accessories
            this.discoverDevices();
        });
        this.Characteristic = Object.defineProperty(this.api.hap.Characteristic, 'EcoMode', { value: this.EcoMode });
    }
    /**
     * Verify the resolved ffmpeg can do what this plugin needs, and say so plainly if not.
     *
     * Only warns — it never refuses to start. An unusable binary is the user's explicit
     * configuration, and silently substituting a different one would be harder to debug
     * than the failure itself. The default (bundled) binary is probed too: it is cheap,
     * and it catches a broken install rather than assuming the package is intact.
     */
    async checkFfmpeg() {
        const result = await (0, FfmpegPath_1.probeFfmpeg)(this.ffmpegPath);
        if (result.ok) {
            this.log.debug(`Using ffmpeg at ${this.ffmpegPath}`);
            return;
        }
        this.log.warn((0, FfmpegPath_1.describeProbeFailure)(result));
    }
    /**
     * This function is invoked when homebridge restores cached accessories from disk at startup.
     * It should be used to setup event handlers for characteristics and update respective values.
     */
    configureAccessory(accessory) {
        this.log.info('Loading accessory from cache:', accessory.displayName);
        // add the restored accessory to the accessories cache so we can track if it has already been registered
        this.accessories.push(accessory);
    }
    /**
     * This is an example method showing how to register discovered accessories.
     * Accessories must only be registered once, previously created accessories
     * must not be registered again to prevent "duplicate UUID" errors.
     */
    async discoverDevices() {
        var _a;
        if (!this.smartDeviceManagement)
            return;
        const devices = await this.smartDeviceManagement.list_devices();
        if (!devices)
            return;
        const deviceInfos = devices
            .map(device => {
            const uuid = this.api.hap.uuid.generate(device.getName());
            const category = (() => {
                if (device instanceof Doorbell_1.Doorbell)
                    return 18 /* this.api.hap.Categories.VIDEO_DOORBELL */;
                else if (device instanceof Camera_1.Camera)
                    return 17 /* this.api.hap.Categories.CAMERA */;
                else if (device instanceof Thermostat_1.Thermostat)
                    return 9 /* this.api.hap.Categories.THERMOSTAT */;
                else if (device instanceof UnknownDevice_1.UnknownDevice)
                    return 1 /* this.api.hap.Categories.OTHER */;
            })();
            return {
                device: device,
                uuid: uuid,
                category: category,
                existingAccessory: this.accessories.find(accessory => accessory.UUID === uuid)
            };
        });
        devices.filter(device => device instanceof Thermostat_1.Thermostat).forEach(thermostatDevice => {
            if (this.config.showFan) {
                const uuid = this.api.hap.uuid.generate(thermostatDevice.getName() + ' Fan');
                deviceInfos.push({
                    device: thermostatDevice,
                    uuid: uuid,
                    category: 3 /* this.api.hap.Categories.FAN */,
                    existingAccessory: this.accessories.find(accessory => accessory.UUID === uuid)
                });
            }
        });
        // loop over the discovered devices and register each one if it has not already been registered
        for (const deviceInfo of deviceInfos) {
            if (deviceInfo.category === 1 /* this.api.hap.Categories.OTHER */)
                continue;
            if (deviceInfo.existingAccessory) {
                this.log.info('Restoring existing accessory from cache:', deviceInfo.existingAccessory.displayName);
                // Sync the cached accessory's name with the device's current name.
                // A cached accessory keeps its creation-time displayName forever, so
                // without this a Google Home rename never reaches an already-registered
                // camera — getDisplayName() alone only affects newly-created ones.
                const desiredName = deviceInfo.category === 3 /* this.api.hap.Categories.FAN */
                    ? deviceInfo.device.getDisplayName() + ' Fan'
                    : deviceInfo.device.getDisplayName();
                if (desiredName !== 'Unknown' && deviceInfo.existingAccessory.displayName !== desiredName) {
                    this.log.info(`Renaming accessory '${deviceInfo.existingAccessory.displayName}' to '${desiredName}' (device name changed).`);
                    deviceInfo.existingAccessory.displayName = desiredName;
                    (_a = deviceInfo.existingAccessory.getService(this.api.hap.Service.AccessoryInformation)) === null || _a === void 0 ? void 0 : _a.setCharacteristic(this.api.hap.Characteristic.Name, desiredName);
                }
                // Older versions stored the device here. Nothing reads it, and Homebridge writes the
                // context to the accessory cache on disk, where it carried the Google API client
                // and with it the OAuth client secret and refresh token. Drop it from caches that
                // still have it; the update below saves the cache without it.
                delete deviceInfo.existingAccessory.context.device;
                switch (deviceInfo.category) {
                    case 18 /* this.api.hap.Categories.VIDEO_DOORBELL */:
                        new DoorbellAccessory_1.DoorbellAccessory(this.api, this.log, this, deviceInfo.existingAccessory, deviceInfo.device);
                        break;
                    case 17 /* this.api.hap.Categories.CAMERA */:
                        new CameraAccessory_1.CameraAccessory(this.api, this.log, this, deviceInfo.existingAccessory, deviceInfo.device);
                        break;
                    case 9 /* this.api.hap.Categories.THERMOSTAT */:
                        new ThermostatAccessory_1.ThermostatAccessory(this.api, this.log, this, deviceInfo.existingAccessory, deviceInfo.device);
                        break;
                    case 3 /* this.api.hap.Categories.FAN */:
                        new FanAccessory_1.FanAccessory(this.api, this.log, this, deviceInfo.existingAccessory, deviceInfo.device);
                        break;
                }
                // update accessory cache with any changes to the accessory details and information
                this.api.updatePlatformAccessories([deviceInfo.existingAccessory]);
            }
            else {
                switch (deviceInfo.category) {
                    case 18 /* this.api.hap.Categories.VIDEO_DOORBELL */:
                        const doorbellPlatformAccessory = this.getPlatformAccessory(deviceInfo.device, deviceInfo.device.getDisplayName(), deviceInfo.uuid, 18 /* this.api.hap.Categories.VIDEO_DOORBELL */);
                        new DoorbellAccessory_1.DoorbellAccessory(this.api, this.log, this, doorbellPlatformAccessory, deviceInfo.device);
                        this.api.registerPlatformAccessories(Settings_1.PLUGIN_NAME, Settings_1.PLATFORM_NAME, [doorbellPlatformAccessory]);
                        break;
                    case 17 /* this.api.hap.Categories.CAMERA */:
                        const cameraPlatformAccessory = this.getPlatformAccessory(deviceInfo.device, deviceInfo.device.getDisplayName(), deviceInfo.uuid, 17 /* this.api.hap.Categories.CAMERA */);
                        new CameraAccessory_1.CameraAccessory(this.api, this.log, this, cameraPlatformAccessory, deviceInfo.device);
                        this.api.registerPlatformAccessories(Settings_1.PLUGIN_NAME, Settings_1.PLATFORM_NAME, [cameraPlatformAccessory]);
                        break;
                    case 9 /* this.api.hap.Categories.THERMOSTAT */:
                        let thermostatPlatformAccessory = this.getPlatformAccessory(deviceInfo.device, deviceInfo.device.getDisplayName(), deviceInfo.uuid, 9 /* this.api.hap.Categories.THERMOSTAT */);
                        new ThermostatAccessory_1.ThermostatAccessory(this.api, this.log, this, thermostatPlatformAccessory, deviceInfo.device);
                        this.api.registerPlatformAccessories(Settings_1.PLUGIN_NAME, Settings_1.PLATFORM_NAME, [thermostatPlatformAccessory]);
                        break;
                    case 3 /* this.api.hap.Categories.FAN */:
                        let fanPlatformAccessory = this.getPlatformAccessory(deviceInfo.device, deviceInfo.device.getDisplayName() + ' Fan', deviceInfo.uuid, 3 /* this.api.hap.Categories.FAN */);
                        new FanAccessory_1.FanAccessory(this.api, this.log, this, fanPlatformAccessory, deviceInfo.device);
                        this.api.registerPlatformAccessories(Settings_1.PLUGIN_NAME, Settings_1.PLATFORM_NAME, [fanPlatformAccessory]);
                        break;
                }
            }
        }
    }
    getPlatformAccessory(device, name, uuid, category) {
        this.log.info('Adding new accessory:', name);
        const accessory = new this.api.platformAccessory(name || "Unknown Name", uuid, category);
        return accessory;
    }
}
exports.Platform = Platform;
//# sourceMappingURL=Platform.js.map