# Writing a style

A style is one file, `styles/<id>.ts`, exporting a `Style`. `styles/house.ts` is the model. You own the sounds, the harmony and the arrangement; the engine owns timing, mixing, loudness and the limiter.

```ts
import { filter, fadeEnds, noise, normalize, shape, stereo } from '../dsp';
import { kick, hat, clap, bass, pad } from '../instruments';
import { defineInstrument } from '../render';
import { buildUp, dropHit, fold, progression, type Chord, type Key, type Style } from '../style';

// Your own sound: a function from arguments to one stereo one-shot.
const zap = defineInstrument<{ tone: number }>('techno.zap', ({ tone }, { sampleRate, rng }) => {
  const sound = stereo(0.2, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'bandpass', (t) => tone * Math.exp(-t * 20) + 200, 6);
  shape(sound, sampleRate, (t) => Math.exp(-t / 0.05));
  fadeEnds(sound, sampleRate);
  return normalize(sound);
});

interface Song { key: Key; chords: Chord[] }

export const techno: Style<Song> = {
  id: 'techno', name: 'Techno', description: 'One line for the picker',
  bpm: { min: 128, ideal: 134, max: 140 },
  mix: { buses: { bass: { duck: 0.9 } }, push: 1 },
  song({ rng }) {
    const key: Key = { root: 57 + rng.int(0, 5), scale: 'minor' };
    return { key, chords: progression(key, rng.pick([[0, 5, 2, 6], [0, 3, 5, 4]])) };
  },
  compose(s, song) {
    if (s.kind === 'work') dropHit(s);
    for (let bar = 0; bar < s.bars; bar++) {
      const chord = song.chords[bar % 4];
      s.at(bar, 0, pad, { note: chord.notes, dur: s.bar }, { gain: 0.2, reverb: 0.3 });
      if (s.kind !== 'work') continue;
      s.pattern(bar, 'x...x...x...x...', kick, {});
      s.pattern(bar, '..x...x...x...x.', hat, { decay: 0.08 }, { gain: 0.3 });
      s.pattern(bar, '..x...x...x...x.', bass, { note: fold(chord.root, 31), dur: s.step * 1.8 }, { gain: 0.6 });
      s.at(bar, 10, zap, { tone: 3000 }, { bus: 'music', gain: 0.3, echo: 0.4 });
    }
    if (s.kind === 'rest' && s.next?.kind === 'work') buildUp(s, { bars: 4, note: song.key.root });
  },
};
```

`bpm` may also be `(rng) => range`, when the seed should choose between tempo families; `song` can read the result from `grid.sections[0].bpm`.

## The section writer, `s`

- Facts: `kind`, `section` (`intensity`, `workNumber`, `isLastWork`, `beats`), `bars` (the last may be short), `next`, `previous`, `nextWork`, `workCount`; seconds in `start`, `end`, `bar`, `beat`, `step` (a 16th). `phrases()` splits the section into eight-bar roles: main, add, strip, peak.
- `s.at(bar, step, instrument, args, options)`, `s.play(instrument, args, seconds, options)`, `s.endAt(...)` for risers, `s.pattern(bar, 'x.o-X9', ...)` for drums. Set `s.swing` first.
- Options: `gain`, `pan`, `reverb`, `echo` (sends, 0..1), `bus`, `duck` (a kick is 1), `ring` (play on into the next section), `until`.
- `s.automate(target, 'gain' | 'lowpass' | 'highpass', [[bar, value], ...])` on a bus or `'master'`. It resets by itself at the next section.
- `s.air(beats)` silences the end. `buildUp`, `dropHit`: ready-made drama, or write your own.
- Anything outside the section is dropped, and notes stop at its end, so loops never need bounds checks. Effects ring on.

## Rules

1. `compose` runs on demand, sometimes twice or out of order. Use only `s`, `song` and `s.rng`; keep no state between calls. No `Math.random`.
2. One-shots are cached by instrument id and arguments. Reuse argument values: round a cutoff to steps, vary `gain` instead of a `level` argument, use `take: bar % 3` for round robin. A new value every note is slow. Prefix your ids with the style name.
3. Instruments return seconds times `sampleRate` frames, start with energy on the first millisecond, and end faded.
4. Buses: `kick`, `drums`, `bass`, `music`, `fx`. A known drum or bass instrument finds its own; everything else goes to `music`, which has its lows cut.
5. Every work section is measured and played at -12.2 LUFS after the master, less when its intensity is low, so gains only set the balance inside it. `mix.level` is the style's usual gain in dB, used for a track's first second: leave it out while writing, then set it so nothing moves early on. Rests keep the gain of the work ahead: write them quieter and thinner. Aim for a drop 6 to 12 LU over the last two seconds of the rest.
6. Work must hit in full on its first sample: kick, bass and hook at bar 0, step 0.
7. Bass needs harmonics above 200 Hz to exist on a phone. Leave room for the kick with rhythm as well as ducking.
8. Vary by seed and by work number, and let one theme return, never note for note: `develop(rng, melody, round, move)` keeps its call and ending and changes the rest a little more each round. Move drums, fills and layers on as well (`__tests__/musicLong.test.ts` checks). Count rest chords back from the end so the last one leads to the first of the drop.

## Hearing it

```
cd <scratch>/music/tools/render
node render.mjs --style techno --plan plan.json --seed 1 --out x.wav [--from 55 --to 90] [--countdown]
```

It prints loudness per section, the jump at each drop, peak and speed. To ship, add the style to `STYLES` in `index.ts`.
