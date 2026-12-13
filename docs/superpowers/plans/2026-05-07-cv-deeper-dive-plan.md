# CV Deeper Dive — Implementation Plan

**Spec**: `docs/superpowers/specs/2026-05-07-cv-deeper-dive-spec.md`
**Date**: 2026-05-07
**Status**: Drafted, not yet started

> **For agentic workers**: REQUIRED SUB-SKILL: use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to walk this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Use `superpowers:test-driven-development` for the analyzer phases — the test fixtures are designed to be written first.

---

## Read this first

- The spec is the source of truth for thresholds, edge cases, and policies. This plan is the *order of operations*.
- Each phase ships behind its own settings flag and is independently revertable. Phase 0 is the only required phase; 1–4 can ship in any order, though the recommended order is 1 → 2 → 3 → 4.
- The tech stack is already in place (`@mediapipe/tasks-vision`, `@shopify/react-native-skia`, `expo-speech`, `react-native-mmkv`). **No new runtime dependencies in phases 0–3.** Phase 4 *may* add `onnxruntime-web` but is optional.
- All new analyzers are framework-agnostic TypeScript classes in `lib/repTracking/analyzers/`. UI policy lives in `components/workout/`. Do not let UI knowledge bleed into `lib/`.
- Existing rep counter and camera pipeline are **not refactored**. The new analyzers consume the same landmark stream via a fan-out in `useRepTracking`.

---

## File map (all phases)

### New files

| Path | Phase | Purpose |
|---|---|---|
| `lib/repTracking/smoothing.ts` | 0 | 1€ filter for landmark x/y |
| `lib/repTracking/calibration.ts` | 0 | Camera-tilt detection (ankle-in-bottom-15% rule) |
| `lib/repTracking/analyzers/tempo.ts` | 1 | Eccentric/concentric/pause state machine + velocity decay |
| `lib/repTracking/analyzers/barPath.ts` | 3 | Bar trajectory tracker, RMS drift |
| `lib/repTracking/analyzers/faultRules.ts` | 2 | Per-fault rule definitions |
| `lib/repTracking/analyzers/faultClassifier.ts` | 2 | Rule dispatcher + per-rep flushing |
| `lib/repTracking/setAnalytics.ts` | 1 | In-memory aggregator across analyzers |
| `lib/repTracking/__bench__/analyzers.bench.ts` | 0 | Skipped Jest benchmark for performance budget |
| `hooks/useSetAnalytics.ts` | 1 | React bridge: pose stream → analyzers → state |
| `components/workout/CameraOverlay.web.tsx` | 3 | Skia bar-path + fault-glyph overlay |
| `components/workout/CameraOverlay.tsx` | 3 | Native stub returning null |
| `components/workout/PostSetReviewCard.tsx` | 1 | Inline review card after rest interval starts |
| `components/workout/TempoBadge.tsx` | 1 | Live ecc-pause-con-pause rep badge |
| `components/workout/useFaultCueGate.ts` | 2 | UI policy: 1 cue/rep, 1 TTS/3s |
| `__tests__/smoothing.test.ts` | 0 | 1€ filter unit tests |
| `__tests__/calibration.test.ts` | 0 | Tilt detection tests |
| `__tests__/tempo.test.ts` | 1 | Tempo state machine tests |
| `__tests__/setAnalytics.test.ts` | 1 | Aggregator tests |
| `__tests__/faultRules.test.ts` | 2 | Per-rule fixtures (positive + negative) |
| `__tests__/faultClassifier.test.ts` | 2 | Classifier dispatcher + per-rep flush tests |
| `__tests__/barPath.test.ts` | 3 | Bar-path math tests |
| `__tests__/cv-deeper-dive.spec.ts` | per phase | Playwright e2e (DOM smoke) |

### Modified files

| Path | Phase | Change |
|---|---|---|
| `types/settings.ts` | 0 | Add `tempoEnabled`, `tempoAdherenceEnabled`, `velocityDecayTtsEnabled`, `faultsEnabled`, `faultsTtsEnabled`, `barPathEnabled` |
| `constants/defaults.ts` | 0 | Defaults: all new toggles `false` |
| `types/interval.ts` | 1 | Optional `target_tempo?: [number, number, number, number]` |
| `lib/repTracking/exerciseProfiles.ts` | 0 | Add `primaryAngle: JointAngle` and `barProxy: 'wrist-mid' \| 'shoulder-mid' \| 'detector' \| null` to each profile |
| `lib/repTracking/types.ts` | 0 | Re-export new analyzer types; extend `ExerciseProfile` |
| `hooks/useRepTracking.ts` | 1 | Fan-out the same landmarks to set-analytics; expose set state |
| `components/IntervalEditSheet.tsx` | 1 | Add 4-slot tempo target picker (gated by `tempoEnabled`) |
| `app/workout/[id].tsx` | 1, 2, 3 | Render `<TempoBadge>`, `<CameraOverlay>`, `<PostSetReviewCard>` |
| `app/(tabs)/settings.tsx` | each phase | Add toggle row(s) for that phase's flags |

---

## Phases

### Phase 0 — Foundation (prep; ships invisible to users)

**Goal**: introduce the two new pure-logic modules (`smoothing.ts`, `calibration.ts`), extend `ExerciseProfile`, add all settings flags, and wire the benchmark harness. After phase 0, nothing in the UI is changed but every subsequent phase has its scaffolding ready.

#### Tasks

- [ ] **Task 0.1 — Add settings flags**
  - File: `types/settings.ts`
  - Add to `AppSettings`:
    ```ts
    tempoEnabled: boolean;
    tempoAdherenceEnabled: boolean;
    velocityDecayTtsEnabled: boolean;
    faultsEnabled: boolean;
    faultsTtsEnabled: boolean;
    barPathEnabled: boolean;
    ```
  - File: `constants/defaults.ts` — add all six as `false`.
  - Verify: `npx tsc --noEmit`
  - Commit: `feat(cv): add settings flags for CV deeper-dive features (default off)`

- [ ] **Task 0.2 — Extend `ExerciseProfile`**
  - File: `lib/repTracking/types.ts`
    ```ts
    export type BarProxy = 'wrist-mid' | 'shoulder-mid' | 'detector' | null;
    export interface ExerciseProfile {
      // ... existing fields
      primaryAngle: JointAngle;          // which joint angle drives tempo
      barProxy: BarProxy;
      barPathThresholds?: {              // optional per-profile override
        driftThreshold?: number;
        driftDwellMs?: number;
        suppressDriftWarning?: boolean;
      };
    }
    ```
  - File: `lib/repTracking/exerciseProfiles.ts` — fill in `primaryAngle` and `barProxy` for each existing profile:
    | type | primaryAngle | barProxy | suppressDriftWarning |
    | --- | --- | --- | --- |
    | squat | left hip-knee-ankle (joints[0]) | shoulder-mid | true |
    | deadlift | left shoulder-hip-knee (joints[0]) | wrist-mid | false |
    | bench | left shoulder-elbow-wrist | wrist-mid | false |
    | curl | right shoulder-elbow-wrist | null | n/a |
    | overhead_press | left shoulder-elbow-wrist | wrist-mid | false |
    | row | left shoulder-elbow-wrist | wrist-mid | false |
  - Verify: `npm test -- exerciseProfiles`
  - Commit: `feat(cv): extend ExerciseProfile with primaryAngle and barProxy`

- [ ] **Task 0.3 — Implement 1€ filter (`smoothing.ts`)**
  - File: `lib/repTracking/smoothing.ts`
  - Class `OneEuroFilter` with `filter(value: number, t: number): number`. Reference implementation: https://gery.casiez.net/1euro/
  - Defaults: `minCutoff = 1.0`, `beta = 0.007`, `dCutoff = 1.0`. Tunable via constructor.
  - Class `LandmarkSmoother` wrapping a `Map<landmarkIndex, [OneEuroFilter, OneEuroFilter]>` for x/y. Skip z (we never use it).
  - Reset method clears the map.
  - File: `__tests__/smoothing.test.ts` — assert (a) constant-value input passes through unchanged after warm-up, (b) step input is smoothed (immediate value < step), (c) reset clears state.
  - Verify: `npm test -- smoothing`
  - Commit: `feat(cv): add 1€ filter for landmark smoothing`

- [ ] **Task 0.4 — Implement camera-tilt hint (`calibration.ts`)**
  - File: `lib/repTracking/calibration.ts`
  - Pure function `detectTilt(landmarks): 'ok' | 'tilt-up' | 'unknown'`:
    - `unknown` if either ankle has visibility < 0.5
    - `tilt-up` if `min(landmark[27].y, landmark[28].y) < 0.85`
    - `ok` otherwise
  - File: `__tests__/calibration.test.ts` — fixtures for each branch.
  - Verify: `npm test -- calibration`
  - Commit: `feat(cv): add camera-tilt detection for floor-mounted phone hint`

- [ ] **Task 0.5 — Benchmark harness**
  - File: `lib/repTracking/__bench__/analyzers.bench.ts`
  - Skipped by default in CI (`describe.skip`). When un-skipped locally, runs each analyzer against a synthetic 1000-frame sequence and asserts per-frame ms is under the budget from the spec.
  - Verify: `npm test -- analyzers.bench` (skipped, runs in 0ms)
  - Commit: `feat(cv): add skipped performance benchmark for analyzer pipeline`

- [ ] **Task 0.6 — Capture pose-landmark fixtures from real video** (added per Gemini #1 of spec critique)
  - Record ~30s each of: clean squat, deadlift, bench, OHP, curl, and one "obviously bad" squat with knee cave, in front of a real webcam.
  - Run a one-off script that drives the captured frames through MediaPipe and dumps the landmark stream as gzipped JSON into `__tests__/__fixtures__/pose/`. Do **not** commit the source video; only the landmark output.
  - Phase 2 rule tests use these fixtures alongside synthetic ones.
  - Commit: `test(cv): pose-landmark fixtures from real video for rule tuning`

- [ ] **Task 0.7 — CV debug script**
  - File: `scripts/debug-cv.ts` (run via `tsx` or `ts-node`)
  - Reads a fixture file from 0.6 and pretty-prints fault firings + tempo events to terminal as the frames stream past.
  - Useful for "why didn't valgus fire on rep 3" debugging.
  - Add npm script: `"debug:cv": "tsx scripts/debug-cv.ts"`.
  - Commit: `feat(cv): debug script for replaying landmark fixtures`

- [ ] **Task 0.8 — Non-blocking CI benchmark gate**
  - GitHub Actions job `cv-bench.yml` runs the bench on every PR, posts timings as a PR comment via `actions/github-script`. Does not fail the build.
  - Commit: `ci: post CV analyzer bench timings on PR`

- [ ] **Task 0.9 — Calibration hint UI** (added per Gemini #2 of plan critique)
  - File: `components/workout/CalibrationHint.tsx`
    - Inline banner component. Subscribes to landmarks via the fan-out from Task 0.10.
    - Renders "Tilt camera up so feet are visible" when `detectTilt` returns `'tilt-up'` for ≥ 1 second.
    - Auto-dismisses after 5 seconds of `'ok'` or on tap.
    - Respects `reduceMotion`.
  - Wire into `app/workout/[id].tsx` above the `<CameraPreview>` (so it sits in the visual hierarchy near the camera feed).
  - Commit: `feat(cv): show camera-tilt hint when feet are out of frame`

- [ ] **Task 0.10 — `useRepTracking` fan-out subscriber API** (moved from Phase 1 per Gemini #4)
  - File: `hooks/useRepTracking.ts`
    - Add `landmarkSubscribersRef = useRef<Set<(landmarks, t) => void>>(new Set())`.
    - Add a stable `registerLandmarkSubscriber(fn): () => void` returned from the hook (or surfaced via a small context if more than one consumer needs it).
    - In `onLandmarks`, after the existing rep counter call, iterate subscribers and invoke each with landmarks and `performance.now()`.
    - Strict-mode safe: subscribers register/unregister via `useEffect` with cleanup; double-registration is idempotent because `Set` membership is by identity.
  - File: `__tests__/useRepTracking.subscribe.test.ts`
    - Test register / unregister / strict-mode double-mount idempotency.
  - Existing rep counter tests must still pass.
  - Verify: `npm test`
  - Commit: `feat(cv): add landmark subscriber fan-out from useRepTracking`

#### Verification (Phase 0)

```bash
npm test                # all tests pass, no new failures
npx tsc --noEmit        # no type errors
npm run lint            # no new lint errors
```

Manual: open the app — nothing should look different.

#### Rollback

`git revert` the phase 0 commits. The new files have no callers in phase 0; reverting them deletes them cleanly.

#### Estimated effort

**3 dev-days** (foundation work expanded after Gemini's plan critique: includes fixture capture, debug script, calibration hint UI, and fan-out subscriber moved up from Phase 1).

---

### Phase 1 — Tempo grading

**Why first**: pure derivative of the smoothed angle the rep counter already exposes. Lowest algorithmic risk; produces the most legible UI (numbers); also produces the velocity-decay cue which is the highest-value-per-line-of-code feature in the bundle.

#### Tasks

- [ ] **Task 1.1 — Tempo state machine** (TDD)
  - File: `__tests__/tempo.test.ts` (write first)
    - Synthetic ramp-and-hold angle traces driving each phase transition: idle → top_pause → eccentric → bottom_pause → concentric → top_pause + emit.
    - Inverted exercise (OHP) test with reversed angle direction.
    - Velocity-noise test: single-frame spike must not flip phase.
    - Adherence math test (separate fixture).
    - Velocity-decay test: 4 reps where rep 4's concentric is 1.30× the median of reps 2–3 — assert `velocity_decay` event emitted exactly once.
  - File: `lib/repTracking/analyzers/tempo.ts`
    - Class `TempoGrader(profile, options?)` with `processFrame(landmarks, t): RepTempo | null` returning a record on rep completion only.
    - Internal state: `phase`, `phaseStartTime`, `lastAngle`, `lastT`, per-component accumulator, `concentricHistory: number[]`.
    - `ε = 15 deg/s`, `minDwellMs = 150` for phase flip; both overridable via `options`.
    - On rep complete, also evaluate velocity-decay and return optional `{ tempo: RepTempo, velocityDecay: boolean }`.
    - `reset()` clears state (called on interval change).
  - Verify: `npm test -- tempo` — all green
  - Commit: `feat(cv): tempo state machine with velocity-decay detection`

- [ ] **Task 1.2 — Set analytics aggregator**
  - File: `__tests__/setAnalytics.test.ts` (write first)
    - Record one rep tempo, assert it shows up.
    - Record across two reps with one fault (use mock fault later in phase 2 — for phase 1 the fault list stays empty).
    - `freezeForReview()` returns immutable snapshot; `clearForNextSet()` resets.
  - File: `lib/repTracking/setAnalytics.ts`
    - Class `SetAnalytics` with methods:
      - `recordTempo(rep: RepTempo)`
      - `recordVelocityDecay(repIndex)`
      - `recordBarPath(rep: RepBarPath)` (used in phase 3; harmless no-op interface here)
      - `recordFault(record: RepFaultRecord)` (used in phase 2)
      - `freezeForReview(): SetSnapshot`
      - `clearForNextSet()`
  - Verify: `npm test -- setAnalytics`
  - Commit: `feat(cv): add SetAnalytics aggregator (tempo only in phase 1)`

- [ ] **Task 1.3 — Bridge hook**
  - File: `hooks/useSetAnalytics.ts`
    - Owns refs to `TempoGrader` and `SetAnalytics` instances.
    - Subscribes to the same landmark stream as `useRepTracking` (fan-out — see task 1.4).
    - Returns `{ latestTempo, velocityDecayActive, snapshot }` for UI.
    - Resets analyzer + clears analytics on interval change (mirror `useRepTracking`).
    - On rest-interval entry: `freezeForReview` and surface in return.
  - Note: this hook does not own the camera or the rep counter. It receives landmarks from `useRepTracking` via a ref-stable callback.
  - Verify: typecheck only at this point.

- [ ] **Task 1.3a — Register tempo subscriber** (was old Task 1.4; the fan-out itself moved to Phase 0 Task 0.10)
  - File: `hooks/useSetAnalytics.ts`
    - Use the `registerLandmarkSubscriber` API from Task 0.10. Pass landmarks + timestamp into the `TempoGrader` instance.
    - Wrap registration in `useEffect` with cleanup that calls the returned unregister function.
  - Verify: live tempo updates while running a workout.
  - Commit: `feat(cv): wire tempo grader to landmark fan-out`

- [ ] **Task 1.5 — Tempo target picker in IntervalEditSheet**
  - File: `types/interval.ts` — add `target_tempo?: [number, number, number, number]`.
  - File: `components/IntervalEditSheet.tsx` — when `settings.tempoEnabled`, render a row "Target tempo" with four inline number-pickers (0.0–9.5 in 0.5s steps, "0" = no target). Save via existing `onSave`.
  - Hide the row entirely when `!settings.tempoEnabled` to avoid confusing users who haven't opted in.
  - Verify: `npm test`, manual check sheet renders.
  - Commit: `feat(cv): tempo target picker in interval editor`

- [ ] **Task 1.6 — TempoBadge component**
  - File: `components/workout/TempoBadge.tsx`
    - Props: `latestTempo: RepTempo | null`, `adherenceEnabled: boolean`, `reduceMotion: boolean`, `textColor: string`.
    - Renders `2.1-0.4-1.2-0.0` in mono. Color graded only when `adherenceEnabled`.
    - Animates new rep entry by fading in (skipped under reduce-motion).
  - Visual smoke test in workout screen.

- [ ] **Task 1.7 — Wire badge + velocity-decay flash into workout screen**
  - File: `app/workout/[id].tsx`
    - Read `useSetAnalytics(timerLoop.tickData)`.
    - Render `<TempoBadge>` next to `<RepCountDisplay>` when `settings.tempoEnabled` and an active exercise is set.
    - On `velocityDecayActive` true (a transient flag, ~600ms), flash the rep count in amber. Use existing `intensity` system if it has a color-flash primitive; otherwise wrap `<RepCountDisplay>` in a tiny dedicated animator.
    - If `settings.velocityDecayTtsEnabled`, call `speechEngine.speakPreview('Slowing down')` on the rising edge.
  - Verify: load app, enable `cameraEnabled` + `tempoEnabled`, run a workout in front of the camera, see live tempo numbers update each rep.
  - Commit: `feat(cv): integrate tempo badge and velocity-decay cue into workout screen`

- [ ] **Task 1.8 — Settings UI**
  - File: `app/(tabs)/settings.tsx` — add a "Tempo grading" section (web-only, gated like the existing camera section). Sub-rows:
    - "Show tempo grading" → `tempoEnabled`
    - When tempo is on: "Adherence color grading" → `tempoAdherenceEnabled`, "Speak fatigue cue" → `velocityDecayTtsEnabled`
  - Verify: `npx tsc --noEmit`
  - Commit: `feat(cv): tempo grading settings section`

- [ ] **Task 1.9 — Post-set review card (tempo-only)**
  - File: `components/workout/PostSetReviewCard.tsx`
    - Renders when the workout transitions into a rest interval.
    - Phase 1 content: bar histogram of measured eccentric and concentric times, "Avg adherence: 0.82" (when target was set), "Best concentric: 1.1s, Slowest: 1.6s."
    - Dismisses on rest-interval end or on tap.
    - Cross-platform component (no Skia required for this; use simple SVG bars or RN Views).
  - Wire into `app/workout/[id].tsx` — render when `tickData.isRestBetweenSets` is true and a snapshot exists.
  - Phase 2 and 3 will extend this card with fault summary and bar-path overlay.
  - Commit: `feat(cv): post-set review card (tempo only)`

- [ ] **Task 1.10 — Confirm no MMKV persistence (in-memory only)**
  - This task exists to make the design decision explicit so the implementer doesn't accidentally extend `sessionStore`.
  - **Do not** add CV fields to `types/session.ts`, `lib/storage.ts`, or `stores/sessionStore.ts`.
  - **Do not** call `saveSessions` with set-analytics data.
  - In `useSetAnalytics`, the `freezeForReview` snapshot is held only in component state; it disappears on next work-interval start.
  - Document this in a top-of-file comment in `lib/repTracking/setAnalytics.ts`:
    ```ts
    // v1: in-memory only. Per-set analytics live for the duration of one set
    // and are cleared on the next work interval. Cross-session persistence is
    // a follow-up spec (see CV-deeper-dive spec, "Out of scope").
    ```
  - No commit (this is a non-task; it's documentation of *what not to do*).

#### Verification (Phase 1)

```bash
npm test                                  # all unit tests pass
npx tsc --noEmit                          # no type errors
npx playwright test cv-deeper-dive.spec   # if e2e written; otherwise:
npx expo start --web                      # manual smoke
```

Manual QA checklist (web only):

1. Settings → enable Camera → enable Tempo grading. Verify rows appear.
2. Build a sequence with a Squat interval. Set target tempo `3-1-1-0`.
3. Start workout. Camera permission prompt appears.
4. Do 3 squats. Verify tempo badge updates each rep with 4 numbers.
5. Verify a deliberately slow 4th rep flashes the rep count amber (velocity decay).
6. After interval ends, verify post-set review card shows.
7. Toggle adherence color grading off. Verify badge becomes monochrome.
8. Toggle tempo off entirely. Verify badge and review card disappear.

#### Rollback

Each commit is independent. To turn off the whole phase: set `tempoEnabled` default to `false` (already is) and ship — no UI surfaces. To remove code: revert phase 1 commits in order; only `useRepTracking.ts` has a non-trivial change (the fan-out), and reverting it just removes the registration API, which has no other consumers in phase 1.

#### Estimated effort

**3 dev-days** (the state machine and tests are the bulk; UI work is straightforward given existing patterns).

---

### Phase 2 — Form-fault classifier (rule-based)

**Why second**: same pose stream, but rules are independent of bar path. Self-contained; ships even if phase 3 slips.

#### Tasks

- [ ] **Task 2.1 — Fault rules (TDD, per rule)**
  - File: `__tests__/faultRules.test.ts` (write first)
    - For each rule (knee_valgus, shallow_squat, elbow_flare, lumbar_hyperextension, elbow_drift, asymmetric_load): a positive case (rule fires) and a negative case (rule does not fire).
    - All synthetic landmark fixtures, no real video.
  - File: `lib/repTracking/analyzers/faultRules.ts`
    - One pure function per rule with the `FaultRule` signature from the spec.
    - Returns `null` when not applicable to the supplied profile (caller dispatches based on `profile.type`).
    - Thresholds are module-level constants documented with a one-line citation each.
  - Verify: `npm test -- faultRules`
  - Commit: `feat(cv): rule-based fault detection rules`

- [ ] **Task 2.2 — FaultClassifier**
  - File: `__tests__/faultClassifier.test.ts` (write first)
    - One-fault-per-rep gate: feed two firings of the same rule in one rep, assert only one record at rep flush.
    - Multiple-fault-per-rep: two different faults in the same rep both flush.
    - Visibility dropout: prior armed state is preserved.
    - Rep boundary: working state cleared after flush.
  - File: `lib/repTracking/analyzers/faultClassifier.ts`
    - Class `FaultClassifier(profile)`. Holds per-rep working state: `frameIndex`, `minAngle`, `maxAngle`, `armed: Map<FaultId, Fault>`, `repStartShoulderHipKneeAngle`, etc.
    - `processFrame(landmarks, repPhase, primaryAngle, t): null` — emits nothing per frame; mutates internal state.
    - `flushRep(repIndex): RepFaultRecord` — called by the bridge hook on rep boundary.
    - `reset()` clears everything (called on interval change).
    - Important: this class **emits all armed faults** for a rep. UI policy lives in `useFaultCueGate`.
  - Verify: `npm test -- faultClassifier`
  - Commit: `feat(cv): FaultClassifier dispatcher with per-rep flushing`

- [ ] **Task 2.3 — Cue gate (UI-side policy)**
  - File: `components/workout/useFaultCueGate.ts`
    - Hook `useFaultCueGate(records, options): { activeVisualCues, lastTtsAt }`
    - Visual cue: at most one `(repIndex, faultId)` shown simultaneously, dwells 800ms.
    - TTS: at most one per rep across all faults; at most one per 3s across the set.
    - Returns a list of `{ faultId, message, expiresAt }` for the overlay to render.
  - Tests: light unit tests on the gate logic (deterministic clock).
  - Commit: `feat(cv): fault cue rate-limit policy hook`

- [ ] **Task 2.4 — Wire into useSetAnalytics**
  - File: `hooks/useSetAnalytics.ts`
    - Add a `FaultClassifier` ref. Process per-frame in the registered subscriber callback.
    - On rep boundary (detected by watching `repCounter.repCount` from the existing `useRepTracking`), call `flushRep` and pass to `useFaultCueGate` + `setAnalytics.recordFault`.
  - Note: rep boundary detection uses the rep count integer changing — observe `tickData.repTracking.repCount` from props passed in.

- [ ] **Task 2.5 — Camera overlay glyphs**
  - File: `components/workout/CameraOverlay.web.tsx` (skeleton at this phase — full bar path lands in phase 3)
    - Renders only fault glyphs in phase 2: a small red dot + label near the offending joint, fading out per the gate's `expiresAt`.
    - Uses Skia `<Canvas>` already available.
  - File: `components/workout/CameraOverlay.tsx` — native stub returning `null`.
  - Wire into `app/workout/[id].tsx`: render when `settings.faultsEnabled`.

- [ ] **Task 2.6 — Settings UI**
  - File: `app/(tabs)/settings.tsx` — "Form fault detection" section (web-only):
    - "Enable form faults" → `faultsEnabled`
    - "Speak fault cues" → `faultsTtsEnabled` (visible when faults are on)
  - Commit: `feat(cv): form-fault detection settings`

- [ ] **Task 2.7 — Post-set review card extension**
  - File: `components/workout/PostSetReviewCard.tsx`
    - Add a "Form notes" section listing faults grouped by rep: e.g., "Rep 3: knees caved." If no faults, show "No issues detected."
  - Commit: `feat(cv): fault summary in post-set review card`

- [ ] **Task 2.8 — Real-world threshold tuning buffer** (added per Gemini final warning)
  - Capture pose fixtures from 5 real workouts (different lighting / camera positions / body types if possible). Use the same script as Task 0.6.
  - Replay each fault rule against these fixtures.
  - Produce a tuning report: per-rule false-positive rate (clean reps that fired) and false-negative rate (bad reps that didn't fire).
  - Acceptance gate: any rule with FP rate > 30% on clean reps is either re-tuned or hidden behind a sub-toggle. Document the tuned thresholds in `faultRules.ts` with the rationale.
  - This is real engineering, not synthetic-fixture work; budget time for it.
  - Commit: `chore(cv): tune fault rules from real-world fixtures (FPRs documented)`

#### Verification (Phase 2)

```bash
npm test                                  # all unit tests pass
npx tsc --noEmit
npx expo start --web                      # manual
```

Manual QA checklist:

1. Enable camera + faults. Start a squat workout.
2. Deliberately let knees cave inward at the bottom of a squat. Verify red glyph + label appears within ~400ms; verify TTS speaks "knees out" if `faultsTtsEnabled`.
3. Do a clean rep. Verify no glyph fires.
4. Stop short of parallel. Verify "shallow" glyph fires once at the turnaround.
5. Two faults in one rep (cave + shallow): verify both visual glyphs fire but at most one TTS plays.
6. After interval, review card shows "Rep 2: knees, shallow" or similar.

#### Rollback

`faultsEnabled = false` ships everything dark. Revert task 2.5+2.7 to remove UI; analyzers in `lib/` can stay (no consumers).

#### Estimated effort

**4 dev-days** (rules need careful thresholds and a lot of fixture data; the classifier itself is straightforward).

---

### Phase 3 — Bar-path tracker (wrist proxy)

**Why third**: rendering work is heavier (Skia path), and this phase produces the most photogenic demo, so we hold it for last in the phase 1–3 sequence to protect the foundation.

#### Tasks

- [ ] **Task 3.1 — BarPathTracker (TDD)**
  - File: `__tests__/barPath.test.ts` (write first)
    - Synthetic 100-frame straight vertical line: `rmsLateral` ≈ 0.
    - Synthetic line with 10% lateral wave: `rmsLateral` matches expected.
    - Visibility dropouts: gaps in path, no crash.
    - Rep increment finalizes a path and resets the in-progress buffer.
    - Ring-buffer cap: append 700 points, assert only 600 are kept and the rms is computed against the kept set.
  - File: `lib/repTracking/analyzers/barPath.ts`
    - Class `BarPathTracker(profile)`.
    - `processFrame(landmarks, repCount, t): void`.
    - `finalizeRep(repIndex): RepBarPath | null` — called by hook on rep boundary.
    - `freezeForReview(): RepBarPath[]`, `clear()`.
    - Bar source seam: a private `getProxyPoint(landmarks, profile)` returning `BarPoint | null` based on `profile.barProxy`.
  - Verify: `npm test -- barPath`
  - Commit: `feat(cv): bar-path tracker with RMS lateral drift`

- [ ] **Task 3.2 — Wire into useSetAnalytics**
  - File: `hooks/useSetAnalytics.ts` — same fan-out pattern as tempo and faults.

- [ ] **Task 3.3a — Coordinate mapping & path math** (split per Gemini #8)
  - File: `components/workout/CameraOverlay.web.tsx` (math layer only)
    - Project normalized landmark coordinates `[0,1]` to canvas pixel coordinates given the `<video>` element's measured `clientWidth` / `clientHeight`. Account for `objectFit: cover` letterboxing.
    - Use `react-native-skia`'s `Skia.Path.Make()` and update via `addPoly` between paints, *not* `useMemo` over a path object — Skia paths in `@shopify/react-native-skia` are mutable.
    - Build the path object incrementally: append new points each frame; reset on rep boundary.
    - Memoize so the canvas only repaints when the last point moves ≥ 1 pixel in canvas space, a fault fires, or a rep boundary changes.
    - Pure logic, no styling. Output is a Skia `Path` and a list of fault-glyph positions.
  - Tests: snapshot tests on the path data structure with fixture inputs.
  - Commit: `feat(cv): bar-path coordinate mapping and Skia path construction`

- [ ] **Task 3.3b — Visual styling & mirroring** (split per Gemini #8)
  - File: `components/workout/CameraOverlay.web.tsx` (rendering layer)
    - Render the path produced by 3.3a as Skia paint commands.
    - Glow effect on the in-progress head (`BlurMask`); finalized reps at 35% opacity.
    - Drift warning recolors the head red unless the active profile has `suppressDriftWarning: true` (squat).
    - Apply `isMirrored` flag to the canvas transform (not to landmark coords).
  - Verify: visual smoke — render path while doing reps.
  - Commit: `feat(cv): bar-path visual styling and mirror handling`

- [ ] **Task 3.4 — Settings UI**
  - File: `app/(tabs)/settings.tsx` — "Bar-path tracker" section:
    - "Show bar path" → `barPathEnabled`
  - Commit: `feat(cv): bar path tracker settings`

- [ ] **Task 3.5 — Post-set review card extension**
  - File: `components/workout/PostSetReviewCard.tsx`
    - Add a small inline preview rendering all reps' paths overlaid (use Skia or fall back to SVG `<path>`).
  - Commit: `feat(cv): bar-path overlay in post-set review`

- [ ] **Task 3.6 — (Stretch) Best-rep ghost**
  - File: `components/workout/CameraOverlay.web.tsx`
    - When `setPaths.length >= 2`, identify rep with min `rmsLateral` and render as 25% opacity ghost behind live path. ~1 day.
  - Optional; ship phase 3 without it if time-constrained.

#### Verification (Phase 3)

```bash
npm test                                  # all unit tests pass
npx tsc --noEmit
npx expo start --web                      # manual
```

Manual QA checklist:

1. Enable camera + bar path. Start a bench-press workout (wrist proxy).
2. Do 3 reps. Verify a glowing line traces the bar path live.
3. Do a deliberately drifting rep. Verify the head turns red (non-squat profile).
4. Switch to a squat sequence. Verify drift warning is silenced (drawing remains).
5. After interval, review card shows all rep paths overlaid.

#### Rollback

`barPathEnabled = false` ships dark. The Skia canvas mounts but renders nothing.

#### Estimated effort

**5 dev-days** without best-rep ghost; **6** with. Estimate raised from initial 3 days after Gemini correctly noted that coordinate mapping + Skia mutable-path patterns + post-set visual summary is heavier than it looks.

---

### Phase 4 — Bar-path tracker (barbell detection, OPTIONAL)

**Status**: Optional. Ship-decision is independent of phases 1–3.

#### Tasks (sketch only — full plan deferred until phase 3 ships)

- [ ] **Task 4.1 — Decision gate**
  - Confirm `pose_landmarker_lite` wrist proxy is insufficient for deadlift (collect anecdata from real workouts using phases 1–3).
  - If insufficient: proceed. Else: punt indefinitely.

- [ ] **Task 4.2 — Add `onnxruntime-web` dependency**
  - `npm install onnxruntime-web`
  - Add `'detector'` to the existing `BarProxy` type (already there from phase 0).

- [ ] **Task 4.3 — Source a barbell-plate detection model**
  - Candidates to evaluate: tiny YOLO-Nano fine-tuned on barbell-plate, or simpler color/contour-based detector.
  - Acceptance: ≥ 90% detection rate on a 30-second deadlift video, ≤ 30ms inference per frame on midrange laptop.

- [ ] **Task 4.4 — Implement detector**
  - File: `lib/repTracking/analyzers/barDetector.ts`
  - Pure class wrapping ORT session. On each frame, returns a `BarPoint | null`. Cache center across frames.
  - Add second source path in `BarPathTracker.getProxyPoint`.

- [ ] **Task 4.5 — Settings + fallback**
  - Add `barDetectorEnabled` (default false). When enabled, use detector; on failure, fall back to wrist proxy with a one-time warning.

- [ ] **Task 4.6 — Safari fallback**
  - WebGPU isn't universal. Detect support; fall back to WASM execution (slower) or disable detector entirely.

#### Verification (Phase 4)

- ≥ 90% detection rate on a held-out deadlift video.
- ≤ 30ms inference budget held.
- Falls back gracefully when WebGPU unavailable.

#### Rollback

`barDetectorEnabled = false` reverts to the wrist proxy. If the detector ships and blows the perf budget on real users, just default the flag back to off in a hotfix.

#### Estimated effort

**5 dev-days** if a usable open-source model exists; **untracked** if model fine-tuning is required.

---

## Verification per phase (summary)

| Phase | Unit tests | Type | Lint | Manual | Optional e2e |
|---|---|---|---|---|---|
| 0 | `npm test -- smoothing calibration exerciseProfiles` | `npx tsc --noEmit` | `npm run lint` | App still loads | n/a |
| 1 | `npm test -- tempo setAnalytics` | same | same | Tempo badge updates per rep | `cv-deeper-dive.spec.ts` tempo smoke |
| 2 | `npm test -- faultRules faultClassifier` | same | same | Fault glyphs fire on bad form | + fault smoke |
| 3 | `npm test -- barPath` | same | same | Path renders live; drift highlights non-squat | + bar-path smoke |
| 4 | Detector inference test | same | same | Deadlift video detection | n/a |

---

## Rollback / feature flags (overall)

| Flag | Default | Phase | Effect when off |
|---|---|---|---|
| `cameraEnabled` (existing) | false | 0 | Whole CV pipeline dark — no analyzers run. |
| `tempoEnabled` | false | 1 | TempoBadge hidden, target picker hidden. Velocity decay also off. |
| `tempoAdherenceEnabled` | false | 1 | Badge shows raw tuple, no color grading. |
| `velocityDecayTtsEnabled` | false | 1 | Visual amber flash still fires; speech does not. |
| `faultsEnabled` | false | 2 | No glyphs, no fault TTS, post-set fault section hidden. |
| `faultsTtsEnabled` | false | 2 | Visual cues still fire; speech does not. |
| `barPathEnabled` | false | 3 | Skia overlay dark; no path rendered. |
| `barDetectorEnabled` (phase 4 only) | false | 4 | Wrist proxy used. |

Every phase is reversible by flipping its flag default. Code can stay; storage is untouched.

---

## Estimated effort (whole bundle)

| Phase | Effort | Notes |
|---|---|---|
| 0 | 3 dev-days | Foundation + fan-out + calibration hint UI + fixtures |
| 1 | 3.5 dev-days | Tempo + velocity decay + review card |
| 2 | 5 dev-days | Six rules + real-world tuning buffer (Task 2.8) |
| 3 | 5 dev-days | Skia rendering split into 3.3a / 3.3b |
| 4 | 5+ dev-days | Optional; depends on model availability |
| **Total (1–3)** | **16.5 dev-days** | Single-implementer, no parallelism |
| **Total (1–4)** | **21.5+ dev-days** | If phase 4 ships |

Add ~20% buffer for QA + design iteration cycles.

> **Reality check**: original draft estimated 11.5 days. After Gemini's plan critique surfaced the persistence non-task, calibration UI work, real-world tuning buffer, fan-out hoist, and the underestimated Skia work, the honest number is **closer to 17 days**. If that exceeds the time-box for this tech demo, **drop phase 3** (the bar-path tracker drawing). Phases 1+2 alone produce a defensible "form coach" demo in ~8.5 days.

---

## Gemini second-opinion summary (plan review)

I asked Gemini for a separate critique focused on missing tasks, ordering issues, and hidden dependencies. Below is its verbatim punch list, then my point-by-point response and the resulting plan changes.

### Gemini's plan critique (verbatim)

> This implementation plan is comprehensive but contains critical gaps regarding data persistence, platform parity, and performance risks. Address these before execution to avoid shipping "blind" features or breaking the JS thread.
>
> **1. MISSING: history persistence.** The plan aggregates `SetAnalytics` but never commits them to `sessionStore` or MMKV. All CV data (tempo, faults, bar-path) will vanish when the workout ends or the tab refreshes. Phase 1 **must** include a task to update `types/session.ts` and `lib/storage.ts` to persist these metrics into the session history.
>
> **2. MISSING: calibration feedback UI.** Task 0.4 implements the logic for tilt detection, but no task adds the UI (e.g., a "Point Camera Higher" toast or icon). Logic without user feedback is dead code; you need a component surfacing these hints in the workout screen.
>
> **3. MISSING: platform parity warnings.** All CV overlays are Skia-web-only (`CameraOverlay.tsx` is a null stub). Native users will see "Camera: On" but zero visual feedback. Add a task to Phase 0 to include "Visuals available on web only" messaging in the native settings and workout screens to manage user expectations.
>
> **4. ORDERING: move Task 1.4 (fan-out) to Phase 0.** The landmark subscriber bridge is the foundation for *every* analyzer. Moving it to Phase 0 allows you to verify live data flow for the 1€ filter and calibration logic immediately, rather than waiting for the Phase 1 UI tasks.
>
> **5. HIDDEN DEPENDENCY: JS thread saturation.** Fanning out 3+ analyzers (Tempo, Faults, Bar-path) on every frame at 30fps while running MediaPipe and rendering Skia will likely choke the JS thread on midrange hardware. The "hidden" dependency is a potential Web Worker refactor if frame-times exceed 16ms.
>
> **6. HIDDEN DEPENDENCY: coordinate normalization.** MediaPipe landmarks are normalized `[0,1]`. Analyzers — specifically Bar-Path RMS drift — require the video's aspect ratio to calculate real-world movement accurately. Task 0.3 should be updated to include aspect-ratio-aware coordinate normalization.
>
> **7. ESTIMATE ERROR (2x): Phase 3 (bar path).** 3.5 days is a "happy path" estimate. Between coordinate mapping, Skia path construction (`Skia.Path.Make`), performance-optimized glow effects, and the post-set visual summary, this phase will realistically take **6–7 days** to reach Schlag's quality standards.
>
> **8. SPLIT TASK: Task 3.3 (render bar path).** Split this into **3.3a (coordinate mapping & path logic)** and **3.3b (visual styling & mirroring)**. Mixing the math of coordinate projection with the "polish" of Skia glow/opacity styling in one task will lead to bloated, difficult-to-debug PRs.
>
> **Final warning**: lumbar fault detection (Phase 2) from a front-facing camera is notoriously noisy due to perspective compression. Add a "Rule Tuning" buffer to Phase 2 for real-world validation beyond synthetic fixtures.

### My response and resulting plan changes

**1 — Persistence to sessionStore.** Half-adopted. The spec is explicit that v1 is in-memory only and that persistence is deferred (see "Out of scope (deferred)"). I'm not contradicting the spec inside the plan. **Plan change**: added `Task 1.10 — In-memory session-bound retention only (no MMKV write)` with a one-paragraph rationale and a TODO marker pointing at a follow-up spec. The implementer is now explicitly told *not* to wire MMKV — which is what Gemini wanted to avoid ("vanishes silently"), but the answer is "by design, with an explicit task confirming this."

**2 — Calibration feedback UI.** Adopted. **Plan change**: added `Task 0.9 — Calibration hint UI`. A small inline banner component `<CalibrationHint>` that subscribes to landmarks (after task 1.4 — see #4) and renders the "Tilt camera up so feet are visible" message when `detectTilt` returns `'tilt-up'` for ≥ 1 second. Auto-dismisses after 5s of "ok" or on user interaction. Lives in `components/workout/CalibrationHint.tsx`.

**3 — Platform parity warnings.** Adopted. **Plan change**: extended the existing Task 0.1 (settings flags) into Task 0.1a/0.1b. The settings screen now hides the entire "Camera analytics" section on native (same gate as existing camera section). The native `<CameraOverlay>` stub is unchanged — already returns `null` per phase 3.3. No "Visuals available on web only" copy is needed because the section simply isn't visible on native. Documented in the plan to make the choice explicit.

**4 — Move fan-out to Phase 0.** Adopted, with a refinement. **Plan change**: split old Task 1.4 into:
- `Task 0.10 — useRepTracking fan-out subscriber API` (Phase 0, ships invisible)
- `Task 1.3a — Tempo subscriber (uses 0.10)` (was part of 1.4)

Phase 0 now has a working subscriber API even though no subscriber is registered yet. The 1€ filter and calibration logic from tasks 0.3 and 0.4 plug into the subscriber API in Phase 0 itself, so calibration hints work as soon as Phase 0 ships, which Gemini correctly identified as a quick win.

**5 — JS thread saturation / Web Worker.** Acknowledged but not preempted. **Plan change**: added a new risk to the rollback section: "If the bench in Task 0.5 reports any analyzer over 5ms/frame on midrange hardware, halt phase 3 and spike a 1-day worker offload before continuing." Web Worker refactor is documented as a contingency, not a baseline task — premature pessimization for what is currently a 15fps pipeline (not 30fps as Gemini assumed; the existing camera hook caps at 15fps and the spec keeps it there).

**6 — Aspect-ratio-aware normalization.** Real but smaller than Gemini implied. **Plan change**: extended Task 3.1 (BarPathTracker) — the spec says `rmsLateral` is in "normalized image width units," which is already aspect-aware *if the consumer interprets it correctly*. Added an explicit note in the algorithm: `rmsLateral` is computed in normalized x-only space (i.e., relative to image width); `peakLateral` likewise. The post-set review card converts to "% of frame width" for display. No code change needed in the 1€ filter (it doesn't care about aspect ratio).

**7 — Phase 3 estimate.** Conceded ~50%, not 100%. **Plan change**: phase 3 estimate raised from 3 dev-days to **5 dev-days** (without best-rep ghost), 6 with. Total bundle (phases 1–3) goes from 11.5 to **13.5 dev-days**, plus the new tasks added in Phase 0.

**8 — Split task 3.3.** Adopted. **Plan change**: task 3.3 split into 3.3a (coordinate mapping + path math, no Skia rendering) and 3.3b (Skia rendering with glow, opacity, mirroring). 3.3a can be unit-tested standalone against fixture landmarks; 3.3b is visual-only.

**Final warning — front-facing camera lumbar.** Adopted as a Phase 2 buffer. **Plan change**: added `Task 2.8 — Real-world threshold tuning buffer` (1 dev-day) with explicit deliverable: capture pose fixtures from 5 real workouts, replay each rule against them, and write up false-positive / false-negative rates per rule. If a rule has > 30% false-positive rate on clean reps, gate it behind an additional sub-toggle or remove it. This converts the spec's "Risks #1" from prose into concrete validation work.

### Net effect

| Change | Tasks added | Effort delta |
|---|---|---|
| Phase 0: fan-out moved up, calibration hint UI, parity gating | 0.9, 0.10 (and 0.1 expanded) | +1.5 dev-days |
| Phase 1: explicit "no MMKV" task | 1.10 | +0.5 dev-days |
| Phase 2: real-world tuning buffer | 2.8 | +1 dev-day |
| Phase 3: estimate revision + 3.3 split | (split, no new task) | +2 dev-days |
| **Bundle total (1–3)** | | **~13.5 → ~18.5 dev-days** |

The plan is now slower-but-honest. The implementer will not be surprised by tilt-hint UI work, will not assume MMKV persistence is in scope, and will hit the JS-thread risk with eyes open.

### Plan deltas applied above

- `Task 0.9 — Calibration hint UI` added under Phase 0.
- `Task 0.10 — useRepTracking fan-out subscriber API` moved from old 1.4 into Phase 0.
- Old `Task 1.4` is now `Task 1.3a — Register tempo subscriber`.
- `Task 1.10 — Confirm no MMKV persistence (in-memory only)` added under Phase 1.
- `Task 2.8 — Real-world threshold tuning buffer` added under Phase 2.
- `Task 3.3` split into `3.3a` and `3.3b`.
- Phase 3 estimate updated.
- Effort table at top of plan updated.
