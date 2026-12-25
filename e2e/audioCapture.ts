import { type Page } from '@playwright/test';

/**
 * Record what the app sends to the audio destination. Every connection to
 * the destination is routed through a recording node first, so the record
 * is the final signal, after the app's own output bus.
 *
 * The recorder is an AudioWorklet: it runs on the audio thread and gets
 * every sample, however busy the page is. (A ScriptProcessorNode runs on
 * the main thread and drops blocks on a slow machine.) The context is held
 * suspended until the recorder is in place, so the first beep is on record.
 */
export async function installCapture(page: Page, sequence: unknown) {
  await page.addInitScript((seq) => {
    // react-native-mmkv on web: "<instance id>\\<key>" in localStorage.
    localStorage.setItem('schlag-storage\\schlag.sequences', JSON.stringify([seq]));

    const tap = {
      sampleRate: 0,
      blocks: [] as Array<{ frame: number; data: Float32Array }>,
      spoken: [] as string[],
    };
    (window as unknown as { __audioTap: typeof tap }).__audioTap = tap;

    const recorderSource = `
      registerProcessor('tap-recorder', class extends AudioWorkletProcessor {
        constructor() {
          super();
          this.buffer = new Float32Array(4096);
          this.filled = 0;
          this.startFrame = 0;
        }
        process(inputs) {
          const input = inputs[0] && inputs[0][0];
          if (this.filled === 0) this.startFrame = currentFrame;
          if (input) this.buffer.set(input, this.filled);
          else this.buffer.fill(0, this.filled, this.filled + 128);
          this.filled += 128;
          if (this.filled === this.buffer.length) {
            this.port.postMessage({ frame: this.startFrame, data: this.buffer.slice() });
            this.filled = 0;
          }
          return true;
        }
      });
    `;
    const recorderUrl = URL.createObjectURL(
      new Blob([recorderSource], { type: 'application/javascript' }),
    );

    const taps = new WeakMap<BaseAudioContext, AudioNode>();
    const connect = AudioNode.prototype.connect as (...args: unknown[]) => unknown;
    const NativeAudioContext = window.AudioContext;

    window.AudioContext = class extends NativeAudioContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        tap.sampleRate = this.sampleRate;

        const entry = this.createGain();
        connect.call(entry, this.destination);
        taps.set(this, entry);

        // Hold the context until the recorder listens.
        const resume = super.resume.bind(this);
        const ready = this.audioWorklet.addModule(recorderUrl).then(() => {
          const recorder = new AudioWorkletNode(this, 'tap-recorder', {
            numberOfInputs: 1,
            numberOfOutputs: 0,
          });
          recorder.port.onmessage = (e) => tap.blocks.push(e.data);
          connect.call(entry, recorder);
        });
        this.resume = () => ready.then(resume);
        void super.suspend().then(() => this.resume());
      }
    };

    AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
      const entry = taps.get(this.context);
      if (args[0] instanceof AudioDestinationNode && entry && this !== entry) {
        return connect.call(this, entry, ...args.slice(1));
      }
      return connect.apply(this, args);
    } as typeof AudioNode.prototype.connect;

    if (window.speechSynthesis) {
      const speak = window.speechSynthesis.speak.bind(window.speechSynthesis);
      window.speechSynthesis.speak = (utterance) => {
        tap.spoken.push(utterance.text);
        speak(utterance);
      };
    }
  }, sequence);
}
