# Class music engine

`createTrack(plan, options)` in `index.ts` returns a `Track`; call `next(frames)` until it returns null.

| File | Job |
|---|---|
| `types.ts` | Shared types |
| `plan.ts` | Free text or a `Sequence` to a `ClassPlan` |
| `grid.ts` | Plan to tempo grid: every section starts on beat one at its exact second |
| `dsp.ts` | Oscillators, filters, envelopes, reverb |
| `render.ts` | Events to audio in blocks, sidechain, master, limiter |
| `styles/*.ts` | One file per style: its sounds and how it writes a track |
| `index.ts` | `createTrack`, style list |
