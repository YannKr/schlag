# Class music engine

`createTrack(plan, options)` in `index.ts` returns a `Track`; call `next(frames)` until it returns null.

| File | Job |
|---|---|
| `types.ts` | Shared types |
| `plan.ts` | Free text or a `Sequence` to a `ClassPlan` |
| `planText.ts` | The words side of reading: vocabulary, spelling, units, style names |
| `planTree.ts` | The structure side of reading: clauses to a tree of segments and repeats |
| `planEdit.ts` | Changing a plan row by row, and the check of rows from outside the app |
| `export.ts` | Play log, file names, WAV |
| `grid.ts` | Plan to tempo grid: every section starts on beat one at its exact second |
| `dsp.ts` | Oscillators, filters, envelopes, reverb |
| `render.ts` | Events to audio in blocks, sidechain, master, limiter |
| `styles/*.ts` | One file per style: its sounds and how it writes a track |
| `index.ts` | `createTrack`, style list |
