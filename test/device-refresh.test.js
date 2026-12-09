const test = require('node:test');
const assert = require('node:assert');

const {Thermostat} = require('../dist/sdm/Thermostat');

const log = {debug() {}, info() {}, warn() {}, error() {}};
const DAY = 24 * 60 * 60 * 1000;

function makeDevice(get) {
    const calls = {get: 0};
    const api = {enterprises: {devices: {get: async (...args) => { calls.get++; return get(...args); }}}};
    const device = {name: 'enterprises/x/devices/t1', traits: {'sdm.devices.traits.Temperature': {ambientTemperatureCelsius: 20}}};
    const thermostat = new Thermostat(api, device, log);
    thermostat.lastRefresh = Date.now() - DAY - 1000; // due for its daily refresh
    return {thermostat, calls};
}

test('a burst of reads shares one refresh and none of them waits on it', async () => {
    let release;
    const pending = new Promise(r => release = r);
    const {thermostat, calls} = makeDevice(async () => {
        await pending;
        return {data: {name: 'enterprises/x/devices/t1', traits: {'sdm.devices.traits.Temperature': {ambientTemperatureCelsius: 21}}}};
    });

    // The refresh is still outstanding, yet every read answers from the cached traits.
    const temps = await Promise.all([1, 2, 3, 4, 5].map(() => thermostat.getTemperature()));
    assert.deepStrictEqual(temps, [20, 20, 20, 20, 20]);
    assert.strictEqual(calls.get, 1);

    release();
    await thermostat.refreshing;
    assert.strictEqual(await thermostat.getTemperature(), 21);
    assert.strictEqual(calls.get, 1);
});

test('a failed refresh is retried after a few minutes, not on the next read', async () => {
    const {thermostat, calls} = makeDevice(async () => { throw Object.assign(new Error('quota'), {response: {status: 429}}); });

    await thermostat.getTemperature();
    await thermostat.refreshing;
    await thermostat.getTemperature();
    await thermostat.getTemperature();
    assert.strictEqual(calls.get, 1);

    thermostat.lastRefresh -= 5 * 60 * 1000 + 1000;
    await thermostat.getTemperature();
    assert.strictEqual(calls.get, 2);
});
