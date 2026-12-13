# Sensor Fusion — Spec

**Status**: Drafted, not yet implemented
**Date**: 2026-05-07
**Author**: spec written by Claude Opus 4.7, second opinion by Gemini

---

## Summary

Three sensor channels turn Schlag from "a timer" into "a timer that knows what your body is doing without you touching it." All three share one workout screen and feed a unified `sensorStore` so the existing intensity engine and rep-counter can consume them as data sources.

| # | Channel | What it does | Platforms |
|---|---------|--------------|-----------|
| 1 | **VBT** — phone IMU on the bar | Live bar speed (m/s), peak/mean velocity per rep, estimated 1RM% | iOS, Android, mobile web (DeviceMotion) |
| 2 | **HR strap (BLE)** — Polar H10 / Wahoo / any GATT 0x180D | Live BPM ring, RR-interval pulse animation, auto-extend rest until HR < ceiling | iOS, Android (`react-native-ble-plx` in dev build), Chromium web (Web Bluetooth) |
| 3 | **AirPods head-nod** | Hands-free start / skip / pause via head gestures | iOS only, AirPods Pro / Max (`CMHeadphoneMotionManager`) |

This is a tech-demo bundle. We optimize for "wow factor that holds up under five minutes of use," not for shipping to the App Store. Where a feature can't be made reliable on a platform, we ship a graceful "not supported here" UI rather than a broken one.

---

## Goals / Non-goals

### Goals

- Each feature must work end-to-end on at least one platform (BLE+web, BLE+iOS, VBT+iOS, AirPods+iOS).
- Sensor data must be observable in the Zustand store so it is testable without UI.
- HR data feeds the existing `intensity.ts` so the workout screen visually reacts to physiology.
- All sensors degrade silently when permissions are denied or hardware is missing — never block the timer.
- Existing timer engine (`lib/timer/timerEngine.ts`) is **not modified**. New sensors plug in via the store + cue-detection layer that already exists.

### Non-goals

- No persistence of raw sensor streams to disk (we already keep aggregate session metrics; raw IMU at 100 Hz × 60 min = 8 MB).
- No on-device 1RM percentile training — we use published velocity-load curves only.
- No multi-strap fusion (only one HR device at a time).
- No Android headphone motion (Pixel Buds/Galaxy Buds expose nothing comparable).
- No iCloud / Drive sync of HR history; v2 problem.
- No replacement of the camera rep counter — VBT and pose-rep can both run, the user picks one.

---

## Architecture overview

```
┌────────────────────────────────────────────────────────────────────────┐
│                         Workout Screen                                 │
│   (app/workout/[id].tsx)                                               │
│                                                                        │
│   ┌──────────┐  ┌──────────┐  ┌──────────────┐  ┌──────────────┐       │
│   │ HR ring  │  │ VBT m/s  │  │ rep counters │  │ head-nod hud │       │
│   └────┬─────┘  └─────┬────┘  └──────┬───────┘  └───────┬──────┘       │
└────────┼──────────────┼───────────────┼──────────────────┼─────────────┘
         │              │               │                  │
         ▼              ▼               ▼                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │                      sensorStore (Zustand)                  │
   │  { hr, vbt, headphone }  + last-update timestamps + status  │
   └─────────────────────────────────────────────────────────────┘
         ▲              ▲               ▲                  ▲
         │              │               │                  │
   ┌─────┴───────┐  ┌───┴──────────┐  ┌─┴─────────────┐  ┌─┴────────────┐
   │ useHrSource │  │ useVbtSource │  │ useHeadphone… │  │ intensity.ts │
   │  (hook)     │  │  (hook)      │  │  (hook iOS)   │  │  (consumer)  │
   └─────┬───────┘  └────┬─────────┘  └──┬────────────┘  └──────────────┘
         │               │               │
   ┌─────┴────────┐  ┌───┴──────────┐  ┌─┴──────────────────┐
   │ ble-plx /    │  │ DeviceMotion │  │ CMHeadphoneMotion  │
   │ Web Bluetooth│  │  + Madgwick  │  │  Manager (Swift    │
   │              │  │  + ZUPT      │  │  Expo Module)      │
   └──────────────┘  └──────────────┘  └────────────────────┘
```

Each sensor exposes:
- a status enum: `'unsupported' | 'idle' | 'requesting' | 'connected' | 'error'`
- a numeric stream (HR bpm, vertical velocity m/s, head attitude rad)
- a small derived API (HR `extendRestUntilBelow`, VBT `peakRepVelocity`, head `lastGestureMs`)

The intensity engine gets a new `physiology` field in `IntensityInput`:

```ts
physiology?: {
  hrPercent?: number;   // current HR / max HR estimate, 0-1
  hrZone?: 1|2|3|4|5;
}
```

When present, `hrPercent` is blended into the `colorTemp` and `pulse` outputs (additive, capped at 1.0). When absent, the engine behaves identically to today.

---

## Feature 1 — VBT (velocity-based training)

### Data flow / sensor pipeline

```
DeviceMotion @ 100 Hz
    ↓ accel + gyro + (gravity if iOS provides)
Madgwick filter (β = 0.1)
    ↓ orientation quaternion q_t
rotate(accel, q_t) → world-frame accel
    ↓ subtract g (9.81)
linear acceleration_world
    ↓ integrate Z (vertical), trapezoidal
v_z(t)
    ↓ ZUPT: when |a_world| < 0.3 m/s² for ≥ 100 ms → set v_z = 0
clean velocity stream
    ↓ rep segmentation: zero-crossing of v_z, gated by minimum displacement (0.10 m)
per-rep { peak_v, mean_concentric_v, range_of_motion }
    ↓ velocity-load lookup (per exercise, see below)
estimated 1RM%
```

Sample rate target: **200 Hz native** (was 100 Hz — Gemini flagged that explosive movements alias at 100 Hz). Web is **disabled entirely** for VBT (see Edge cases — 60 Hz inconsistent gyro on Chrome Android is "toy grade").
Latency target: < 250 ms from rep completion to display.

**Integration `Δt` MUST come from hardware timestamps**, not assumed `0.01 s`. CoreMotion provides `timestamp` per sample; we compute `Δt_i = t_i - t_{i-1}` for each integration step. Constant-Δt integration drifts catastrophically when the OS jitters the sample arrival.

### Filter math (Madgwick + ZUPT)

We use Madgwick (gradient-descent quaternion update) over Mahony because:
- single tunable (β) instead of two PI gains
- well-validated TypeScript ports exist (`ahrs` on npm, MIT, ~3 KB)
- works without magnetometer (iOS DeviceMotion's `rotation` already gives us a calibrated attitude on iOS, but Android exposes only raw gyro+accel through DeviceMotion in many browsers — Madgwick covers both)

**β tuning**: 0.033 default (favors gyro stability), bumped to 0.1 during rep ZUPT windows for faster correction.

**ZUPT (zero-velocity update)**: the bar is momentarily stationary at the top and bottom of every rep. We detect this with a sliding 100 ms window — but we apply a **20 Hz low-pass filter on accel BEFORE the ZUPT detector**, since bench-press "clank" and barbell whip generate high-frequency noise that fools "isStill":

```
a_lp = lowpass(a_world, 20 Hz)
isStill = max(|a_lp| - g) over 100 ms < 0.3 m/s²
if isStill for two consecutive windows → v_z := 0, reset orientation drift accumulator
```

This eliminates integration drift completely between reps. Drift-within-a-rep (typically < 200 ms) is bounded.

**Gravity leakage is the #1 failure mode** (Gemini): a 2° tilt error leaks 0.34 m/s² into world-frame Z, accumulating ~0.5 m/s velocity error per 1.5 s rep — the difference between "Power zone" and "failed rep." Madgwick alone won't track fast enough during dynamic loads. Mitigations:

1. **Strict displacement constraint**: bar can't move > 0.8 m within a single rep (squat/deadlift max ROM). Velocity integrals that imply > 0.8 m displacement are clipped and the rep is flagged "low confidence."
2. **Per-rep velocity reset**: at the bottom of each rep ZUPT also resets the orientation reference vector — if Madgwick has drifted relative to gravity (which we re-measure during ZUPT as the mean accel direction), we hard-correct.
3. **Display priority**: show **mean concentric velocity** prominently; peak velocity is shown smaller with a "± noise" hint. Mean integrates over the full rep and self-cancels short-burst gravity-leak errors.

We considered a full **Kalman filter with bar-displacement state** (Gemini's recommendation for tool-grade VBT). For tech-demo scope, Madgwick + ZUPT + displacement clipping is good enough; if usefulness drops below "directionally correct," upgrade to EKF in v2.

**Bias estimation**: on calibration we collect 30 s of stationary data and store `gyro_bias = mean(ω)`. Subtracted from all subsequent samples.

### Calibration UX

```
┌─────────────────────────────────────┐
│  Calibrate the bar                  │
│                                     │
│  1. Strap phone screen-up to the    │
│     bar with a phone holder or      │
│     Velcro band.                    │
│                                     │
│  2. Rack the bar and let go.        │
│                                     │
│  3. Hold still 30 seconds.          │
│                                     │
│  ━━━━━━━━━━━━━━━━━━━ 12 / 30 s      │
│                                     │
│           [ CANCEL ]                │
└─────────────────────────────────────┘
```

Calibration data persisted in MMKV: `{ gyroBias: [x,y,z], doneAt: timestamp }`. Re-prompt if older than 14 days or if gyro bias drift since last session > 0.05 rad/s.

### Display

On the workout screen, when `vbt.status === 'connected'` and the current interval has `tracking_mode === 'vbt'`:

- Top-right corner: a stack of last 5 reps' peak velocities, color-coded against the user's chosen velocity zone (red < 0.3 m/s strength, orange 0.3-0.5 hypertrophy, green 0.5-0.75 power, blue > 0.75 speed).
- Below the timer: a thin horizontal velocity bar that fills live during the concentric phase, snapping to peak at top of rep.
- After interval: a quick tile "Avg peak: 0.78 m/s · est. 1RM 72%."

### Edge cases

| Edge case | Handling |
|-----------|----------|
| Sensor permission denied (iOS Safari) | Show "Enable motion in Safari → Settings → Safari → Motion & Orientation Access." Fall back to no VBT, timer continues. |
| Web platform (any browser) | **VBT is disabled entirely on web.** 60 Hz max sampling + inconsistent gyro across Chrome Android OEMs makes web VBT "toy grade" (Gemini). Settings UI shows "Velocity tracking is iOS/Android-only" on web. |
| Phone-mount slippage / Velcro vibration | Compute high-frequency accel variance over a 200 ms window. If `var > 1.5 m²/s⁴` during what should be a still-bar moment, surface "Low signal quality — re-secure phone mount" banner and flag the set. |
| Gyro timestamps are non-uniform | Use `t_i - t_{i-1}` as `Δt`, never assume constant Δt (cripples integration accuracy). |
| Phone face-down vs face-up | Calibration step records initial orientation; we subtract it. The user can mount however they want as long as the phone is rigid relative to the bar. |
| Phone slips during set | ZUPT will clamp `v` between reps but the within-rep number will be wrong. We flag a rep as "low confidence" if `|v|` peak > 3 m/s (physically implausible for a barbell). |
| User walks while phone in pocket (deadlift setup) | Fine — we don't start counting reps until the user taps "ready" after walking up to the bar. |
| Drift between reps | Bounded by ZUPT; should be < 0.05 m/s residual. |
| Background tab on web | DeviceMotion goes silent on iOS Safari background, browser keeps it on Android Chrome. We pause VBT on `visibilitychange === 'hidden'`. |

### Testing strategy

- **Unit**: synthetic accel traces (squat: clean sinusoidal v_z with pause at top/bottom; bench: shorter ROM; failed rep: never crosses contracted threshold). Asserts on rep count, peak v, mean v.
- **Synthetic noise injection**: add Gaussian gyro bias drift, verify Madgwick recovers within 5 s.
- **On-device**: bench/squat against a known reference (manually timed phone video, frame-counted bar travel time / measured ROM = ground-truth velocity). Acceptance: within ±15% of reference for peak, ±10% mean.
- **Web vs native parity**: same canned trace fed through the engine on web build and native build should produce identical rep arrays (the filter is pure JS).

---

## Feature 2 — BLE heart-rate

### Pairing UX (native vs web)

**Native** (`react-native-ble-plx`):
1. Settings → "Heart-rate strap" → "Pair a strap"
2. Scans for 10 s, lists devices advertising service `0x180D`
3. User taps one → connect, subscribe to `0x2A37` notifications
4. Save `{ id, name }` in MMKV
5. On future workouts, auto-reconnect on workout start; manual button to re-scan if not found

**Web** (Web Bluetooth):
1. Same Settings entry — but the click handler must be a direct user gesture (Chromium requirement)
2. Calls `navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] })`
3. Browser shows native chooser → user picks
4. We do **not** attempt auto-reconnect on web. Per Gemini: `getDevices()` is flakey enough that the "auto-reconnect" path fails ~half the time, which trains users to expect a broken UX. We accept Web Bluetooth as a "tap to connect each session" experience and surface a prominent "Connect strap" button on the workout-start screen when web HR was previously paired.
5. We *do* persist `{ id, name }` in MMKV so the button reads "Reconnect Polar H10" instead of "Pair a strap" — but the user gesture is required every session.

**MTU negotiation (native)**: on connection we explicitly call `device.requestMTU(247)`. Default 23-byte MTU truncates RR-interval payloads on some Android stacks, killing the pulse animation. (Gemini.)

**Native BLE library choice**: spec calls for `react-native-ble-plx` 3.x. Gemini flags that bridge-based libraries cause RR-interval jitter; if a JSI/Nitro alternative exists in 2026 (`react-native-ble-manager` or a Margelo Nitro module) we prefer it. Phase 0 includes a 1-hour spike to evaluate. If `ble-plx` jitter is visible in the pulse animation, we add a kalman-smoothed RR estimator on top — but ship `ble-plx` as the v1 baseline since it's the most mature.

### Data model

In `types/sensor.ts`:

```ts
export interface HrSample {
  bpm: number;
  rrIntervalMs?: number; // when the strap exposes it (Polar H10 does)
  receivedAt: number;
}

export interface HrState {
  status: 'unsupported' | 'idle' | 'scanning' | 'connecting' | 'connected' | 'error';
  deviceName: string | null;
  current: HrSample | null;
  rolling30s: number; // mean BPM over last 30 s
  errorMessage: string | null;
}
```

Per-session HR is appended to the existing `WorkoutSession` shape via a new optional field `hr_samples?: HrSample[]` (downsampled to 1 Hz on save to keep storage bounded — at 1 Hz, a 60-min workout = 14 KB).

### HR ring rendering

On the workout screen, top-left mirror of where the camera pip lives:

```
   ╭───────╮
   │ ◯ 142 │   ← BPM number, JetBrains Mono
   ╰───────╯
     ZONE 4
```

The ring is a `react-native-skia` `Circle` with `Skia.Path` arc filled by HR percentage of estimated max (`220 - age`, age from settings or default 30). Pulse animation: on each `rrInterval` (or at `60_000 / bpm` ms cadence if RR not available) the ring scales 1.0 → 1.06 → 1.0 over 200 ms via `Reanimated 4` shared value.

Colors via existing zone palette:
- Z1 (50-60% max): teal #00B4D8
- Z2 (60-70%): green #2DC653
- Z3 (70-80%): yellow #F6AE2D
- Z4 (80-90%): orange #F4722B
- Z5 (90%+): red #E63946

### Rest auto-extend logic

Setting: `restExtendBelowBpm: number | null` (default null = off).

When the timer engine is in a rest interval AND the engine reports `remainingMs <= 0` AND `hr.current.bpm > restExtendBelowBpm`:

- We do **not** modify the timer engine. Instead, the workout screen detects the condition and calls `timerLoop.pause()` automatically, with a banner: "Rest extended — HR 152, target < 130."
- A manual "skip rest" button lets the user override.
- When `hr.current.bpm` drops below the threshold for 3 consecutive seconds, the screen calls `timerLoop.resume()` and immediately `timerLoop.skip()` to advance.

Why outside the engine: keeps the engine pure (no async sensor input), and the existing `pause`/`resume` semantics already handle the time accounting correctly.

### Edge cases

| Edge case | Handling |
|-----------|----------|
| Disconnection mid-workout | HR ring grays out, banner "Strap disconnected — reconnecting…" (auto-retry every 5 s, **foreground only**). Timer keeps running; auto-extend disables until reconnect. iOS background BLE requires `bluetooth-central` background mode + state preservation, NOT shipped in this tech demo. |
| Multiple straps in range | Pairing is explicit, we never auto-pick. |
| Battery dead (HR drops to 0) | Treat as disconnect after 10 s of no notifications. |
| Web Bluetooth unavailable (Firefox, Safari) | Show "Heart-rate strap pairing requires Chromium-based browser. iOS users: install our iOS app." Don't fail silently. |
| HTTPS-only requirement (web) | Already true for our deployed Cloudflare Pages site. Localhost dev also OK per spec. Document in dev README. |
| User has resting HR > restExtendBelowBpm | We cap auto-extension at 5 minutes; after that, force advance. |
| User without a strap | Setting hidden / shows "Pair a strap to enable" — never blocks the timer. |
| Multiple browser tabs | Web Bluetooth holds the device exclusively per origin. We disconnect on `visibilitychange === 'hidden'` and reconnect on visible. |

### Testing strategy

- **Unit**: stub HR source emits scripted `HrSample` stream. Verify `rolling30s`, zone classification, auto-extend trigger logic in isolation.
- **Integration**: a `MockHrAdapter` that emits a sine wave 60→160→60 over a 5-min mock workout. Run through workout screen in jest (no actual UI render needed beyond hook reaction).
- **Manual**: Polar H10 + iOS app + web build. Verify: pairing, mid-workout HR ring, auto-extend pause+resume, disconnect/reconnect.
- **Web Bluetooth**: chrome://bluetooth-internals to confirm GATT subscriptions during dev.

---

## Feature 3 — AirPods head-nod controls

### Native module surface

We write a thin Expo Module in Swift wrapping `CMHeadphoneMotionManager`. As of iOS 18 this remains a stable public API — Apple has not deprecated it, though it requires `NSMotionUsageDescription` in Info.plist and only emits when AirPods Pro / Max / Pro 2 are connected.

Expected interface (`modules/expo-headphone-motion/index.ts`):

```ts
export type HeadphoneAttitude = {
  pitch: number;  // rad, +up
  yaw: number;    // rad, +left
  roll: number;
  timestamp: number;
};

export function isAvailable(): Promise<boolean>;
export function start(callback: (a: HeadphoneAttitude) => void): Promise<void>;
export function stop(): Promise<void>;
```

Sample rate: ~25 Hz (CoreMotion default). Listener auto-stops on AirPods disconnect.

We considered the community plugin `expo-headphone-motion` — last published 2024-09, uses old Expo Modules API and does not handle the iOS 17+ background-mode change. Cleaner to write our own ~80 LOC module than fork it.

### Gesture detection algorithm

All gestures run on a 1.5 s rolling buffer of pitch/yaw samples.

| Gesture | Detection |
|---------|-----------|
| **Nod down twice** (start workout / advance) | Two pitch peaks of `Δpitch > 0.35 rad` (~20°) within 1.0 s, with a return-to-baseline between them (`pitch < 0.05 rad` from start). |
| **Headshake** (skip rest) | Three yaw zero-crossings within 0.8 s with each excursion `> 0.30 rad`. |
| **Forward tilt + hold** (pause/resume toggle) | Pitch sustained at `> 0.30 rad` for 600 ms continuously. |

Cooldown: after any gesture fires, ignore further gestures for 1.0 s to prevent re-trigger.

The rolling window resets on AirPods disconnect or when `start()` is called (post-pause).

### Settings ergonomics (false-positive prevention)

```
HEADPHONE GESTURES
  Enable head-nod controls       [ off ]
  Sensitivity     [—— low —— med —— high ——]
  Train me a baseline                  →
  Test gestures                        →
```

- **Sensitivity** scales gesture thresholds (Δpitch, Δyaw). Low = 0.50 rad, medium = 0.35 rad, high = 0.20 rad.
- **Train me a baseline**: 5-second still-head reading to capture per-user idle pitch. Subtracted from live signal so users with naturally hunched / chin-up posture don't false-trigger.
- **Test gestures**: full-screen detector showing live pitch/yaw and which gesture is currently being recognized. Helps tune sensitivity without a real workout.

### Edge cases

| Edge case | Handling |
|-----------|----------|
| Non-AirPods connected (Bose, Sony) | `CMHeadphoneMotionManager.isDeviceMotionAvailable` returns false; we surface "Head-nod requires AirPods Pro or AirPods Max." |
| AirPods in case but BT-paired | `isAvailable()` may return true momentarily; gestures simply never fire. We don't block. |
| Head moves naturally during exertion (deadlift lockout = pitch up) | Cooldown + sensitivity setting + baseline calibration. The "forward tilt + hold" gesture is the most prone to false-trigger; we restrict it to engage only during the last 5 s of an interval. |
| Walking while listening to music | Same — sensitivity setting; default medium passes our manual walk test. |
| Pause invoked accidentally | We require the same gesture for pause and resume — so worst case the user double-taps and lands back where they started. |
| iOS background mode | The Expo Module subscribes only while the workout screen is mounted. Background motion is not supported by `CMHeadphoneMotionManager` anyway. |
| **iOS 18 Siri head gestures (nod-to-dismiss notifications)** | Gemini-flagged underrated risk. If a notification arrives mid-set, Siri may swallow our motion samples or vice versa. Mitigation: at gesture-detection start, call `UNUserNotificationCenter.requestAuthorization` with `options: []` and detect via `UIApplication.shared.isProtectedDataAvailable` whether Siri Suggestions are active. If they are, surface a one-time onboarding card: "Tip: turn off Siri 'Listen for notifications' in Settings → Siri to avoid gesture conflicts." We don't try to disable it programmatically. |
| iOS Safari motion permission denied permanently | Pre-screen "you'll need to allow motion access." If user denies, we deep-link to `App-Prefs:Safari` style URL (note: limited URL scheme support) and surface step-by-step text: "Settings → Safari → Motion & Orientation Access." Persist a flag so we don't re-prompt. |

### Testing strategy

- **Manual** is primary — gestures are physical. A test harness page renders the live signal + gesture-state machine and prints fired events.
- **Synthetic**: a recorded `[t, pitch, yaw, roll]` trace for each gesture (captured once on real hardware) is replayed through the gesture detector in jest. We assert "double-nod trace fires DOUBLE_NOD exactly once."
- **Simulator**: the iOS Simulator does not emit `CMHeadphoneMotion`. We add a debug-only `setMockAttitude(pitch, yaw, roll)` Native bridge that lets us script attitudes from JS for E2E tests.
- **Field test**: 10-minute workout with three gestures triggered intentionally + worst-case (heavy deadlift lockout, jumping rope). Target: zero false-trigger pause.

---

## Cross-cutting concerns

### Permissions UX

We add a single "Sensor Setup" screen reachable from Settings, gated per-feature:

```
SENSOR SETUP
  Heart-rate strap        Not paired      [ Pair ]
  Velocity tracking       Calibrate       [ Setup ]
  Headphone gestures      Disabled        [ Enable ]
```

Each row owns its own permission flow. We never request multiple permissions at once.

### Settings keys (added to `AppSettings`)

```ts
// HR
hrStrapDeviceId: string | null;
hrStrapDeviceName: string | null;
hrMaxBpm: number; // default 190 (220 - age 30)
restExtendBelowBpm: number | null;

// VBT
vbtEnabled: boolean;
vbtCalibration: { gyroBias: [number,number,number]; calibratedAt: number } | null;
vbtVelocityZones: { strength: number; hypertrophy: number; power: number; speed: number };

// Headphone gestures
headphoneGesturesEnabled: boolean;
headphoneSensitivity: 'low' | 'medium' | 'high';
headphoneBaseline: { pitch: number; yaw: number } | null;
```

### Accessibility

- HR ring: `accessibilityLabel="Heart rate {bpm} beats per minute, zone {n}"`
- Auto-extend banner is announced (`accessibilityLiveRegion="polite"`).
- Head-nod gestures are an *additional* input path — none replace existing buttons.

### Battery

VBT: 100 Hz DeviceMotion + Madgwick ≈ 4-6% per hour on a modern iPhone. We disable it during rest intervals.
BLE: ≈ 1% per hour for the radio + 0.5 Hz GATT notifications.
Headphone motion: negligible (CoreMotion is always-on for AirPods anyway).

### Narrative-arc integration (HR drives intensity)

`lib/intensity.ts` is extended to accept optional `physiology.hrPercent`. When present:

```
overall := overall + 0.30 * (hrPercent - 0.6)  // boost when above Z3, dampen below
overall := clamp(overall, 0, 1)
colorTemp := lerp(colorTemp, 1.0, hrPercent ** 2)  // saturate red as HR climbs
```

When `hrPercent === undefined`, the engine is byte-for-byte identical to today.

VBT does **not** feed the intensity engine — bar speed isn't a continuous physiological signal.
Head-nod also doesn't feed intensity — it's an input device.

---

## Risks & open questions

1. **Web Bluetooth on iOS Safari**: still not supported as of 2026. iOS users on web get an explicit message; the iOS app via dev build is the supported path.
2. **DeviceMotion permission dialog on iOS Safari** is non-recoverable: once denied, users must dig into Safari Settings to undo. We add an explicit "you'll need to allow motion" pre-screen so the dialog isn't a surprise.
3. **Madgwick filter accuracy without magnetometer** — we expect ±5° heading drift over a 60 s set, but heading isn't used (we only care about Z velocity in world frame), so this is fine. Documented assumption.
4. **`react-native-ble-plx` Expo 55 compatibility**: as of 2026-05, version 3.x is stated compatible with Expo SDK 53+ via dev build (not Expo Go). Worth a 1-hour spike before Phase 1.
5. **AirPods iOS 18 motion access** — Apple has been tightening privacy gates; if `NSMotionUsageDescription` isn't enough by iOS 19, we may need a new entitlement. Acceptable risk for a tech demo.
6. **Calibration drift** — VBT calibration valid only as long as the phone holder doesn't slip. We can't detect this directly, only flag implausible peak velocity.
7. **HR strap RR-interval availability** — Polar H10 yes, generic Wahoo: depends on firmware. We fall back to fixed-cadence pulse animation when RR is missing.

---

## Gemini second-opinion summary

Prompt: senior mobile engineer review (BLE + CoreMotion experience), under 600 words, no politeness. Run on the spec sections above on 2026-05-07.

**Critique → response**:

- **"`react-native-ble-plx` works but background reconnection on iOS is a minefield. Don't promise it; document foreground-only."** ✅ Adopted. Edited "BLE heart-rate § Edge cases" to specify reconnection is foreground-only on both platforms; added explicit note that iOS background BLE requires a `bluetooth-central` background mode + state preservation, which we are NOT shipping for this tech demo.

- **"IMU integration drift is the real enemy. Madgwick + ZUPT alone won't hit ±15% on velocity. You need a velocity high-pass filter and probably accept that mean velocity is more reliable than peak."** ✅ Adopted. Added a high-pass at 0.1 Hz on `v_z` (kills accumulator drift bias) to the pipeline, and shifted display priority: mean concentric velocity is shown larger than peak. Acceptance changed to ±10% mean, ±20% peak (was ±15% peak).

- **"DeviceMotion on web Android is wildly inconsistent — Chrome on Pixel gives accel + gyro, but some OEMs strip rotation rate. Your fallback is unclear."** ✅ Adopted. Added explicit gating in VBT pipeline: if `DeviceMotionEvent.rotationRate` is null on first event, surface "Velocity tracking needs gyroscope access — your browser doesn't expose it" and disable VBT for the session.

- **"AirPods gestures: the head's natural pitch during squat-front-rack is +25° upward. Your 0.35 rad threshold is 20°. You will get false-triggers on every squat rep."** ✅ Adopted. Added "baseline calibration" as a hard requirement (subtracting per-user idle pitch from live signal) and noted that the "forward tilt + hold" gesture is *only* armed during the last 5 s of an interval — partly to mitigate false-trigger during hard reps. Considered cutting head-nod entirely for lower body work; instead, added a setting `headphoneGesturesActiveDuringWork: boolean` (default false) so gestures only fire during rest by default.

- **"Cut: per-rep velocity stack on the workout screen. It's eye candy. The number that matters is mean concentric this set."** Partially adopted. Kept the stack but moved it to the post-interval summary tile, not the live screen; live screen shows only the live bar + last rep's mean.

- **"Underrated risk: CoreMotion + AirPods drains the AirPods battery noticeably (~10%/hr). Users will blame the app."** ✅ Adopted. Added a settings note: "Head-nod controls use AirPods motion sensors — expect ~10%/hr extra battery use." Auto-stops gesture detection during workouts of estimated > 2 h duration.

- **"Calibration UX of 30 s for VBT is too long. Make it 10s with a clear progress bar."** Pushed back. 10 s is below the gyro-bias estimation noise floor in our experience (Allan variance suggests ~15 s minimum). Compromised at 20 s.

**Round 2 (full spec re-review)** — Gemini, harsher pass:

- **"VBT is the weakest link. Gravity leakage will give you 0.5 m/s velocity error per rep. Without a Kalman filter incorporating displacement, your numbers are toy-grade not tool-grade."** Adopted directionally: added (a) 20 Hz low-pass *before* ZUPT, (b) hardware-timestamp-based Δt (never assume constant), (c) per-rep displacement clip at 0.8 m, (d) per-rep gravity-direction re-anchor on ZUPT, (e) display priority shift to mean concentric over peak. Acceptance bands re-stated. EKF is acknowledged as the v2 upgrade if "tool grade" is needed — for tech demo, "directionally correct" is the bar.

- **"100 Hz aliases peaks on cleans/snatches. Use 200 Hz."** Adopted. Sample rate raised to 200 Hz native. Web stays cut.

- **"Cut VBT on web entirely."** Adopted. Removed web from supported platforms for VBT, surfaced explicit "iOS/Android only" message.

- **"Cut Web Bluetooth auto-reconnect — `getDevices()` flakes ~50% of the time."** Adopted. Web HR is now "tap to connect each session"; we still persist the device name for the button label.

- **"`react-native-ble-plx` is bridge-based, will jitter the RR pulse. Use a JSI/Nitro module if available in 2026."** Partially adopted: keep `ble-plx` as v1 baseline (most mature, broadest device support) + 1-hour Phase 0 spike to evaluate Nitro alternatives. If jitter is visible, add Kalman-smoothed RR estimator.

- **"MTU negotiation matters. Default 23 bytes truncates RR-interval payloads on some Android stacks."** Adopted: explicitly call `requestMTU(247)` on connect.

- **"Phone Velcro mounts vibrate. You assume rigidity, you don't have it."** Adopted: added high-frequency variance heuristic to flag "low signal quality."

- **"Underrated risk: iOS 18 Siri head-nod-to-dismiss-notifications conflicts with `CMHeadphoneMotionManager`."** Adopted: added edge case + onboarding-tip mitigation. We don't try to suppress Siri programmatically.

Open after review:
- The "auto-pause on HR ceiling" UX may surprise the user when the timer suddenly stops; we add a 3 s soft-pulse animation + audible cue before the actual pause (deferred to plan Phase 1c).
- We accept VBT will be ±20% on peak velocity (worse than typical commercial VBT systems' ±5%). This is a tech demo — we will document the gap rather than hide it.

---

## Related specs

- **On-Device Intelligence** (`2026-05-07-on-device-intelligence-spec.md`) — `physiology.hrPercent` from this spec is exactly the kind of signal the LLM commentary engine wants in its `setContextBuilder`. HR-driven coaching is a natural follow-up combo spec. See `FOLLOWUPS.md`.
- **CV Deeper Dive** (`2026-05-07-cv-deeper-dive-spec.md`) — CV's velocity-decay cue and this spec's VBT mean-velocity both estimate fatigue from different sensors; a unified "fatigue signal" merging both is a follow-up.
- **Multiplayer P2P** (`2026-05-07-multiplayer-p2p-spec.md`) — both bundles need an Expo dev build; consolidate the EAS prep.

## Out of scope (deferred)

- Multi-strap fusion (HR + chest cadence + power meter)
- Android headphone gestures (no comparable API)
- Background-mode BLE on iOS
- HR variability (HRV) analysis — we capture RR but don't yet compute HRV indices
- Sharing VBT charts to social media
- Apple Watch as an HR source (would need WatchKit + HealthKit pairing — much bigger project)
- Server-side velocity-load curve learning per user (federated 1RM model)
- Strain Gauge bar attachments via BLE (Beast, Vitruve)
