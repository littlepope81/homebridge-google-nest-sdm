const test = require('node:test');
const assert = require('node:assert');

const {Thermostat} = require('../dist/sdm/Thermostat');

const log = {debug() {}, info() {}, warn() {}, error() {}};
const SETPOINT = 'sdm.devices.traits.ThermostatTemperatureSetpoint';

function makeThermostat() {
    const device = {name: 'enterprises/x/devices/t1', traits: {
        'sdm.devices.traits.ThermostatMode': {mode: 'COOL', availableModes: ['HEAT', 'COOL', 'HEATCOOL', 'OFF']},
        'sdm.devices.traits.ThermostatEco': {mode: 'OFF', availableModes: ['OFF', 'MANUAL_ECO']},
        [SETPOINT]: {coolCelsius: 23.8},
    }};
    const thermostat = new Thermostat({}, device, log);
    const seen = [];
    thermostat.onTargetTemperatureChanged = t => seen.push(t);
    return {thermostat, seen};
}

const setpointEvent = (coolCelsius, msAgo) => ({
    timestamp: new Date(Date.now() - msAgo).toISOString(),
    resourceUpdate: {name: 'enterprises/x/devices/t1', traits: {[SETPOINT]: {coolCelsius}}},
});
const settle = () => new Promise(r => setImmediate(r));

test('a days-old redelivered event does not overwrite the state fetched at startup', async () => {
    const {thermostat, seen} = makeThermostat();
    thermostat.event(setpointEvent(24.2, 5 * 24 * 60 * 60 * 1000));
    await settle();
    assert.strictEqual(await thermostat.getTargetTemperature(), 23.8);
    assert.deepStrictEqual(seen, []);
});

test('an event older than the one already applied is ignored', async () => {
    const {thermostat, seen} = makeThermostat();
    thermostat.event(setpointEvent(22.0, -1000)); // newest
    thermostat.event(setpointEvent(25.0, 0));     // generated before it, delivered after
    await settle();
    assert.strictEqual(await thermostat.getTargetTemperature(), 22.0);
    assert.deepStrictEqual(seen, [22.0]);
});

test('current events still apply and reach HomeKit', async () => {
    const {thermostat, seen} = makeThermostat();
    thermostat.event(setpointEvent(21.5, 0));
    await settle();
    assert.strictEqual(await thermostat.getTargetTemperature(), 21.5);
    assert.deepStrictEqual(seen, [21.5]);
});

test('an event with no usable timestamp is applied, as before', async () => {
    const {thermostat} = makeThermostat();
    thermostat.event({timestamp: 'nonsense', resourceUpdate: {name: 'x', traits: {[SETPOINT]: {coolCelsius: 20}}}});
    assert.strictEqual(await thermostat.getTargetTemperature(), 20);
});
