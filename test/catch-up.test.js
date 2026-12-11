const test = require('node:test');
const assert = require('node:assert');

const {CatchUp} = require('../dist/CatchUp');

function rtp(sequence, timestamp, kind = 'video') {
    const packet = Buffer.alloc(20);
    packet[0] = 0x80;
    packet.writeUInt16BE(sequence & 0xffff, 2);
    packet.writeUInt32BE(timestamp >>> 0, 4);
    return {kind, packet, arrivalMs: sequence};
}

const times = entries => entries.map(entry => entry.packet.readUInt32BE(4));
const sequences = entries => entries.map(entry => entry.packet.readUInt16BE(2));

test('frames land 1ms apart, ending at the newest, with every packet in order', () => {
    const {entries} = new CatchUp([rtp(1, 90_000), rtp(2, 90_000), rtp(3, 96_000), rtp(4, 102_000), rtp(5, 102_000)]);
    assert.deepStrictEqual(times(entries), [101_820, 101_820, 101_910, 102_000, 102_000]);
    assert.deepStrictEqual(sequences(entries), [1, 2, 3, 4, 5]);
});

test('the newest frame and everything after it keep their own time', () => {
    const catchUp = new CatchUp([rtp(1, 90_000), rtp(2, 96_000)]);
    const rest = rtp(3, 96_000).packet;
    const next = rtp(4, 102_000).packet;
    assert.strictEqual(catchUp.adjust(rest), rest);
    assert.strictEqual(catchUp.adjust(next), next);
});

test('a late packet joins its moved frame', () => {
    const catchUp = new CatchUp([rtp(1, 90_000), rtp(3, 96_000), rtp(4, 102_000)]);
    assert.strictEqual(catchUp.adjust(rtp(2, 90_000).packet).readUInt32BE(4), 101_820);
});

test('the RTP clock wrapping does not reorder frames', () => {
    const {entries} = new CatchUp([rtp(1, 0xfffffff0), rtp(2, 5_984), rtp(3, 11_984)]);
    assert.deepStrictEqual(times(entries), [11_804, 11_894, 11_984]);
});

test('an out-of-order packet takes its own frame time', () => {
    const {entries} = new CatchUp([rtp(1, 90_000), rtp(3, 102_000), rtp(2, 96_000)]);
    assert.deepStrictEqual(times(entries), [101_820, 102_000, 101_910]);
});

test('audio is dropped and the shared buffers are left alone', () => {
    const first = rtp(1, 90_000);
    const {entries} = new CatchUp([first, rtp(2, 1, 'audio'), rtp(3, 96_000)]);
    assert.deepStrictEqual(sequences(entries), [1, 3]);
    assert.strictEqual(first.packet.readUInt32BE(4), 90_000);
});
