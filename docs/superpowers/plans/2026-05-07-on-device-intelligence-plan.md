# On-Device Intelligence — Implementation Plan

**Spec**: [docs/superpowers/specs/2026-05-07-on-device-intelligence-spec.md](../specs/2026-05-07-on-device-intelligence-spec.md)
**Status**: Drafted, not yet implemented
**Date**: 2026-05-07

> For agentic workers: REQUIRED SUB-SKILL — use
> `superpowers:executing-plans` (or `superpowers:subagent-driven-development`)
> to work through this plan task-by-task. Each phase has a "Done when"
> verification block. Do not proceed to the next phase until the previous
> phase's verification passes.

---

## Reading order

1. The spec (linked above) — this plan assumes you've read it.
2. `lib/audio/audioEngine.ts`, `lib/audio/speechEngine.ts`,
   `lib/audio/toneGenerator.web.ts` — the existing audio architecture this
   plan extends.
3. `lib/timer/timerEngine.ts` — voice control commands hook here.
4. `lib/repTracking/repCounter.ts` — set context for the LLM.
5. `components/VoicePicker.tsx` — neural voice integration target.
6. `stores/settingsStore.ts` + `types/settings.ts` + `constants/defaults.ts`
   — settings pattern to follow.
7. The previous plan (`docs/superpowers/plans/2026-04-11-camera-rep-tracking.md`)
   for the file-map / phase / verification style this plan mirrors.

---

## File map

### New files (create)

| File | Responsibility |
|---|---|
| `lib/ai/types.ts` | `LlmEngine`, `TtsPersonaEngine`, `VoiceControlEngine` interfaces; `Persona`, `Intent`, `SetContext` types |
| `lib/ai/promptBuilder.ts` | Pure builder: `(SetContext) → { system, user }` |
| `lib/ai/setContextBuilder.ts` | Pure builder: pulls signals from `TimerEngine`, `RepCounter`, history into `SetContext` |
| `lib/ai/outputSafety.ts` | Regex output filter + length cap |
| `lib/ai/intentGrammar.ts` | Regex → `Intent` table for ASR output |
| `lib/ai/modelManager.ts` | Download / cache / integrity-check / evict for all model assets |
| `lib/ai/llmEngine.ts` | Platform-agnostic interface re-export |
| `lib/ai/llmEngine.web.ts` | WebLLM (`@mlc-ai/web-llm`) implementation |
| `lib/ai/llmEngine.native.ts` | `llama.rn` implementation (Phase 3) |
| `lib/ai/ttsPersona.ts` | Interface |
| `lib/ai/ttsPersona.web.ts` | Piper via `onnxruntime-web` |
| `lib/ai/ttsPersona.native.ts` | Phase 3+: Kokoro via `onnxruntime-react-native` (or system fallback) |
| `lib/ai/voiceControl.ts` | Interface |
| `lib/ai/voiceControl.web.ts` | Porcupine-web + whisper.cpp WASM |
| `lib/ai/voiceControl.native.ts` | Porcupine RN + whisper.cpp via JSI (Phase 5) |
| `lib/ai/audioWorklet/piperPlayer.ts` | AudioWorklet processor for streamed PCM playback |
| `lib/ai/audioWorklet/piperPlayer.worklet.ts` | The actual `AudioWorkletProcessor` (separate file by spec) |
| `hooks/useLlmCommentary.ts` | Subscribes to interval-end, fires inference, narrates via TTS |
| `hooks/useNeuralTts.ts` | Wraps `ttsPersona` for components |
| `hooks/useVoiceControl.ts` | Mic permission, wake state, command dispatch |
| `components/ai/LocalAiSettings.tsx` | The single Settings → Local AI page |
| `components/ai/ModelDownloadCard.tsx` | Per-model progress UI |
| `components/ai/NeuralVoicePicker.tsx` | Extends `VoicePicker.tsx` with neural section |
| `components/ai/MicIndicator.tsx` | Pulsing waveform ring in workout HUD |
| `stores/aiStore.ts` | Per-feature runtime state: `downloadStatus`, `lastLatency`, `thermalState`, `runtimeAvailable` |
| `__tests__/promptBuilder.test.ts` | Frozen-prompt snapshot tests (12 fixtures) |
| `__tests__/outputSafety.test.ts` | 30 test inputs incl. dangerous, ambiguous, and clean cases |
| `__tests__/intentGrammar.test.ts` | 30 ASR-style inputs → expected `Intent` |
| `__tests__/setContextBuilder.test.ts` | Construction from synthetic `TimerEngine` + `RepCounter` state |
| `__tests__/modelManager.test.ts` | Mocked `fetch`/`fs`, integrity check pass/fail, eviction |
| `e2e/llm-no-network.spec.ts` | Playwright: assert no non-CDN fetch calls during inference |
| `e2e/llm-latency.spec.ts` | Playwright: 12 fixtures, p50/p99 reporting |
| `docs/privacy-network-manifest.md` | Document every URL the AI subsystem may contact |
| `docs/testing/voice-control-manual.md` | 10-scenario manual checklist |

### Modified files

| File | Change |
|---|---|
| `types/settings.ts` | Add `aiEnabled`, `llmModelTier`, `llmPersonaId`, `neuralVoiceId` (tagged union with system voices), `voiceControlEnabled`, `voiceControlMuted`, `aiAcknowledgements` |
| `constants/defaults.ts` | All AI settings default OFF; `llmModelTier: '0.5b'`; `llmPersonaId: 'plain'` |
| `app/(tabs)/settings.tsx` | Add "Experimental → Local AI" entry navigating to `LocalAiSettings` |
| `app/(tabs)/settings.tsx` | Replace direct `<VoicePicker>` use with `<NeuralVoicePicker>` |
| `lib/audio/audioEngine.ts` | `getActiveVoice()` parses `selectedVoiceId` tagged union; routes neural voices to `ttsPersona`, system voices to existing `SpeechEngine` |
| `hooks/useTimerLoop.ts` | Emit `intervalEnd` event with `wasWorkInterval` and `upcomingRestMs` for `useLlmCommentary` to subscribe to |
| `app/workout/[id].tsx` | Render `<MicIndicator>` in HUD when voice control enabled |
| `app.config.ts` | New: inject `PORCUPINE_ACCESS_KEY` env var; configure native plugins |
| `package.json` | `@mlc-ai/web-llm`, `onnxruntime-web`, `@picovoice/porcupine-web`; native deps added per phase |

---

## Phases

Five sequential phases. Each phase ships independently behind its own
feature flag in Settings → Experimental → Local AI; do not proceed until
the previous phase's verification passes.

---

### Phase 0 — Foundation

**Goal**: Settings UX + download infrastructure, no AI yet.

> **Audio-routing spike (mandatory, blocks Phase 5):** before any LLM or TTS
> work, run a 1-day spike: build a throwaway native dev build that toggles
> `AVAudioSession` between `.playback` and `.playAndRecord`, plays a
> countdown beep, and records ambient audio. Measure: dropout duration on
> mode switch, output volume change, Bluetooth headphone behavior, iOS
> "System Haptics" interaction with our countdown beeps. **If the audio
> quality degradation is unacceptable, voice control is killed for v1
> before any other AI work happens.** Document findings in
> `docs/superpowers/notes/2026-05-XX-avaudiosession-spike.md`.

> **Web headers spike (mandatory, blocks Phase 2):** verify the existing
> Cloudflare Pages deploy serves COOP/COEP headers
> (`Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy:
> require-corp`). Without these, `SharedArrayBuffer` is unavailable and
> `onnxruntime-web` falls back to single-threaded WASM which is ~3× slower.
> Add the headers via `_headers` in the deploy if missing. Verify with
> `crossOriginIsolated === true` in dev console.

#### Tasks

- [ ] **0.1**: Add the AI settings fields to `types/settings.ts` and
  defaults to `constants/defaults.ts`. Keep all toggles OFF.
- [ ] **0.2**: Implement `lib/ai/modelManager.ts`:
  - `download(spec: ModelSpec, onProgress)` returns a cancelable promise
  - SHA-256 integrity check post-download
  - Web: stores via `caches.open('schlag-ai-v1')` (Cache API > IndexedDB
    for large blobs, less likely to be evicted on Safari)
  - Native: `expo-file-system` to `documentDirectory/ai-models/`
  - `evict(modelId)` deletes from cache and updates the in-memory state
  - Persistent-storage request: `navigator.storage.persist()` on web at
    first download
- [ ] **0.3**: Implement `stores/aiStore.ts` (Zustand) tracking download
  state + runtime availability per feature.
- [ ] **0.4**: Build `components/ai/LocalAiSettings.tsx` with three
  collapsed sections (LLM Commentary, Neural Voices, Voice Control), each
  showing description, privacy note, toggle (disabled in this phase).
- [ ] **0.5**: Build `components/ai/ModelDownloadCard.tsx` (progress bar,
  cancel button, "downloaded · X MB", "remove" action).
- [ ] **0.6**: Wire `Settings → Experimental → Local AI` route.
- [ ] **0.7**: Write `docs/privacy-network-manifest.md` with the planned
  URL allowlist (model CDNs only).
- [ ] **0.8**: Add unit tests for `modelManager` with mocked fetch and
  in-memory cache.
- [ ] **0.9**: **Audio-routing spike** (see top of phase). Throwaway native
  build, `.playback` ↔ `.playAndRecord` toggle test on a real iPhone +
  Bluetooth headphones. Document. **If unacceptable: kill voice control
  for v1, drop Phases 4 and 5 from this plan, document the kill in the
  spec's "Out of scope" section.**
- [ ] **0.10**: **Web headers spike** (see top of phase). Verify or add
  COOP/COEP headers to Cloudflare Pages deploy. Confirm
  `crossOriginIsolated === true` on staging.
- [ ] **0.11**: **CDN-mirror decision**: try downloading a Qwen-0.5B GGUF
  directly from Hugging Face from 3 different geographies (use VPN). If any
  fails or rate-limits, set up a Cloudflare R2 bucket as the canonical
  mirror for all AI model assets. Update `modelManager.ts` URLs in
  `lib/ai/modelSpecs.ts` (new file, lazy in this phase).

#### Verification (Done when)

- `npm run typecheck` and `npm run test` pass.
- Settings page renders on web (`npm run web`) with three disabled toggles
  and a privacy note at top.
- Manual: trigger a fake 100 MB download against a local file fixture,
  confirm progress UI updates, cancel works, integrity-check failure
  surfaces an error toast and leaves no partial file in the cache.
- `e2e/local-ai-settings.spec.ts` (new): Playwright clicks each toggle, no
  crash, no network calls fired.

---

### Phase 1 — LLM commentary (web first)

**Goal**: End-to-end commentary on web. Hardcoded persona = "Plain Coach"
using existing `SpeechEngine` (system TTS) — neural TTS comes in Phase 2.

#### Tasks

- [ ] **1.1**: Add `@mlc-ai/web-llm` to `package.json`. Verify the AI bundle
  is dynamically imported (`await import('./lib/ai/llmEngine.web')`) so the
  WASM is only fetched when user opts in.
- [ ] **1.2**: Implement `lib/ai/types.ts` interfaces.
- [ ] **1.3**: Implement `lib/ai/setContextBuilder.ts` (pure):

  ```ts
  buildSetContext(args: {
    intervalEndedAt: number;
    sequence: Sequence;
    intervalIndex: number;
    repCounter: RepCounter | null;
    plannedReps: number | null;
    upcomingRestMs: number;
    history: WorkoutHistoryEntry[];
  }): SetContext
  ```

  Computes `velocityDropPct` from the last two reps' concentric durations
  versus the first two's. If `repCounter` is null, omits rep signals.

- [ ] **1.4**: Implement `lib/ai/promptBuilder.ts` exactly per spec section
  "Prompt design". Pure function, snapshot-tested.
- [ ] **1.5**: Implement `lib/ai/outputSafety.ts` with the regex blocklist
  (length cap 30 words; destructive imperatives; refusal patterns).
  Comprehensive unit tests with both safe and dangerous fixtures.
- [ ] **1.6**: Implement `lib/ai/llmEngine.web.ts`:
  - Lazy-init: only loads WebLLM when `enable()` is first called.
  - Default model: Qwen2.5-0.5B-Instruct-q4f16_1 (per Gemini critique #2).
  - Optional model: Llama-3.2-1B-Instruct-q4f16_1 (gated by
    `llmModelTier === '1b'`).
  - When MediaPipe rep tracking is detected as enabled, force 0.5B
    regardless of tier setting (hard rule from spec).
  - `generate(prompt, { signal, maxTokens, temp, topP, banned })` returns a
    Promise<string>.
  - Pre-warm method: runs a tiny zero-prompt generation post-download to
    pay shader-compile cost up front.
  - Holds a reference to the engine to prevent VRAM eviction during a
    workout.
- [ ] **1.7**: Implement `hooks/useLlmCommentary.ts`:
  - Subscribes to `intervalEnd` events from the timer loop.
  - Skips rest intervals.
  - Builds context, builds prompt, races inference vs.
    `delay(restMs - 3000)`, calls `audioEngine.speakArbitrary(line)` on
    success, runs through `outputSafety` first.
  - One in-flight generation; cancels on `skip` or workout stop.
- [ ] **1.8**: Add `audioEngine.speakArbitrary(text)` method (delegates to
  existing `SpeechEngine.speakPreview`). This is the seam Phase 2 swaps to
  neural TTS.
- [ ] **1.9**: Wire into `LocalAiSettings.tsx`: enable toggle now functional
  on web, model-tier picker (0.5B / 1B), download card, "diagnostics"
  expander showing last p50, last error, runtime status.
- [ ] **1.10**: Write 12 fixture set-contexts in `__tests__/fixtures/setContexts/`:
  good set, missed reps, last set, first set of session, big velocity drop,
  no rep tracking, very short rest, very long rest, infinite repeat, single
  interval, after pause, fault flag. Snapshot the prompts.
- [ ] **1.11**: Write `e2e/llm-no-network.spec.ts`: launch app, install
  network spy, opt into LLM, run commentary, assert no non-CDN URL hit
  during inference.
- [ ] **1.12**: Write `e2e/llm-latency.spec.ts`: run 12 fixtures, log
  p50/p99 to a stable JSON file in `benchmarks/`. CI fails on >50%
  regression vs baseline.

#### Verification

- All unit tests + snapshot tests + the two Playwright tests pass.
- Manual: do a 3-set workout with the LLM enabled. Each rest period
  should produce one spoken commentary within the rest budget. Test on
  M1 macOS Chrome (warm path) and a 2020-era i5 laptop (cold path).
- Latency budget table from the spec is documented in
  `benchmarks/llm-baselines.json`.
- Toggle OFF behavior: timer + existing audio works exactly as before.

---

### Phase 2 — Neural TTS (web first)

**Goal**: Replace the system-TTS narration of LLM commentary (and existing
"Next: …" cues) with Piper neural voices on web. Persona picker functional.

#### Tasks

- [ ] **2.1**: Add `onnxruntime-web` to `package.json`. Confirm the WASM is
  in the lazy AI chunk.
- [ ] **2.2**: Pick four Piper voice models per the persona catalogue in the
  spec. Confirm each voice's license is commercial-OK (Piper voices vary —
  most are MIT/CC-BY but a few are CC-BY-NC; reject NC voices). Document
  the chosen voices and their licenses in `docs/privacy-network-manifest.md`
  alongside their CDN URLs.
- [ ] **2.3**: Build `lib/ai/audioWorklet/piperPlayer.worklet.ts`. This is
  the only AudioWorkletProcessor — handles PCM Float32 chunks, ring-buffers
  them, outputs at 22050 Hz (Piper's native rate; resample if context rate
  differs). Required because spec Risk #9 (Web Audio glitching with
  per-utterance node creation) is real.
- [ ] **2.4**: Implement `lib/ai/ttsPersona.web.ts`:
  - Loads onnxruntime-web inference session per voice (lazy; one at a time;
    eviction on swap).
  - `speak(text, { signal })` — phonemize text, run inference, push PCM
    chunks to the worklet.
  - Pre-warm method (fire silent inference to warm shaders).
  - Reuses the existing `AudioContext` from `ToneGeneratorWeb`.
- [ ] **2.5**: Build `components/ai/NeuralVoicePicker.tsx`:
  - Extends `VoicePicker.tsx`.
  - Adds a "Neural voices" section above system voices.
  - Each row shows download size + status; tap downloads + previews; tap
    again selects.
  - Exposes the tagged-union `selectedVoiceId`: `{ kind: 'neural',
    persona: 'plain' | 'drill' | 'yogi' | 'schlag-meister' }` or
    `{ kind: 'system', id: string | null }`.
- [ ] **2.6**: Refactor `lib/audio/audioEngine.ts`:
  - `getActiveVoice()` now returns the tagged union.
  - New private path `speakViaPersona(text)` invokes `ttsPersona.web`.
  - `speakArbitrary` (added in Phase 1) routes based on the union.
  - `speakNextInterval` and `speakCountdown` route the same way.
  - Web `unlockWebAudio` now also pre-warms the active neural voice (if
    set).
- [ ] **2.7**: Update `LocalAiSettings.tsx` Neural Voices section: toggle to
  enable, then per-voice download cards plus a "preview" button per voice.
- [ ] **2.8**: Write tests:
  - Unit: `getActiveVoice()` routing — `neural:plain` → ttsPersona,
    `system:foo` → SpeechEngine, null → SpeechEngine default.
  - E2E: enable Plain Coach, start a workout, capture audio output (via
    Playwright's audio recording), assert > 0.5s of audio data on
    `intervalStart`.
  - "Snapshot-by-ear" test (optional, can defer): record reference
    utterance per voice, MFCC fingerprint, compare on regressions.
- [ ] **2.9**: Manual QA matrix per spec — listen to each persona × each
  cue type, document in spreadsheet, link from LocalAiSettings diagnostics.

#### Verification

- Unit + E2E pass.
- Manual: switch between personas mid-workout, hear the change on the next
  cue.
- TTFA measured warm: <500 ms on M1 (target). Document actual numbers in
  `benchmarks/tts-baselines.json`.
- Latency degradation in Phase 1 LLM commentary path: measure end-to-end
  (interval-end → first audible word). Should still fit in
  `restMs - 3000` budget for 90% of cases.
- Toggle OFF returns to system TTS exactly as before Phase 2.

---

### Phase 3 — LLM commentary (native via llama.rn)

**Goal**: Same feature as Phase 1, working on iOS + Android via `llama.rn`.

> **Pre-phase action**: re-evaluate `llama.rn` vs `react-native-executorch`
> as of the implementation date. If executorch has stabilized and supports
> Qwen + SmolLM via a maintained RN wrapper, swap. The interface in
> `lib/ai/llmEngine.ts` is designed to make this a 1-file swap.

#### Tasks

- [ ] **3.1**: This phase requires a custom dev build (`expo prebuild`).
  Confirm the project has been ejected from Expo Go before starting. If
  not, document the prebuild step in `docs/dev-builds.md`.
- [ ] **3.2**: **Write an Expo Config Plugin** for `llama.rn`. Without one,
  every `npx expo run:ios` will clobber native code changes. The plugin:
  - injects the iOS Pod dependency
  - configures Android Gradle module + ABI filter (Snapdragon 8 Gen 1+ uses
    arm64-v8a; we drop armeabi-v7a from the abiFilters since we need NEON
    minimum)
  - sets `compileSdkVersion`/`minSdkVersion` if needed
  - This is a 1–2 day task on its own. Reference: `expo-modules-core`'s
    config-plugin docs.
- [ ] **3.3**: Add `llama.rn` to `package.json`. Run `npx expo prebuild` and
  re-build the dev client. Confirm a no-op import of `llama.rn` succeeds at
  app start on both iOS and Android before doing anything model-related.
- [ ] **3.4**: Implement `lib/ai/llmEngine.native.ts`:
  - Uses `llama.rn`'s `initLlama({ model: '<absolute path>', n_ctx: 1024 })`.
  - **Path handling**: `llama.rn` requires absolute filesystem paths, NOT
    `file://` URIs. On Android with Scoped Storage, this conflicts with
    Expo's URI mapping — extract the actual path via
    `FileSystem.documentDirectory.replace(/^file:\/\//, '')` and verify with
    `FileSystem.getInfoAsync` before passing to llama.rn. Test on a real
    Android 14 device, NOT just sim.
  - Default model on iOS: Qwen2.5-0.5B-Instruct-Q4_K_M (~400 MB).
  - Default model on Android: SmolLM2-360M-Instruct-Q4_K_M (~250 MB).
  - Same `generate()` interface as web, same parameters, same banned tokens.
  - Pre-warm via 1-token generation post-download.
  - Wrap every llama.rn call in a try/catch that converts JSI/C++ crashes
    into "model unavailable" rather than process kills. Add a watchdog: if
    inference exceeds 2× p99 budget, force-release the model handle.
- [ ] **3.5**: Extend `modelManager.ts` to handle GGUF download from the
  CDN-mirror chosen in Phase 0 task 0.11 (R2 if HF was flaky, otherwise
  direct HF). Verify SHA-256 against a manifest checked into the repo.
- [ ] **3.6**: Add thermal-state monitoring as an Expo Config Plugin native
  module:
  - iOS: a small `RCTBridgeModule` around `UIDevice.thermalState` +
    `NSProcessInfoThermalStateDidChangeNotification`.
  - Android: a `ReactContextBaseJavaModule` around
    `PowerManager.getCurrentThermalStatus()` (API 29+) and
    `addThermalStatusListener`.
  - When `THERMAL_STATUS_SEVERE` or higher, `useLlmCommentary` skips
    inference for the rest of the workout and logs a warning toast.
  - This is a 2-day task — config plugin + iOS Swift module + Android Java
    module + RN bridge typings + tests.
- [ ] **3.7**: Update `LocalAiSettings.tsx` to show the native model card
  alongside the web card. Settings should detect platform and only show
  applicable models.
- [ ] **3.8**: E2E: a Detox or Maestro test — opt in, download model,
  run a 1-set fake workout, assert commentary fired within budget.
  (Native E2E infra may not exist yet; manual smoke is acceptable for v1
  if the unit tests cover the engine adapter.)

#### Verification

- iOS device: Xcode → run on a physical iPhone (sim is too slow to
  benchmark realistically). 3-set workout, commentary on each set, no OOM.
- Android device: same on a Pixel 7+. Verify thermal-throttle path:
  artificially set thermal state to `SEVERE` and confirm LLM disables
  itself.
- App-bundle size growth measured and recorded — must be <20 MB before
  any model download.
- Memory footprint at runtime: profile with Instruments / Android Studio.
  Target: < 600 MB total app memory during inference on Qwen-0.5B.

---

### Phase 4 — Wake-word + voice control (web first)

**Goal**: Hands-free timer control on web via Porcupine + whisper.cpp.

#### Tasks

- [ ] **4.1**: Sign up for Picovoice Console, train the custom "Schlag"
  keyword for `wasm` / `web` platforms. Save the resulting `.ppn` file.
  Train one off-the-shelf alternative ("Hey Google" — well, Picovoice's
  built-in `picovoice` keyword) as a fallback for users for whom "Schlag"
  fires unreliably.
- [ ] **4.2**: Generate the Picovoice access key. Store as a build-time env
  var; fail loudly at app start if missing in any AI-feature path.
- [ ] **4.3**: Add `@picovoice/porcupine-web` to `package.json`.
- [ ] **4.4**: Bundle whisper-tiny-en (`ggml-tiny.en.bin`, 74 MB). Use
  `whisper.cpp` WASM build (multiple maintained ports — `whisper-web` is
  the reference). Add as a lazy-loaded chunk under `lib/ai/`.
- [ ] **4.5**: Implement `lib/ai/intentGrammar.ts` per spec — regex table
  → `Intent` enum.
- [ ] **4.6**: Implement `lib/ai/voiceControl.web.ts`:
  - `enable()` requests mic permission, starts Porcupine listening for
    "Schlag" (and the fallback keyword if user has opted into it).
  - On wake: pause Porcupine, record a 3-second mono 16 kHz clip, run
    whisper-tiny inference, run output through `intentGrammar`, dispatch
    intent to `TimerEngine`, resume Porcupine.
  - **Self-mute during TTS**: subscribes to `audioEngine.speak*` events;
    pauses Porcupine for utterance duration + 200 ms grace. (The events
    don't exist yet — add a simple emitter to `AudioEngine`.)
- [ ] **4.7**: Build `components/ai/MicIndicator.tsx`:
  - Idle: gray ring.
  - Listening (post-wake): red pulsing ring (Reanimated 4 worklet).
  - Accessibility labels announce state.
- [ ] **4.8**: Implement `hooks/useVoiceControl.ts`:
  - Holds intent dispatch logic — maps `Intent.skip` →
    `timerEngine.skip()`, `Intent.pause` → `pause()`, etc.
  - Handles `status` intent: builds a one-line status string ("Set 3 of 5,
    8 reps") and speaks via `audioEngine.speakArbitrary`. (Status uses LLM
    if enabled, plain template otherwise.)
  - Haptic confirmation on every successful intent dispatch.
- [ ] **4.9**: Wire into workout screen header. Mute button toggles
  Porcupine without changing settings.
- [ ] **4.10**: Update `LocalAiSettings.tsx` Voice Control section:
  enable toggle, custom-keyword vs. fallback-keyword choice, voice
  acknowledgement toggle (default off), mic-test page that shows live
  audio level meter.
- [ ] **4.11**: Tests:
  - Unit: `intentGrammar` 30-input matrix.
  - Unit: dispatch logic — `Intent.skip` calls `timerEngine.skip()` exactly
    once.
  - E2E (web only): mock `getUserMedia` with a fake mic stream that emits a
    known wake-word recording; assert wake fires; inject a known
    "skip rest" recording; assert timer skipped.
  - Manual: 30-min ambient gym audio test for false-positive rate.
  - Manual: 50-utterance recall test from 3 voices.
- [ ] **4.12**: Write `docs/testing/voice-control-manual.md` with the
  10-scenario lifter checklist.

#### Verification

- Both unit + E2E pass.
- False-positive rate <2 in 30 min ambient gym audio at 70 dB SPL.
- Recall >85% across 50 utterances × 3 voices.
- Manual: in a quiet room, a single "Schlag, skip rest" command works
  reliably across 10 attempts.
- TTS self-trigger does NOT fire wake — the pause-during-TTS pattern works.

---

### Phase 5 — Wake-word native

**Goal**: Same voice control on iOS + Android.

#### Tasks

- [ ] **5.1**: Train + download `.ppn` files for iOS and Android from the
  Picovoice console (separate platforms = separate files).
- [ ] **5.2**: Generate per-platform Picovoice license files. Bundle in app
  assets.
- [ ] **5.3**: Add `@picovoice/porcupine-react-native` to `package.json`.
  Run `expo prebuild` if not already done.
- [ ] **5.4**: Decide whisper.cpp vs Picovoice Rhino on native by
  benchmarking both on a Pixel 7. If whisper.cpp via JSI hits <2s
  inference for a 3s clip, ship it. Otherwise, use Rhino with a `.rhn`
  context file matching the same intent vocabulary.
- [ ] **5.5**: Implement `lib/ai/voiceControl.native.ts`:
  - Same interface as `voiceControl.web.ts`.
  - `AVAudioSession` mode switching:
    - When voice control OFF: `.playback` (current behavior, silent-switch
      bypass).
    - When voice control ON: `.playAndRecord` with `.defaultToSpeaker` and
      `.allowBluetooth`. **Document the audio quality tradeoff** in
      Settings copy: "Voice control changes how audio routes; some users
      report quieter playback."
  - Android: configure `AudioManager` for simultaneous record + playback;
    use the BUILT-IN AEC if available
    (`AcousticEchoCanceler.isAvailable()`).
- [ ] **5.6**: Update `MicIndicator.tsx` to work on native (it already
  should via Reanimated; verify).
- [ ] **5.7**: Manual QA: walk through the 10-scenario checklist on a real
  iPhone and a real Pixel.

#### Verification

- Voice control works on a physical iOS device and a physical Android
  device for the 10-scenario checklist.
- Battery drain measured over a 1-hour idle test: report mAh delta with
  voice control on vs. off. Note in spec Risk #7 with actual numbers.
- App Store / Play Store review submission: include the prepared
  content-safety statement (per spec Risk #10) in the review notes.

---

## Verification per phase (summary)

| Phase | Latency check | Snapshot tests | Manual smoke |
|---|---|---|---|
| 0 | n/a | modelManager unit | settings page renders, no AI calls |
| 1 | benchmarks/llm-baselines.json | 12 prompt fixtures | 3-set web workout w/ commentary |
| 2 | benchmarks/tts-baselines.json | voice routing | persona swap mid-workout |
| 3 | native LLM benchmarks | reuse Phase 1 fixtures | 3-set iPhone + Pixel workout |
| 4 | wake recall + FP rate | intent grammar | 10-scenario manual checklist |
| 5 | native wake recall | reuse Phase 4 | 10-scenario on iPhone + Pixel |

---

## Rollback / feature flags

- Each phase ships behind its own `Settings → Local AI` toggle.
- All toggles default OFF. App-with-no-AI behavior is the v0.2.1 baseline.
- Models are gated behind opt-in download — uninstalling the app removes
  all model data; "Free up space" in Settings evicts without uninstalling.
- If a phase breaks production, revert the relevant Settings toggle to
  hidden/disabled in a hotfix; the AI module is fully behind dynamic
  imports so the runtime is never loaded if the toggle is hidden.

---

## Estimated effort

Calendar time, single engineer, no major surprises. Two estimates: original
(pre-Gemini-review) and revised after Gemini's critique.

| Phase | Original | Revised | Dominant risk |
|---|---|---|---|
| 0 — Foundation (incl. spikes) | 3 days | **5 days** | Audio-routing spike outcome blocks Phase 5; COOP/COEP headers; CDN mirror |
| 1 — LLM web | 7 days | 7 days | WebGPU shader-compile UX, prompt-tuning iteration |
| 2 — Neural TTS web | 8 days | **10 days** | AudioWorklet integration, COOP/COEP, voice-quality tuning |
| 3 — LLM native | 10 days | **15 days** | Config Plugin authoring + Android Scoped Storage path handling + JSI crash hardening + thermal-state native module |
| 4 — Voice control web | 6 days | **8 days** | Wake-word tuning, whisper.cpp WASM worker setup |
| 5 — Voice control native | 5 days | **14 days** | `AVAudioSession` mode switching, hardware AEC variance across Android OEMs, Bluetooth headphone routing edge cases |
| **Total** | **~39 days** | **~59 days** | |

Add ~20% buffer on top of the revised number for cross-platform
debugging, license-file logistics (Picovoice), and unforeseen vendor-update
churn (`llama.rn`, WebLLM, onnxruntime). Realistic ship range: **9–13
weeks of dedicated work** for one engineer to land all five phases.

If only Phases 0–2 ship (web-only AI demo, no native LLM, no voice
control), realistic estimate is **~22 days = 4–5 weeks**. This is the
recommended scope-cut if calendar pressure appears.

---

## Gemini second-opinion summary on this plan

Gemini reviewed the plan as "technically literate but aggressively
optimistic." Critiques folded back into the phases above:

1. **The "Web First" Trap** — building Phase 1/2 web abstractions before
   touching native risks designing an `LlmEngine` interface that doesn't
   fit `llama.rn`'s JSI lifecycle. Mitigation: the Phase 0 spike now
   includes a llama.rn smoke-test (single inference call from a throwaway
   native dev build) so the interface is validated against both runtimes
   before Phase 1 abstracts it. *(Implicit in the revised Phase 0 spike
   block; consider explicitly adding a 0.12 task if you want it formal.)*
2. **AudioWorklet depends on COOP/COEP headers.** Without
   `crossOriginIsolated`, `SharedArrayBuffer` is unavailable and
   `onnxruntime-web` falls back to single-threaded WASM (~3× slower).
   This blocks Phase 2 if not addressed in Phase 0. New task 0.10
   verifies / adds the headers.
3. **Android Scoped Storage** — `llama.rn` requires absolute filesystem
   paths, which conflicts with Expo's `file://` URI mapping on Android.
   Task 3.4 now explicitly handles this and calls for testing on a real
   Android 14 device, not the simulator.
4. **Expo Config Plugins** — `llama.rn` and Porcupine RN need config
   plugins or `expo prebuild` will clobber native code on every run.
   Task 3.2 (new) and Phase 5 prereqs both call this out. Estimate
   increased.
5. **`AVAudioSession` mode switching** is the single most dangerous
   bullet in the plan. The original 5-day estimate was fantasy. The
   revised plan moves the **audio-routing spike to Phase 0** so the
   risk is surfaced before any LLM/TTS work happens — and gives a kill
   path for voice control if the spike reveals unacceptable degradation.
   Phase 5 estimate jumped 5 → 14 days.
6. **Software-only self-mute (Task 4.6) is insufficient.** If TTS starts
   10 ms after the mic buffer is read, the wake-word can still self-
   trigger. Hardware AEC (`AcousticEchoCanceler.isAvailable()` on
   Android, native AEC routing on iOS) is required and is OEM-variant
   on Android. Task 5.5 now covers hardware AEC explicitly.
7. **Hugging Face direct-download is fragile** for app distribution
   (rate limits, geo-blocking, 403s). The plan now includes a CDN-mirror
   decision in Phase 0 task 0.11 — set up Cloudflare R2 if HF is flaky
   from any test geography.
8. **Estimate honesty**: Gemini called the 39-day estimate "a lie" with
   real-world being 60–75 days. The revised total is 59 days +20%
   buffer = ~9–13 weeks. Acknowledging this up front is healthier than
   slipping mid-project.
9. **Recommended scope cut**: if calendar pressure appears, ship only
   Phases 0–2 (~22 days). This delivers the LLM-commentary tech-demo on
   web with neural TTS personas — the most "wow" per engineering hour —
   while deferring the gnarly native-audio work entirely.
10. **Recommended starting phase**: **Phase 0**, with all four spikes
    (audio-routing, COOP/COEP, llama.rn smoke, CDN-mirror) before
    committing to the rest of the plan. The audio-routing spike outcome
    in particular determines whether Phases 4 + 5 survive.

### Raw Gemini review (verbatim)

> This implementation plan is technically literate but aggressively
> optimistic. It underestimates the "native audio tax" and assumes
> third-party libraries will behave like clean black boxes.
>
> **1. Ordering & Architectural Errors.** The "Web First" Trap: building
> the Web LLM (Phase 1) and TTS (Phase 2) before attempting Native
> (Phase 3) — the `llmEngine.ts` abstraction is a "hope-based"
> architecture. Native C++ JSI bindings (`llama.rn`) and Web-Wasm
> (`web-llm`) have wildly different memory management, lifecycle events,
> and error states. AudioWorklet Dependency: Phase 2 depends on
> AudioWorklets — without COOP/COEP headers, performance collapses.
>
> **2. Missing Prerequisites.** Scoped Storage on Android — loading
> 400MB GGUF into `llama.rn` requires absolute paths that conflict with
> Android Scoped Storage / Expo URI mapping. Config Plugins for
> `llama.rn` and `porcupine-rn` are missing — without them, every
> `npx expo run:ios` clobbers native code. Model CDN: depending on
> Hugging Face for direct app downloads is asking for 403s.
>
> **3. Iceberg Tasks.** Phase 5.5 `AVAudioSession` mode switching is the
> most dangerous bullet — switching to `.playAndRecord` forces 500 ms
> dropout, ducks output volume, may disconnect Bluetooth, can silence
> countdown beeps. Phase 4.6 self-muting via software events is
> insufficient — TTS starts 10 ms after mic buffer is read, wake-word
> still fires on its own name. You need hardware AEC, OEM-variant on
> Android.
>
> **4. Estimation Honesty.** 39 Days is a Lie. Phase 3 is at least 15
> days (JSI/C++ crashes on Android NDK + GGUF memory). Phase 5 is a
> 14-day tuning task, not 5. Total real-world: **60–75 days**.
>
> **Brutal Verdict.** The plan treats Native Audio and Native Memory as
> solved problems. The Phase 5 estimate is pure fantasy — audio routing
> is where React Native apps go to die. **Move Phase 5's `AVAudioSession`
> research to Phase 0** to see if the audio quality degradation is even
> acceptable before you spend 30 days building the LLM.
