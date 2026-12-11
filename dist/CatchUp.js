"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CatchUp = void 0;
// One millisecond on RTP's 90kHz video clock.
const FRAME_SPACING = 90;
function timestamp(packet) {
    return packet.readUInt32BE(4);
}
/**
 * Prepares buffered RTP for a live view, so it can open on the newest keyframe we already hold
 * instead of waiting for the camera to send another.
 *
 * Everything since that keyframe has to go too, because later frames decode against earlier ones.
 * Sent with its own timestamps it would play at normal speed and leave the view that many seconds
 * behind for good, so the frames are moved to 1ms apart, ending at the newest one, which keeps
 * its time. The player runs straight through them and carries on live. Audio is dropped: it
 * cannot be hurried the same way.
 */
class CatchUp {
    constructor(snapshot) {
        this.moved = new Map();
        const video = snapshot.filter(entry => entry.kind === 'video' && entry.packet.length >= 12);
        if (video.length > 0) {
            // Signed differences, so the order survives the 32-bit clock wrapping.
            const reference = timestamp(video[video.length - 1].packet);
            const frames = Array.from(new Set(video.map(entry => timestamp(entry.packet))))
                .sort((a, b) => ((a - reference) | 0) - ((b - reference) | 0));
            const newest = frames[frames.length - 1];
            frames.forEach((frame, index) => {
                const target = (newest - (frames.length - 1 - index) * FRAME_SPACING) >>> 0;
                if (target !== frame)
                    this.moved.set(frame, target);
            });
        }
        this.entries = video.map(entry => ({ ...entry, packet: this.adjust(entry.packet) }));
    }
    /** Also for live packets: a late or retransmitted one can belong to a frame that was moved. */
    adjust(packet) {
        const target = packet.length >= 12 ? this.moved.get(timestamp(packet)) : undefined;
        if (target === undefined)
            return packet;
        // Packet buffers are shared with the ring and other subscribers.
        const copy = Buffer.from(packet);
        copy.writeUInt32BE(target, 4);
        return copy;
    }
}
exports.CatchUp = CatchUp;
//# sourceMappingURL=CatchUp.js.map