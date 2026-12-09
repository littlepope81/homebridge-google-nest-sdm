const test = require('node:test');
const assert = require('node:assert');

const {Thermostat} = require('../dist/sdm/Thermostat');

const log = {debug() {}, info() {}, warn() {}, error() {}};

// A thermostat in HEAT mode with Eco on: Google clears the setpoint trait and keeps the limits in Eco.
function makeThermostat({mode = 'HEAT', eco = 'MANUAL_ECO', setpoint = {}, rejectSetpointInEco = true} = {}) {
    const sent = [];
    const traits = {
        'sdm.devices.traits.ThermostatMode': {mode, availableModes: ['HEAT', 'COOL', 'HEATCOOL', 'OFF']},
        'sdm.devices.traits.ThermostatEco': {mode: eco, availableModes: ['OFF', 'MANUAL_ECO'], heatCelsius: 9, coolCelsius: 29},
        'sdm.devices.traits.ThermostatTemperatureSetpoint': setpoint,
    };
    const api = {enterprises: {devices: {executeCommand: async ({requestBody}) => {
        sent.push(requestBody.command.replace('sdm.devices.commands.', ''));
        // Like Google: setpoint changes are refused while Eco is on.
        if (rejectSetpointInEco && requestBody.command.includes('Setpoint') && traits['sdm.devices.traits.ThermostatEco'].mode !== 'OFF')
            throw new Error('FAILED_PRECONDITION');
        return {data: {results: {}}};
    }}}};
    const device = {name: 'enterprises/x/devices/t1', traits, parentRelations: [{displayName: 'Hall'}]};
    return {thermostat: new Thermostat(api, device, log), sent, traits};
}

test('in Eco, the target temperature is the Eco limit instead of an error', async () => {
    const {thermostat} = makeThermostat();
    assert.strictEqual(await thermostat.getTargetTemperature(), 9);
    assert.deepStrictEqual(await thermostat.getTargetTemperatureRange(), {heat: 9, cool: 29});
});

test('setting a temperature in Eco turns Eco off first, then sets heat', async () => {
    const {thermostat, sent, traits} = makeThermostat();
    await thermostat.setTargetTemperature(20);
    assert.deepStrictEqual(sent, ['ThermostatEco.SetMode', 'ThermostatTemperatureSetpoint.SetHeat']);
    assert.strictEqual(traits['sdm.devices.traits.ThermostatEco'].mode, 'OFF');
});

test('simultaneous writes (a scene) send only one Eco off', async () => {
    const {thermostat, sent} = makeThermostat({mode: 'HEATCOOL', setpoint: {heatCelsius: 18, coolCelsius: 25}});
    await Promise.all([
        thermostat.setTargetTemperatureRange(undefined, 19),
        thermostat.setTargetTemperatureRange(24, undefined),
    ]);
    assert.strictEqual(sent.filter(c => c === 'ThermostatEco.SetMode').length, 1);
    assert.strictEqual(sent.filter(c => c === 'ThermostatTemperatureSetpoint.SetRange').length, 2);
});

test('a heat-only range in HEAT mode sends SetHeat and nothing else', async () => {
    const {thermostat, sent} = makeThermostat({eco: 'OFF', setpoint: {heatCelsius: 18}});
    await thermostat.setTargetTemperatureRange(undefined, 21);
    assert.deepStrictEqual(sent, ['ThermostatTemperatureSetpoint.SetHeat']);
});

test('a refused command now surfaces as an error to HomeKit', async () => {
    const {thermostat} = makeThermostat({eco: 'OFF'});
    thermostat.smartdevicemanagement.enterprises.devices.executeCommand = async () => { throw new Error('boom'); };
    await assert.rejects(thermostat.setTargetTemperature(20));
});

test('switching mode to OFF leaves Eco alone', async () => {
    const {thermostat, sent} = makeThermostat();
    await thermostat.setMode('OFF');
    assert.deepStrictEqual(sent, ['ThermostatMode.SetMode']);
});
