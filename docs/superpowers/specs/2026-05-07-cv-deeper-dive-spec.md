# CV Deeper Dive — Spec

**Status**: Drafted, not yet implemented
**Date**: 2026-05-07
**Author**: spec written by Claude Opus 4.7, second opinion by Gemini

## Summary

Three computer-vision features stacked on the existing MediaPipe pose pipeline that already powers rep counting in Schlag: (1) a **bar-path tracker** that draws the live trajectory of the bar/wrists during compound lifts and flags lateral drift, (2) a **rule-based form-fault classifier** that gives one-cue-per-rep warnings for knee valgus, butt-wink, elbow flare, etc., and (3) an **eccentric/concentric/pause tempo grader** with optional per-interval target tempos. All three reuse the same per-frame landmark callback the rep counter already consumes, so there is no new ML pipeline, no extra camera stream, and no model download for phases 1–3. This is a tech-demo win because it turns a "rep counter that counts squats" into a "form coach that watches you squat" — the same camera, the same model, an order of magnitude more useful output.

## Goals

- Reuse the **single existing pose-landmark stream** (15fps, MediaPipe `pose_landmarker_lite`) — no second model in phases 1–3.
- Hold the existing **15fps frame budget** for the full pipeline (rep counter + bar path + faults + tempo) on a 2020-class laptop.
- Each feature ships behind a settings toggle and degrades gracefully when off.
- All analysis modules are pure TypeScript in `lib/repTracking/`, framework-agnostic, and unit-testable without DOM/React.
- Per-rep records (path, faults, tempo) are surfaced live during the set and persisted in-memory for a post-set review card; in v1 they do **not** hit MMKV.
- Cues compose with existing `speechEngine` and respect the existing `reduceMotion` setting.

## Non-goals

- Mobile (iOS/Android) camera implementation — phase 1–4 are web-only, exactly like the existing rep counter.
- ML-trained fault classifiers — phase 2 is rule-based only. A learned classifier is explicitly out of scope.
- Persisting per-rep telemetry to disk / cloud — set ends, data is gone.
- A separate UI screen for "review your set." Post-set review is an inline card on the workout screen, not a tab.
- Rep correction (telling the user how to fix the fault). We name it; we do not coach it.
- Custom user-defined exercises or fault rules.

## Architecture overview

```
                MediaPipe PoseLandmarker
                     (15fps, web)
                          │
                  NormalizedLandmark[33]
                          │
              ┌───────────┴────────────┐
              │  hooks/useRepTracking  │
              │  (already exists)      │
              └───────────┬────────────┘
                          │  fan-out (single subscription)
        ┌─────────────┬───┴────────┬──────────────────────────┐
        ▼             ▼            ▼                          ▼
  RepCounter   BarPathTracker  FaultClassifier          TempoGrader
  (existing)   (Feature 1)     (Feature 2)              (Feature 3)
        │             │            │                          │
        └─────────────┴────────┬───┴──────────────────────────┘
                               │
                       SetAnalytics aggregator
                       (per-rep record store, in-memory)
                               │
              ┌────────────────┼────────────────┐
              ▼                ▼                ▼
       CameraOverlay     RepCountDisplay   PostSetReviewCard
       (Skia/SVG path)   (existing)        (new, inline)
```

**Module layout (new files only)**

```
lib/repTracking/
  analyzers/
    barPath.ts          # Feature 1 logic — framework-agnostic, stateful class
    faultRules.ts       # Feature 2 rule set — per exercise, framework-agnostic
    faultClassifier.ts  # Feature 2 runner — emits ALL armed faults (no UI policy)
    tempo.ts            # Feature 3 state machine — framework-agnostic
  smoothing.ts          # 1€ filter applied to landmark x/y before rule evaluation
  calibration.ts        # camera-tilt detection (v1: minimum-viable hint only)
  setAnalytics.ts       # aggregates per-rep records from analyzers
  __tests__/...

components/workout/
  CameraOverlay.web.tsx # Skia overlay rendering bar path + fault glyphs
  PostSetReviewCard.tsx # inline review card (cross-platform)
  TempoBadge.tsx        # ecc-pause-con-pause rep badge
  useFaultCueGate.ts    # one-cue-per-rep + 3s rate-limit policy (UI concern)

hooks/
  useSetAnalytics.ts    # bridges pose stream → analyzers → React state
```

> **Note on naming**: `lib/` modules are *framework-agnostic* (no React, no DOM, no MMKV) and unit-testable in isolation. They are not "pure" in the FP sense — `BarPathTracker`, `FaultClassifier`, and `TempoGrader` all maintain internal state across frames. The `lib/` boundary is "no UI dependencies," not "no state."

> **Ordering inside the fan-out**: `RepCounter.processFrame` runs first, then the new analyzers consume the same `landmarks`. `TempoGrader` does not consult `RepCounter` — it derives its own rep boundary from the angle derivative — and the post-set review reconciles the two by index. This avoids a race condition where the analyzers read pre-update rep state.

**Existing files touched (modifications, not rewrites)**

- `hooks/useRepTracking.ts` — fan out the same `landmarks` to all analyzers; expose `setAnalytics` from hook return.
- `app/workout/[id].tsx` — render `<CameraOverlay>` over the existing `<CameraPreview>`, render `<PostSetReviewCard>` after rest interval starts.
- `types/settings.ts` — add `barPathEnabled`, `faultsEnabled`, `tempoEnabled`, `faultsTtsEnabled`.
- `lib/repTracking/exerciseProfiles.ts` — extend each profile with `primaryAngle: JointAngle` (which angle drives tempo) and `barProxy: 'wrist-mid' | 'shoulder-mid' | null`.
- `types/interval.ts` — optional `target_tempo?: [number, number, number, number]` (ecc, bot-pause, con, top-pause), in seconds.

## Feature 1 — Bar-path tracker

### Data model

```ts
// lib/repTracking/analyzers/barPath.ts

export interface BarPoint {
  /** Normalized [0,1] coords from MediaPipe; (x,y) in image space. */
  x: number;
  y: number;
  /** Frame timestamp (ms, monotonic, performance.now-based). */
  t: number;
  /** Combined visibility of the proxy landmark(s); 0..1. */
  visibility: number;
}

export interface RepBarPath {
  repIndex: number;            // 0-based, matches RepCounter.repCount-1
  points: BarPoint[];          // all frames captured during this rep
  startedAt: number;
  endedAt: number;
  /** RMS lateral deviation (in *normalized image width units*) from the */
  /** vertical axis through the rep's mean x. 0 = perfectly vertical.   */
  rmsLateral: number;
  /** Peak instantaneous lateral excursion in the same units.            */
  peakLateral: number;
  /** Pre-computed for rendering: bounding box, in normalized coords.    */
  bbox: { minX: number; maxX: number; minY: number; maxY: number };
}
```

`primarySide` from the exercise profile already exists. `BarPathTracker` consults `profile.barProxy`:

| barProxy        | Source                                     | Used for                  |
| --------------- | ------------------------------------------ | ------------------------- |
| `'wrist-mid'`   | midpoint of landmarks 15 (LW) and 16 (RW)  | bench, push-up, OHP, row  |
| `'shoulder-mid'`| midpoint of 11 (LS) and 12 (RS)            | back-squat (bar on traps) |
| `null`          | feature disabled for this exercise         | curl                      |

Deadlift is **`'wrist-mid'`** in phase 3 (wrist proxy is acceptable since hands stay on the bar). Phase 4 swaps to a true barbell detection ONNX model — but that is optional and behind its own toggle.

### Algorithm

1. On each pose frame where the rep counter has a **non-idle** phase, compute the proxy point per the exercise profile.
2. Reject frames where combined proxy visibility < 0.6 (slightly looser than RepCounter's 0.7 because we are averaging two landmarks).
3. Append `BarPoint` to a *current-rep* ring buffer. Cap at `maxPointsPerRep = 600` (= 40s at 15fps) to bound memory.
4. When the rep counter increments `repCount`, finalize the ring buffer:
   - Compute `meanX = mean(points.x)` and `rmsLateral = sqrt(mean((x - meanX)^2))`.
   - Compute `peakLateral = max(|x - meanX|)`.
   - Push as a `RepBarPath` into a `setPaths: RepBarPath[]` array on the `BarPathTracker`.
   - Reset the current ring buffer.
5. On rest-interval entry, freeze `setPaths` for the post-set review card; on next work-interval start, clear them.

**Drift flag**: emit a transient warning when `instantaneousLateral > driftThreshold` for ≥ `driftDwellMs` consecutive milliseconds (time-based, not frame-based, so the rule survives 8fps thermal-throttle drops). Defaults: `driftThreshold = 0.05` (5% of frame width), `driftDwellMs = 333`. Tunable per profile via `profile.barPathThresholds` so squat (where 5% is a lot) and OHP (where 5% is small) can differ.

**Squat profile exception**: shoulder-mid as a back-squat proxy is fragile under any trunk rotation or shoulder roll. v1 ships with the **drift warning silenced for the squat profile** (drawing stays, warning suppressed), with the path color staying at interval color throughout. The drawing is the demo; the false-positive warning is not.

**Bar source seam**: the per-frame proxy point is produced by a single function with signature `(landmarks, profile) => BarPoint | null`. Phase 4 adds a third source value `'detector'` that uses an ONNX barbell detector instead of landmarks; the rest of the pipeline doesn't change.

### Rendering

- New `<CameraOverlay>` component. On web, render a **react-native-skia `<Canvas>`** sized to match the `<video>` element. (Skia is already a dep; SVG would also work but Skia gives us proper antialiasing on glow.)
- Path is a Skia `Path` constructed from the in-progress points + completed paths. In-progress is rendered with full opacity and a 4-pixel glow; completed reps render at 35% opacity. Color is the active interval color.
- Drift warning: when the warning is hot (and the profile isn't squat), the head of the path renders red; on the next clean frame it returns to interval color.
- All overlay coordinate transforms use the same mirror flag as the existing `<CameraPreview>` (`isMirrored` setting).
- **Skia-on-Safari note**: `@shopify/react-native-skia` falls back to canvas2d on web, which is fine but not free. The overlay must memoize the Skia `Path` object and only repaint when (a) the in-progress path's last point changes by ≥ 1 normalized px, (b) a new fault fires, or (c) a rep boundary changes. Avoid recomputing the full path on every pose frame.
- **Stretch goal — best-rep ghost** (deferred from v0 spec, optional in v1): when ≥ 2 reps in the current set are recorded, render the rep with the lowest `rmsLateral` as a ghost path at 25% opacity behind the live path. Cheap because `setPaths` already exists. Documented in "Out of scope" as an optional 1-day add for the implementer if rendering work goes faster than budgeted.

### Edge cases

| Case                                      | Behavior                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| RepCounter is `idle`                      | Tracker idle, no point capture.                                          |
| Wrist visibility drops mid-rep            | Skip frame; path has small gap. Do not interpolate.                      |
| Lost tracking ≥3 frames                   | Drop the in-progress rep buffer; do not finalize.                        |
| User skips interval mid-rep               | Drop in-progress buffer, do **not** count as a rep.                      |
| Camera mirrored                           | All math runs in raw landmark coords; mirror is rendering-only.          |
| `profile.barProxy === null`               | Tracker is disabled for that exercise; overlay renders nothing.          |
| Ring buffer hits cap                      | Drop oldest point; rms is still meaningful for what remains.             |

### Testing strategy

- `__tests__/barPath.test.ts`: synthetic landmark sequences for (a) a perfectly vertical bar (rmsLateral ≈ 0), (b) a 10% lateral drift (rmsLateral matches expected std dev), (c) visibility dropouts produce gaps not crashes, (d) rep increment finalizes a path.
- Manual QA: do a real squat, verify rendered path tracks shoulders; do a deliberate "knees-cave-on-the-way-up" rep and verify drift flag fires.

## Feature 2 — Form-fault classifier

### Data model

```ts
// lib/repTracking/analyzers/faultRules.ts

export type FaultId =
  | 'knee_valgus'           // squat
  | 'shallow_squat'         // squat (depth)
  | 'elbow_flare'           // bench, push-up
  | 'lumbar_hyperextension' // OHP
  | 'elbow_drift'           // curl
  | 'asymmetric_load';      // any bilateral lift
// 'butt_wink' was in the v0 draft but cut after Gemini review — see deferred.

export interface Fault {
  id: FaultId;
  /** Human-readable, one short phrase. Used for both visual + TTS. */
  message: string;
  /** 0..1 confidence after threshold + dwell gating. */
  confidence: number;
  /** Frame index in current rep where it first crossed the threshold. */
  detectedAtFrame: number;
}

export interface RepFaultRecord {
  repIndex: number;
  faults: Fault[];   // at most one per FaultId per rep, see policy below
}
```

A `FaultRule` is a pure function:

```ts
type FaultRule = (
  landmarks: NormalizedLandmark[],
  repPhase: RepPhase,
  primaryAngle: number,
  ctx: FaultRuleContext,   // includes per-rep min/max angle, frame index, profile
) => { fired: boolean; confidence: number } | null;
```

`null` return means "not applicable to this exercise" — keeps the dispatcher clean.

### Rules (phase 2 set)

All thresholds are **defaults** stored in `faultRules.ts`; they can be overridden per profile if needed. Numbers come from common rule-of-thumb published values used in apps like Exercise-Correction (NgoQuocBao1010), commercial form-checkers (PoseTrainer), and clinical sports-medicine references — all are explicitly approximate and the spec calls them out as such, with a "calibration mode" promised in v2.

All landmark x/y coords are first run through a **1€ filter** (`lib/repTracking/smoothing.ts`) on top of the existing 5-frame angle smoothing. Dwell durations are in **milliseconds**, not frames, so rules behave correctly even when the camera FPS thermally throttles to 8fps.

| Fault                    | Exercises | Rule (uses smoothed angles + 1€-filtered landmark x/y) |
| ------------------------ | --------- | ------------------------------------------- |
| `knee_valgus`            | squat     | At rep bottom (current angle within 10° of `contracted`), `knee.x` is *medial* of `ankle.x` by > 4% of hip-width on **either** side. Mirrored-aware. Dwell: 333ms. |
| `shallow_squat`          | squat     | At rep bottom, smoothed `hip-knee-ankle` angle > 100° (i.e. did not break parallel within 10°). Fires once per rep at the moment of phase flip from `contracting` → `extending`. |
| `elbow_flare`            | bench, bench-pushup | During `contracting` (descent), smoothed angle of `(elbow→shoulder)` vs `(hip→shoulder)` > 75°. Dwell: 333ms. |
| `lumbar_hyperextension`  | OHP       | Smoothed `shoulder-hip-knee` angle < 165° during `contracting`. Dwell: 333ms. |
| `elbow_drift`            | curl      | Δ in `elbow.x` between extended position and contracted position > 8% of torso height. Fires once per rep at the phase flip. |
| `asymmetric_load`        | any bilateral profile | At rep bottom, `\|left_angle - right_angle\| > 12°`. Fires once per rep, sampled over a 100ms window centered on the phase flip. |

### Algorithm

1. Maintain a per-rep working state in `FaultClassifier`: `frameIndex`, `minAngle`, `maxAngle`, last fault time per id.
2. On each frame where the rep counter is non-idle and visibility is acceptable, evaluate **only the rules that apply to the current `profile.type`**.
3. A rule's `fired === true` for ≥ `dwellFrames` consecutive frames, or a single-shot rule's condition met, **arms** the fault.
4. **One-cue-per-rep policy**: at most one fault is emitted per `(repIndex, faultId)` pair. The first armed instance wins; subsequent re-arms within the same rep are suppressed but their max confidence is recorded.
5. On rep increment: flush armed faults into `RepFaultRecord`, then clear armed state.
6. On rest-interval entry: freeze records for the review card.

### TTS / Visual cue policy

`FaultClassifier` (in `lib/`) emits **every** armed fault it observes — it does not gate. Cue policy lives in `components/workout/useFaultCueGate.ts` so a future "show me everything" debug mode can flip a flag without touching `lib/`.

- **Visual** (always when `faultsEnabled`): the camera overlay shows a small red glyph near the offending joint for 800ms after firing. Glyph + abbreviated text label, e.g. "knees". Gate: at most one visual cue per `(repIndex, faultId)`.
- **TTS** (only when `faultsTtsEnabled`): pass `fault.message` to the existing `speechEngine.speakPreview`. Hard rate limit: at most one TTS cue per rep across all faults, and at most one TTS cue every 3 seconds across the whole set. Countdown beeps and TTS interval announcements always preempt fault TTS.
- All cues respect `reduceMotion` (the glyph fades in/out at 0 motion when reduce-motion is on).

### Edge cases

| Case                                       | Behavior                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| User in profile view (camera side-on)      | `knee_valgus` rule disables itself when shoulder-hip-knee triangle is degenerate (cross-product ≈ 0). |
| Mirrored camera                            | Rules use raw landmark coords; mirror is render-only; no recalc needed.          |
| Visibility drop                            | Rule returns `null`; classifier holds prior armed state but does not advance dwell. |
| Profile has no rules (e.g. row, deadlift) in phase 2 | `RepFaultRecord` is always empty; no UI rendered.                       |
| RepCounter never finalizes a rep           | Working state cleared at the next rep start.                                     |

### Testing strategy

- `__tests__/faultRules.test.ts`: fixture frames simulating each fault. Goal: each rule has at least one passing positive case and one negative case.
- `__tests__/faultClassifier.test.ts`: sequence-level tests verifying the one-cue-per-rep policy, dwell behavior, and rep-boundary flushing.
- Manual QA: deliberately bad form for each fault, verify cue fires; clean form, verify no false positives.

## Feature 3 — Tempo grading

### Data model

```ts
// lib/repTracking/analyzers/tempo.ts

export type TempoPhase =
  | 'idle'
  | 'eccentric'
  | 'bottom_pause'
  | 'concentric'
  | 'top_pause';

/** Tuple shorthand: [eccentric, bottom_pause, concentric, top_pause] in seconds. */
export type Tempo = [number, number, number, number];

export interface RepTempo {
  repIndex: number;
  /** Actual measured tempo in seconds, [ecc, botPause, con, topPause]. */
  measured: Tempo;
  /** Target if the interval has one, else null. */
  target: Tempo | null;
  /** 0..1 adherence score (1 = perfect, 0 = nothing matched within tolerance). */
  adherence: number | null;
}
```

### Algorithm

Tempo is computed from the **derivative of the smoothed primary joint angle** (the angle the rep counter already smooths). The exercise profile gains a `primaryAngle: JointAngle` field (one of the existing entries in `trackedJoints` — usually index 0 for the left side, or the only side for unilateral lifts). For `primarySide === 'average'`, we use the **mean of left and right primary angles** so we get one signal.

State machine (parallels rep counter but separate):

```
idle  ── angle close to "extended" for ≥3 frames ──▶ top_pause (rep start gate)
top_pause ── d/dt indicates contraction (sign-aware vs invertedness) ──▶ eccentric
eccentric ── |d/dt| < ε for ≥3 frames AND |angle-contracted| < 10° ──▶ bottom_pause
bottom_pause ── d/dt indicates extension (sign-aware) ──▶ concentric
concentric ── |d/dt| < ε for ≥3 frames AND |angle-extended| < 10° ──▶ top_pause + emit RepTempo
```

`ε` (zero-velocity threshold) is in **degrees per second**. Default: `15 deg/s`, raised from the v0 draft's 8 deg/s after Gemini correctly noted MediaPipe noise routinely exceeds 8 deg/s and would cause stutter. Computed against `dt = (frame.t - prevFrame.t) / 1000`. In addition, a phase flip requires the velocity to remain below `ε` for **at least 150ms of wall-clock time**, not just N consecutive frames — defends against single-frame noise spikes and against thermal-throttle-induced FPS drops.

For inverted exercises (OHP), the "contracting" phase of the rep counter actually corresponds to the **concentric** phase of tempo. The tempo engine respects `isInverted = profile.repThresholds.extended < profile.repThresholds.contracted` and swaps `eccentric ↔ concentric` accordingly.

**Adherence score** (opt-in via `tempoAdherenceEnabled`, off by default): for each of the 4 tempo components, compute `tolerance = max(0.5s, 0.25 * target_i)`. Per-component score is `clamp(1 - max(0, |measured_i - target_i| - tolerance) / target_i, 0, 1)`. Overall adherence is the mean. If any target component is 0, that component is excluded from the mean. If `target` is null, `adherence` is null and we just show the measured tuple. With the toggle off, the badge shows raw measured times in mono and skips the color grading — Gemini is right that "scoring" the user is presumptuous when the underlying math is at the noise floor; we make it opt-in instead of cutting it.

**Velocity-decay cue** (Gemini's "low-effort, high-impact win"). The tempo state machine already produces `concentric_seconds` per rep. We additionally maintain `vd_baseline = median(concentric_seconds[1..2])` once at least 3 reps have been completed in the set (skips rep 0 to avoid first-rep startup anomalies). On each subsequent rep: if `current_concentric_s > vd_baseline * 1.20`, emit a `velocity_decay` event. Visual: rep count display flashes amber for 600ms. TTS (off by default, gated by `velocityDecayTtsEnabled`): "slowing down." **One cue per set, not per rep.** This is real velocity-based-training (VBT) signal and it costs ≈10 lines of code on top of work the tempo grader already does.

### Rendering

- Inline `<TempoBadge>` near the rep count: shows the most recent rep as `2.1-0.4-1.2-0.0` in mono font, color graded by adherence (green ≥ 0.85, amber 0.6–0.85, red < 0.6).
- The post-set review card shows a tiny histogram of measured ecc and con times across the set, plus the average adherence if a target was set.
- Per-interval target tempo is editable in `IntervalEditSheet` as a 4-slot mini-picker (each slot 0–9.5s in 0.5s steps; "0" = no pause / no target). Stored on `Interval.target_tempo`.

### Edge cases

| Case                                            | Behavior                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------- |
| Very fast rep (< 0.5s ecc + con combined)       | State machine collapses bottom/top pauses to 0 but still emits a record.      |
| Velocity spike from a single noisy frame        | Smoothed angle (already 5-frame window) damps it; `ε` chosen for that floor.  |
| User stops mid-rep at the bottom (real pause)   | Reads correctly as a longer `bottom_pause`. This is a feature, not a bug.     |
| Lost tracking mid-rep                           | RepTempo for that rep is dropped (not emitted).                               |
| Profile has no `primaryAngle`                   | Should be impossible; type-system enforces it.                                |
| First frame of a rep                            | Tempo state machine waits for `top_pause` (first rep is never measured).      |

### Testing strategy

- `__tests__/tempo.test.ts`: drive synthetic angle traces (sin-wave, ramp + plateau) and assert the produced tempo tuple matches the synthetic ground truth within tolerance.
- Validate inverted exercise (OHP) produces correct ecc/con assignment.
- Adherence math has its own pure-function test against fixtures.

## Cross-cutting concerns

### Calibration & camera-tilt

A phone propped on a gym floor produces severe foreshortening that breaks 2D depth-style rules: "parallel" looks like "quarter-squat," and shallow_squat will fire on every rep. v1 ships **minimum-viable calibration**:

- On the first valid pose frame of a work interval, check whether `landmark[27].y` (left ankle) is in the **bottom 15% of the frame**. If not, surface a one-time non-blocking hint at the top of the workout screen: "Tilt camera up so feet are visible." The hint dismisses after 5 seconds or on next user interaction.
- A `calibration.ts` module owns this single rule for now. A full floor-plane / vertical-reference calibration that produces a homography matrix is documented in "Out of scope (deferred)."
- All rules in `faultRules.ts` continue to operate in raw normalized landmark space; calibration produces a hint, not a transform, in v1.

### Performance budget

Existing pipeline at 15fps does ≈ pose inference (~25ms on midrange laptop GPU) + rep counter (<0.5ms). New analyzers must add ≤ 5ms total per frame to leave headroom on slower machines:

| Analyzer       | Budget per frame | Notes                                               |
| -------------- | ---------------- | --------------------------------------------------- |
| BarPathTracker | < 0.5ms          | Two adds, two divides, push to ring buffer.         |
| FaultClassifier| < 2ms            | At most ~6 rule invocations; each is O(1) math.     |
| TempoGrader    | < 0.5ms          | Single state-machine step.                          |
| Skia overlay   | < 5ms render     | Only paint when path or faults change; memoized.    |

Verification: phase 1 ships with a `__bench__/analyzers.bench.ts` Jest benchmark (skipped in CI) that asserts each analyzer is under budget on a synthetic 1000-frame sequence.

### Battery / heat

Camera + GPU pose inference dominate; analyzers are negligible. **No change** to existing behavior: camera shuts off in rest intervals, just like today.

### Settings ergonomics

Three independent toggles (`barPathEnabled`, `faultsEnabled`, `tempoEnabled`) plus the existing `cameraEnabled` master switch. Sub-toggles:

- `faultsTtsEnabled` (default off) — visual cues are on when faults are on; TTS is opt-in to avoid speech overload.
- `tempoAdherenceEnabled` (default off) — show adherence color grading; off by default per Gemini's "don't grade the user" pushback. Raw 4-tuple is always visible when tempo is enabled.
- `velocityDecayTtsEnabled` (default off) — visual amber flash always; speech is opt-in.
- `barPathDriftThreshold` is **not** user-exposed; tuning happens in the profile.

All toggles default **off** so the existing rep-tracking experience is unchanged for users who upgrade. The first time a user enables `cameraEnabled` *after* shipping CV-deeper-dive, surface a one-shot inline "What's new" tip with a link to enable the three sub-features.

### Accessibility

- Reduce-motion: bar path renders as a static, non-glowing line; fault glyphs fade rather than pulse; tempo badge does not animate color transitions.
- Color-only signaling is paired with text in every case (drift warning shows the word "drift", fault glyph has a label, adherence color has the numeric tuple next to it).
- All overlay text uses the same `mutedOnColor` / `textColor` derivation that the workout screen already does so contrast is preserved on every interval color.

### Telemetry

In v1 there is no telemetry pipeline in Schlag, period — it is a fully local app. We do *not* add one for this. **The post-set review card is the analytics surface.** If the user wants to see how their squat looked, they look at the card.

### Feature flags

Each phase ships behind a corresponding setting flag in `types/settings.ts` defaulting to `false`. Turning a flag off cleanly disables the analyzer (its `processFrame` short-circuits, its UI returns `null`). No code paths share state across analyzers, so any subset is a valid configuration.

## Risks & open questions

1. **MediaPipe noise floor for valgus detection.** `pose_landmarker_lite` produces ~3–5% normalized x-jitter on knees. The 4% medial threshold is at the noise floor. Mitigation: **1€ filter on landmark x/y** (new `lib/repTracking/smoothing.ts`) plus 333ms dwell + 5-frame angle smoothing. Open question: upgrade to `pose_landmarker_full` (~3MB extra) when `faultsEnabled` is on?
2. **Bar path proxy quality for back squat.** Shoulder-mid is a poor proxy under shoulder roll or trunk rotation. v1 ships with **drift warning silenced for the squat profile**; the visible drawing remains. Documented in Feature 1.
3. **`worldLandmarks` 3D depth.** MediaPipe docs note worldLandmark Z is "directional only" — depth ranks correctly but absolute meters are unreliable from a single uncalibrated camera. v1 rules deliberately stay in 2D angle space.
4. **Asymmetric_load false positives at high tempo.** Resolved: sample over a 100ms window centered on the phase flip rather than a single frame (already in the rules table).
5. **Phase 4 (ONNX barbell detection) feasibility.** ONNX Runtime Web with WebGPU backend exists but adds ~2MB JS + ~3MB model. Plate-detection models I can find are trained on competition footage and likely underperform on a phone propped on a gym floor. Phase 4 is explicitly optional; if punted, deadlift keeps the wrist proxy.
6. **Skia on Safari is canvas2d.** `@shopify/react-native-skia` falls back to canvas2d on web. Not free. Mitigation: the overlay's repaint memoization requirement (see Rendering, Feature 1).
7. **iOS Safari WebGPU.** WebGPU lands in Safari 17.4+. Older Safari falls back to MediaPipe's CPU delegate (already wired); phase 4's ONNX runtime would need the same fallback or be Safari-disabled.
8. **Camera tilt / floor-mounted phone.** A phone on the floor causes severe foreshortening that breaks 2D depth-style rules. v1 ships a minimum-viable "tilt camera up so feet are visible" hint via the new `calibration.ts` module. Full floor-plane homography is deferred.
9. **Thermal throttling drops camera FPS to 8.** Mitigation: every dwell threshold in this spec is in **milliseconds, not frames**. Tempo's zero-velocity gate is also wall-clock-based. Verify with a stress test.
10. **Battery drain on a phone propped on a tripod.** Untested. Existing rep tracking is web-only and we have no field data on phone-as-tripod usage.

## Gemini second-opinion summary

Gemini's verbatim critique (lightly trimmed for the punch list it produced), followed by my point-by-point response and the spec changes I made.

### Gemini's punch list

> **1. Algorithmic feasibility: the "noise vs. reality" gap**
> - **The 4% valgus problem:** `pose_landmarker_lite` is not precise enough for a 4% threshold. At typical gym distances, a 4% hip-width deviation is literally a few pixels. Between lens distortion and MediaPipe's jitter at the "turnaround" of a squat, this rule will be a false-positive machine. You need a much wider threshold or a more aggressive low-pass filter (like a 1€ / Kalman) before you even think about "dwell frames."
> - **Butt-wink is a fantasy:** Detecting a 25° change in lumbar flexion using a 2D "shoulder-hip-knee" angle is a coin toss. If the user leans forward (normal for low-bar squats), the angle changes without any spinal flexion. Without 3D depth or a mandatory "perfect side-view" calibration, this feature will tell users their form is bad when they're just leaning into the lift.
> - **Tempo state machine:** 8 deg/s is too low for a "zero-velocity" threshold. MediaPipe noise often exceeds this. Your state machine will likely "stutter" at the bottom of reps, triggering multiple pauses or premature concentric phases.
>
> **2. Architectural boundary issues**
> - **Stateful analyzers:** You call the analyzers "pure," but they maintain ring buffers and state (like `last fault time`). These aren't pure functions; they are stateful classes. Moving this into `useRepTracking` turns a hook into a "god object."
> - **Logic leakage:** The "one-cue-per-rep policy" is business logic, but it's buried in the `FaultClassifier`. This makes it impossible to change the UI behavior (e.g., "show me everything") without rewriting the "pure" logic layer.
>
> **3. What is missing**
> - **Perspective correction:** There is zero mention of camera tilt. If the phone is on the floor (70% of gym use), the perspective makes "parallel" look like "quarter-squat." You need a one-time "floor calibration" (using the floor-plane or a vertical reference) or the math is fundamentally broken.
> - **Thermal / frame-rate fallbacks:** 15fps is the *target*. When the phone gets hot, it will drop to 8fps. Your `dwellFrames` and derivative math (tempo) need to be time-based, not frame-based, or the logic will break as the CPU throttles.
> - **The "silent" error:** What happens when the user is too close to the camera? The spec doesn't define behavior for partial landmarks.
>
> **4. What should be cut**
> - **Bar path tracer:** It's visual clutter. A "shoulder-mid" proxy for a back squat is garbage if the user has any trunk rotation or uneven shoulders. It will show "drift" that isn't there. Cut the drawing; keep the "drift" warning behind the scenes.
> - **Tempo adherence score:** Don't grade the user. The math is too shaky for a "score." Just show the raw numbers (`2.1s - 0.4s...`) and let them judge it.
>
> **5. Low-effort, high-impact win — velocity decay**
> Instead of the "best-rep ghost" or "adherence scores," track the **concentric speed** of the first rep vs. the current rep. If the current rep is 20% slower, trigger a "push harder!" or "fatigue detected" cue. This uses data you're already calculating but provides a high-value VBT-style insight that feels like magic to serious lifters.

### My response and resulting spec changes

**1a — Valgus threshold + smoothing.** Agreed it's tight at the noise floor. I'm not widening the threshold (would miss real valgus events) but I am adding two changes: (i) the new `lib/repTracking/smoothing.ts` module ships a 1€ filter applied to landmark x-coords *before* rule evaluation in addition to the existing 5-frame angle window, and (ii) the dwell rises from 3 frames to 5 (≈333ms). Documented in **Risks** #1 and added as a note on the `knee_valgus` rule above.

**1b — Butt-wink is unreliable.** Conceded. **Cut from phase 2.** Spec change: removed `butt_wink` from the FaultId union and from the rules table. Moved to "Out of scope (deferred)" with the note that it requires either a side-on view requirement or 3D depth. Replacing it with `forward_lean` (a less ambitious rule that flags `shoulder-hip` line tilt > 45° from vertical during the eccentric of a squat) is acceptable but not in scope here.

**1c — 8 deg/s too low.** Agreed. Spec change: bumped default `ε` from 8 deg/s to **15 deg/s** and added an additional "minimum dwell at zero velocity" of 150ms before phase flip is allowed, which directly defends against single-frame stutter. Also documented that the angle smoothing window must run *before* the derivative is taken.

**2a — "Pure" analyzers are stateful classes.** Fair word-policing. Spec change: I dropped the word "pure" wherever it was misleading. The contract I actually want is *framework-agnostic* (no React/DOM dependency, no MMKV) and *fully unit-testable*, which is what stateful classes give us. Updated the architecture section accordingly. The `useRepTracking` hook is *not* getting fatter — each analyzer is owned via a `useRef` to its own instance and the hook's job is just plumbing.

**2b — One-cue-per-rep policy in lib/ leaks UI policy.** Agreed and fixed. Spec change: `FaultClassifier` now emits **every** armed fault it observes (a stream of `{repIndex, faultId, frame, confidence}`). The "one cue per rep" + "one TTS per 3s" gating moves into a new `components/workout/useFaultCueGate.ts` hook. `lib/` now produces faithful detection events; `components/` decides what to surface.

**3a — Perspective correction (floor calibration).** Real and uncovered. Spec change: added a new section **"Calibration & camera-tilt"** to "Cross-cutting concerns" and a corresponding `lib/repTracking/calibration.ts` stub in the architecture diagram. v1 ships *minimum-viable*: detect "is the camera above ankles vs at ankles" by checking if `landmark[27].y` (left ankle) is in the bottom 15% of the frame; if not, show a one-time non-blocking "Tilt camera up so feet are visible" hint. A full floor-plane calibration is documented as future work.

**3b — Time-based dwell, not frame-based.** Agreed and important. Spec change: every dwell threshold in the spec is now expressed in **milliseconds, not frames**, and rules track elapsed wall-clock time via the per-frame timestamp the bar-path tracker already uses. Tempo's "minimum dwell at zero velocity" is already in ms (above). Frame counts in this doc were converted: 3 frames → 200ms, 5 frames → 333ms.

**3c — Partial landmarks (user too close).** Spec change: added an edge case to all three features: if any *required* landmark for the active rule has visibility < 0.6, the analyzer skips evaluation but does **not** emit a "no fault" — it preserves prior armed state. Existing `RepCounter` behavior (lost-tracking after 3 dropped frames) is unchanged.

**4a — Cut the bar-path drawing, keep the drift warning.** Disagreed. The drawing *is the demo*. The phrase "watch the line of your bar trace itself onto the screen" is the most photogenic 30 seconds of the whole feature bundle and it's why this is a tech-demo win. The drift warning *without* the line is nearly invisible. Spec unchanged for back-squat shoulder proxy, but I added a callout in the "Edge cases" table that **shoulder roll causes false drift on back squat** and that the drift warning is suppressed for the squat profile in v1 — drawing stays, warning is silenced. (This compromises Gemini's harsher take.)

**4b — Drop the tempo adherence score.** Half-agreed. Spec change: the score is now **opt-in, off by default**. With the toggle off, the tempo badge shows the raw 4-tuple and no color grading. With the toggle on (gated by `tempoAdherenceEnabled`, also documented in the settings section), the score appears. This satisfies "let them judge it" while preserving the demo path for users who want it.

**5 — Velocity decay (concentric-speed fatigue cue).** Excellent. Adopted. Spec change: added a new sub-feature **"Velocity decay cue"** to Feature 3:

> Tempo state machine already produces `concentric_seconds` per rep. Maintain `vd_baseline` as the median concentric duration over reps 2–3 of the current set (skip rep 1 to avoid starting-set anomalies). On each subsequent rep, if `current_concentric_s > vd_baseline * 1.20`, emit a `velocity_decay` cue. Visual: the rep count display flashes amber for 600ms; TTS (off by default, gated by `velocityDecayTtsEnabled`): "Slowing down." One cue per set, not per rep, to avoid being annoying.

This replaces "best-rep ghost" as the post-rep insight. Best-rep ghost is downgraded to a stretch goal in the implementation plan rather than a v1 requirement.

### Net effect

The spec is now **smaller** than before: butt-wink and best-rep ghost are out, velocity decay is in, the architectural seam between detection (lib) and policy (components) is sharper, and every magic-number threshold has been time-decoupled. Gemini's framing of "you're at the noise floor — the answer is filters, not lower thresholds" was the most useful single push.

## Related specs

- **On-Device Intelligence** (`2026-05-07-on-device-intelligence-spec.md`) — fault flags, tempo, and velocity-decay produced here are the inputs the LLM `promptBuilder` references as `fault_flags` and `velocity_drop_pct`. Wiring is a small cross-bundle follow-up.
- **Sensor Fusion** (`2026-05-07-sensor-fusion-spec.md`) — VBT mean-concentric-velocity from the bar IMU is an alternative (more accurate) source for the same fatigue signal as our camera-based velocity decay. A unified fatigue signal is a follow-up.

## Out of scope (deferred)

- **Mobile (iOS/Android) implementation** of any of the three features. Same rationale as the existing rep counter being web-only.
- **`butt_wink` fault rule.** Cut after Gemini correctly observed that 2D `shoulder-hip-knee` angle change is indistinguishable from forward lean. Resurrect only when (i) we have 3D depth from a more accurate model, **or** (ii) we mandate a side-view + floor-calibrated camera setup. A shallower replacement, `forward_lean` (shoulder-hip line tilt > 45° from vertical during eccentric), is acceptable but not in this spec.
- **Per-fault sub-toggles** (Feature 2.5) — needs a settings UX redesign that's bigger than the feature. Tracked here so a future implementer doesn't re-derive it.
- **Best-rep ghost overlay**. Was in the v0 draft; demoted to stretch goal in the implementation plan after velocity decay was adopted as the higher-value-per-line-of-code insight. Implementer can add it as a 1-day stretch task in phase 1 if the path-rendering work goes faster than budgeted.
- **Full floor-plane camera calibration** that produces a homography matrix and projects landmarks into a corrected coordinate frame. v1 ships only the "tilt camera up" hint.
- **Calibration mode** that learns the user's neutral-stance angles to personalize fault thresholds.
- **Per-set persistence** beyond the active workout. Would need MMKV schema work and a "history" UI.
- **Voice-controlled cues** ("Schlag, mute faults"). Cute but unrelated.
- **Coaching prescriptions** ("widen your stance to fix valgus"). We name faults; we do not prescribe.
- **Bilateral mirror comparison overlays** (showing left/right paths separately). Useful but doubles overlay complexity.
- **Server-side ML training of fault classifiers from anonymous user clips.** Privacy and infra cost is wildly out of v1 scope.
- **Replay mode** scrubbing through pose frames after the set. Requires recording the full landmark stream — hot in memory and a bigger UI.
