/** The rendering side of the music player, with a small fake engine. */

import { createWorkerHost, toInt16 } from '@/lib/audio/musicWorkerHost';
import type { FromWorker, ToWorker, TrackSpec } from '@/lib/audio/musicProtocol';
import type { ClassPlan, Track, TrackOptions } from '@/lib/music/types';

const RATE = 1000;
const TOTAL = 60 * RATE;

const spec: TrackSpec = {
  plan: { title: 'T', segments: [{ kind: 'work', seconds: 60, label: 'Work', intensity: 1 }] },
  style: 'house',
  seed: 1,
  countdown: false,
};

/** Every sample is its own frame number, scaled, so gaps are easy to see. */
function createTrack(plan: ClassPlan, options: TrackOptions): Track {
  let frame = Math.round((options.from ?? 0) * RATE);
  return {
    plan,
    grid: { sections: [], seconds: 60, drops: [] },
    options: options as Track['options'],
    totalFrames: TOTAL,
    next(frames) {
      const n = Math.min(frames, TOTAL - frame);
      if (n <= 0) return null;
      const left = Float32Array.from({ length: n }, (_, i) => (frame + i) / TOTAL);
      frame += n;
      return { left, right: left.slice() };
    },
  };
}

function setup() {
  const posted: FromWorker[] = [];
  const queue: Array<() => void> = [];
  const encoded: number[] = [];
  const send = createWorkerHost({
    createTrack,
    createEncoder: () => ({
      encodeBuffer: (left) => {
        encoded.push(left.length);
        return new Uint8Array([encoded.length % 256]);
      },
      flush: () => new Uint8Array([255]),
    }),
    // Like postMessage, it takes the buffers away from the sender.
    post: (message, transfer) => posted.push(structuredClone(message, { transfer })),
    defer: (step) => queue.push(step),
  });
  const run = (steps = Infinity): void => {
    for (let i = 0; i < steps; i++) {
      const step = queue.shift();
      if (!step) return;
      step();
    }
  };
  const blocks = (stream: number) =>
    posted.filter((m) => m.type === 'block').filter((m) => m.stream === stream);
  return { posted, encoded, run, send, blocks };
}

const open = (stream: number, from: number, until: number, priority = 0): ToWorker => ({
  type: 'open',
  stream,
  spec,
  sampleRate: RATE,
  fromFrame: from,
  untilFrame: until,
  priority,
});

describe('createWorkerHost', () => {
  it('renders blocks that follow on, up to the wanted frame, then waits', () => {
    const { send, run, blocks } = setup();
    send(open(1, 5000, 6000));
    run();
    expect(blocks(1).map((b) => b.frame)).toEqual([5000, 5250, 5500, 5750]);
    expect(blocks(1)[1].left[0]).toBeCloseTo(5250 / TOTAL, 5);

    send({ type: 'extend', stream: 1, untilFrame: 6500, priority: 0 });
    run();
    expect(blocks(1)).toHaveLength(6);
  });

  it('serves the newest jump before older and less urgent work', () => {
    const { send, run, posted } = setup();
    send(open(1, 0, 20000));
    run(2);
    send(open(2, 30000, 30500, 1));
    send(open(3, 40000, 40500));
    posted.length = 0;
    run(2);
    // Said that it opened, then two blocks.
    expect(posted.map((m) => ('stream' in m ? m.stream : null))).toEqual([3, 3, 3]);
  });

  it('says when the track is over, and stops for a closed stream', () => {
    const { send, run, posted } = setup();
    send(open(1, TOTAL - 300, TOTAL + 5000));
    run();
    expect(posted[posted.length - 1]).toEqual({ type: 'end', stream: 1 });

    send(open(2, 0, 20000));
    run(3);
    send({ type: 'close', stream: 2 });
    posted.length = 0;
    run();
    expect(posted).toEqual([]);
  });

  it('encodes the track without the delay of the encoder and reports progress', () => {
    const { send, run, posted, encoded } = setup();
    send({ type: 'export', job: 7, spec, sampleRate: RATE, kbps: 192 });
    run();
    expect(encoded.reduce((a, b) => a + b, 0)).toBe(TOTAL - 1105);
    const last = posted[posted.length - 1];
    expect(last).toMatchObject({ type: 'file', job: 7 });
    expect(last.type === 'file' && last.data.length).toBe(encoded.length + 1);
    expect(posted.some((m) => m.type === 'progress' && m.done === 1)).toBe(true);
  });

  it('reports an engine error instead of dying', () => {
    const { posted } = setup();
    const send = createWorkerHost({
      createTrack: () => {
        throw new Error('no such style');
      },
      createEncoder: jest.fn(),
      post: (message) => posted.push(message),
      defer: (step) => step(),
    });
    send(open(1, 0, 1000));
    expect(posted).toEqual([{ type: 'error', stream: 1, message: 'no such style' }]);
  });
});

it('converts to 16 bits without wrapping round', () => {
  expect(Array.from(toInt16(new Float32Array([0, 1, -1, 1.5, -2])))).toEqual([
    0, 32767, -32767, 32767, -32767,
  ]);
});
