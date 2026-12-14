const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

require('../dist/NodeCompat');
const {OAuth2Client} = require('google-auth-library');
const {SdmClient} = require('../dist/sdm/SdmClient');
const {describeApiError, isRateLimited} = require('../dist/sdm/ApiError');
const {Thermostat} = require('../dist/sdm/Thermostat');
const {Camera} = require('../dist/sdm/Camera');

let base;
const TOKEN = 'SECRET-ACCESS-TOKEN';

async function withServer(handler, run) {
    const requests = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            requests.push({method: req.method, url: req.url, headers: req.headers, body});
            const {status = 200, json, raw} = handler(req, requests.length);
            res.writeHead(status, {'content-type': raw ? 'image/jpeg' : 'application/json'});
            res.end(raw ?? JSON.stringify(json));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const root = `http://127.0.0.1:${server.address().port}/v1/`;
    const auth = new OAuth2Client('id', 'secret');
    auth.setCredentials({access_token: TOKEN, refresh_token: 'rt', expiry_date: Date.now() + 3600_000});
    try {
        await run({client: new SdmClient(auth, root), requests, root});
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

const googleError = (code, status, message) => ({status: code, json: {error: {code, status, message}}});

test('list, get and executeCommand call the SDM endpoints with the token', async () => {
    await withServer(req => ({json: req.url.endsWith('/devices') ? {devices: [{name: 'd1'}]} : req.method === 'POST' ? {results: {ok: 1}} : {name: 'd1'}}), async ({client, requests}) => {
        const {devices} = client.enterprises;
        assert.deepStrictEqual((await devices.list({parent: 'enterprises/p'})).data.devices, [{name: 'd1'}]);
        assert.strictEqual((await devices.get({name: 'enterprises/p/devices/d'})).data.name, 'd1');
        const command = {command: 'sdm.devices.commands.X', params: {a: 1}};
        assert.deepStrictEqual((await devices.executeCommand({name: 'enterprises/p/devices/d', requestBody: command})).data.results, {ok: 1});

        assert.deepStrictEqual(requests.map(r => `${r.method} ${r.url}`), [
            'GET /v1/enterprises/p/devices',
            'GET /v1/enterprises/p/devices/d',
            'POST /v1/enterprises/p/devices/d:executeCommand',
        ]);
        assert.ok(requests.every(r => r.headers.authorization === `Bearer ${TOKEN}`));
        assert.deepStrictEqual(JSON.parse(requests[2].body), command);
    });
});

test('a rate-limited command is recognised, not repeated, and described without the token', async () => {
    await withServer(() => googleError(429, 'RESOURCE_EXHAUSTED', 'Rate limited for the command.'), async ({client, requests}) => {
        const error = await client.enterprises.devices.executeCommand({name: 'd', requestBody: {command: 'x'}}).then(() => assert.fail(), e => e);
        assert.ok(isRateLimited(error));
        assert.strictEqual(describeApiError(error), 'HTTP 429: Rate limited for the command.');
        assert.ok(!describeApiError(error).includes(TOKEN));
        assert.strictEqual(requests.length, 1);
    });
});

test('an unavailable camera keeps its own message through Device.executeCommand', async () => {
    await withServer(() => googleError(400, 'FAILED_PRECONDITION', 'The camera is not available for streaming.'), async ({client}) => {
        const lines = [];
        const log = {debug() {}, info() {}, warn() {}, error: (...args) => lines.push(args.join(' '))};
        const device = new Thermostat(client, {name: 'enterprises/p/devices/d', traits: {}}, log);
        assert.strictEqual(await device.executeCommand('x', {}), undefined);
        assert.match(lines[0], /HTTP 400: The camera is not available for streaming\./);
        assert.ok(!lines.join().includes(TOKEN));
    });
});

test('a server error on a read is retried', async () => {
    await withServer((req, n) => n === 1 ? googleError(503, 'UNAVAILABLE', 'later') : {json: {name: 'd1'}}, async ({client, requests}) => {
        assert.strictEqual((await client.enterprises.devices.get({name: 'd'})).data.name, 'd1');
        assert.strictEqual(requests.length, 2);
    });
});

test('an event image is fetched byte for byte, and a failed one is logged', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80, 0xfe]);
    let fail = false;
    await withServer(req => req.method === 'POST' ? {json: {results: {url: `${base}img`, token: 'IMG'}}} : fail ? {status: 404, raw: 'no'} : {raw: jpeg}, async ({client, requests, root}) => {
        base = root;
        const errors = [];
        const log = {debug() {}, info() {}, warn() {}, error: (...args) => errors.push(args.join(' '))};
        const camera = new Camera(client, {name: 'd', traits: {}}, log);
        await camera.getEventImage('e1', new Date());
        assert.deepStrictEqual(camera.getCachedEventImage(), jpeg);
        assert.strictEqual(requests[1].headers.authorization, 'Basic IMG');
        fail = true;
        await camera.getEventImage('e2', new Date());
        assert.match(errors[0], /HTTP 404/);
    });
});


const webRtcCamera = (client, log) => new Camera(client, {
    name: 'enterprises/p/devices/d',
    traits: {'sdm.devices.traits.CameraLiveStream': {supportedProtocols: ['WEB_RTC']}},
    parentRelations: [{displayName: 'Front Door'}]
}, log);
const quietLog = {debug() {}, info() {}, warn() {}, error() {}};

test('a refused stream reports Google\'s reason and is not requested again for a while', async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
        await withServer(() => googleError(400, 'FAILED_PRECONDITION', 'The camera is not available for streaming.'), async ({client, requests}) => {
            const camera = webRtcCamera(client, quietLog);
            await assert.rejects(camera.generateStream('offer'), /Front Door Camera: HTTP 400: The camera is not available for streaming\./);
            assert.strictEqual(requests.length, 1);

            now += 3000;
            await assert.rejects(camera.generateStream('offer'), /refused one 3s ago .*not asking again for 7s/);
            assert.strictEqual(requests.length, 1);

            now += Camera.STREAM_REFUSED_WAIT_MS;
            await assert.rejects(camera.generateStream('offer'), /HTTP 400/);
            assert.strictEqual(requests.length, 2);
        });
    } finally {
        Date.now = realNow;
    }
});

test('a rate-limited stream waits longer, and a success clears the wait', async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    let limited = true;
    try {
        await withServer(() => limited
            ? googleError(429, 'RESOURCE_EXHAUSTED', 'Rate limited for the command.')
            : {json: {results: {answerSdp: 'answer', mediaSessionId: 'm', expiresAt: 'x'}}}, async ({client, requests}) => {
            const camera = webRtcCamera(client, quietLog);
            await assert.rejects(camera.generateStream('offer'), /HTTP 429/);
            now += Camera.STREAM_REFUSED_WAIT_MS;
            await assert.rejects(camera.generateStream('offer'), /not asking again/);
            assert.strictEqual(requests.length, 1);

            now += Camera.STREAM_RATE_LIMITED_WAIT_MS;
            limited = false;
            assert.strictEqual((await camera.generateStream('offer')).mediaSessionId, 'm');
            assert.strictEqual((await camera.generateStream('offer')).mediaSessionId, 'm');
            assert.strictEqual(requests.length, 3);
        });
    } finally {
        Date.now = realNow;
    }
});

test('a stream that fails without an answer from Google is not held back and leaks no token', async () => {
    const auth = new OAuth2Client('id', 'secret');
    auth.setCredentials({access_token: TOKEN, refresh_token: 'rt', expiry_date: Date.now() + 3600_000});
    const camera = webRtcCamera(new SdmClient(auth, 'http://127.0.0.1:1/v1/'), quietLog);
    for (let i = 0; i < 2; i++) {
        const error = await camera.generateStream('offer').then(() => assert.fail(), e => e);
        assert.match(error.message, /^Unable to start stream for Front Door Camera: /);
        assert.doesNotMatch(error.message, /not asking again/);
        assert.ok(!require('node:util').inspect(error).includes(TOKEN));
    }
});
