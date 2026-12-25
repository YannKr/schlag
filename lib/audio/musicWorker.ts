/** Entry file of the music worker. The work is in musicWorkerHost.ts. */

import { Mp3Encoder } from '@breezystack/lamejs';

import { createTrack } from '../music';
import { createWorkerHost } from './musicWorkerHost';
import type { FromWorker, ToWorker } from './musicProtocol';

// The app compiles with the DOM types, where `self` is a window.
const scope = self as unknown as {
  postMessage(message: FromWorker, transfer: ArrayBuffer[]): void;
  onmessage: ((event: { data: ToWorker }) => void) | null;
};

// A message to ourselves waits its turn behind messages from the page and,
// unlike setTimeout, is not slowed down.
const channel = new MessageChannel();
let pending: (() => void) | null = null;
channel.port1.onmessage = () => {
  const run = pending;
  pending = null;
  run?.();
};

scope.onmessage = ((handle) => (event: { data: ToWorker }) => handle(event.data))(
  createWorkerHost({
    createTrack,
    createEncoder: (sampleRate, kbps) => new Mp3Encoder(2, sampleRate, kbps),
    post: (message, transfer) => scope.postMessage(message, transfer),
    defer: (step) => {
      pending = step;
      channel.port2.postMessage(null);
    },
  }),
);
