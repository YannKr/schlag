# On-Device Intelligence — Spec

**Status**: Drafted, not yet implemented
**Date**: 2026-05-07
**Author**: spec written by Claude Opus 4.7, second opinion by Gemini

---

## Summary

Schlag is, today, a clean interval timer with a drift-free engine, MediaPipe rep
tracking on web, and system TTS countdowns. This spec adds a tech-demo bundle of
**three on-device-AI features** that all run inference locally — no API calls,
no cloud, no telemetry leaving the device:

1. **LLM color commentary** — a 0.5B–1B parameter language model riffs on each
   set during the following rest period ("Eight clean reps, bar speed dropped
   12% on the last two — take an extra 30 seconds").
2. **Coach-persona neural TTS** — replace robotic system voices with neural
   voices (Drill Sergeant, Calm Yogi, German Schlag-meister, Plain Coach).
3. **Offline wake-word + voice control** — say "Schlag, skip rest" / "pause" /
   "how am I doing" without touching the screen.

The bundle is opt-in, gated behind one-time model downloads (~600 MB–1.5 GB
total depending on platform). All three features share a common Settings →
Experimental → Local AI page and a single privacy framing: nothing leaves the
device, full stop.

This is a tech demo, not a productized AI coach. The goal is to show that a
fitness app can do meaningful intelligence without an OpenAI bill, not to ship
a defensible AI moat.

---

## Goals / Non-goals

### Goals

- Prove on-device LLM inference is good enough for between-set commentary in
  the 60s rest budget on mid-tier hardware (M1, Pixel 7, 2022 Windows laptops).
- Ship neural TTS personas that sound *meaningfully* better than `expo-speech`
  on at least one platform (web, via Piper).
- Ship a hands-free voice-control loop that works in a noisy gym (music
  playing, other lifters talking) reliably enough to be useful, not a party
  trick.
- Single Settings surface that makes all three features discoverable, opt-in,
  and trivially disable-able with no model garbage left behind.
- Zero degradation to existing audio/timer experience when AI features are off.

### Non-goals

- LLM coaching beyond between-set commentary (no plan generation, no form
  feedback narration during reps, no chat).
- Multi-language. English-only mirrors v1 PRD.
- Voice cloning / user-recorded coach voice.
- On-device fine-tuning or RLHF.
- Paid API fallback. If on-device fails, the feature degrades gracefully to
  silence — never to a cloud call.
- Native parity with web on day one. Web ships first; native follows model by
  model.

---

## Architecture overview

```
                 ┌────────────────────────┐
                 │  Settings store (MMKV) │
                 │  • llmEnabled          │
                 │  • llmPersonaId        │
                 │  • neuralVoiceId       │
                 │  • voiceControlEnabled │
                 └──────────┬─────────────┘
                            │
   ┌────────────────────────┼─────────────────────────┐
   │                        │                         │
   ▼                        ▼                         ▼
┌──────────────┐    ┌─────────────────┐      ┌────────────────────┐
│ TimerEngine  │    │ RepCounter      │      │ Mic stream         │
│ • interval   │    │ • repCount      │      │ (getUserMedia /    │
│   transitions│    │ • avg cadence   │      │  expo-av Recording)│
│ • state      │    │ • velocity drop │      │                    │
└──────┬───────┘    └─────────┬───────┘      └─────────┬──────────┘
       │                      │                        │
       │  end-of-work-interval event                   │
       │  + set summary                                ▼
       └──────────┬───────────┘             ┌──────────────────────┐
                  │                         │ Wake-word detector   │
                  ▼                         │ (Porcupine)          │
       ┌────────────────────┐               └─────────┬────────────┘
       │ lib/ai/llmEngine   │                         │ wake fired
       │ • prompt builder   │                         ▼
       │ • inference (web   │               ┌──────────────────────┐
       │   = WebLLM, native │               │ ASR (whisper.cpp     │
       │   = llama.rn)      │               │ tiny-en) OR Rhino    │
       │ • token streaming  │               └─────────┬────────────┘
       └─────────┬──────────┘                         │ "skip rest"
                 │ commentary text                    ▼
                 ▼                         ┌──────────────────────┐
       ┌────────────────────┐              │ lib/ai/intentRouter  │
       │ lib/ai/ttsPersona  │              │ • regex grammar      │
       │ • Piper / Kokoro / │              │ • timer commands     │
       │   system fallback  │              └─────────┬────────────┘
       │ • Web Audio output │                        │ TimerEngine.skip()
       └─────────┬──────────┘                        │ TimerEngine.pause()
                 │ PCM stream                        │ etc.
                 ▼                                   │
       ┌────────────────────┐                        │
       │ AudioEngine        │◀───────────────────────┘
       │ (existing)         │
       └────────────────────┘
```

### Code layout

```
lib/
  ai/
    llmEngine.ts            # platform-agnostic interface
    llmEngine.web.ts        # WebLLM (@mlc-ai/web-llm)
    llmEngine.native.ts     # llama.rn or executorch
    promptBuilder.ts        # builds prompts from set context
    setContextBuilder.ts    # consumes RepCounter + TimerEngine state
    ttsPersona.ts           # interface
    ttsPersona.web.ts       # Piper via onnxruntime-web
    ttsPersona.native.ts    # Kokoro via onnxruntime-react-native or fallback
    voiceControl.ts         # wake-word + ASR + intent dispatch
    voiceControl.web.ts     # Porcupine-web + whisper.cpp WASM
    voiceControl.native.ts  # Porcupine RN + whisper.cpp via JSI
    modelManager.ts         # downloads, integrity checks, eviction
    intentGrammar.ts        # regex/keyword intent vocabulary
hooks/
  useLlmCommentary.ts       # fires on interval end → narrates during rest
  useNeuralTts.ts           # wraps ttsPersona for components
  useVoiceControl.ts        # mic permission, wake state, mute toggle
components/
  ai/
    LocalAiSettings.tsx     # the one Settings page
    ModelDownloadCard.tsx   # progress UI per model
    NeuralVoicePicker.tsx   # extends VoicePicker
    MicIndicator.tsx        # waveform ring for wake state
stores/
  aiStore.ts                # download state, runtime state per feature
```

---

## Feature 1 — LLM commentary

### Model selection (per platform)

| Platform | Runtime | Model | Quant | Disk | RAM at runtime |
|---|---|---|---|---|---|
| Web | WebLLM (`@mlc-ai/web-llm`) | Llama-3.2-1B-Instruct | q4f16_1 | ~600 MB | ~1.4 GB GPU |
| Web (low-end fallback) | WebLLM | Qwen2.5-0.5B-Instruct | q4f16_1 | ~360 MB | ~800 MB GPU |
| iOS | llama.rn | Qwen2.5-0.5B-Instruct | Q4_K_M | ~400 MB | ~700 MB |
| Android | llama.rn | SmolLM2-360M-Instruct | Q4_K_M | ~250 MB | ~500 MB |

Reasoning:
- Llama-3.2-1B-Instruct has the best instruction-following at this size and is
  Meta-licensed (commercial OK for non-Meta-competitors). On WebGPU
  (M1/M2/M3, RTX 3050+, Apple A15+) it generates ~25–40 tok/s, comfortable for
  a 60-token reply in <3s. Below that hardware tier we auto-downgrade.
- Qwen2.5-0.5B-Instruct (Apache 2.0) is the modern default for "tiny model
  that follows JSON instructions." Decode speed on a 2022 phone: ~15–25 tok/s.
- SmolLM2-360M (Apache 2.0) is Hugging Face's distillation effort — sized for
  Android low-end. Quality drops noticeably; we accept that on Android and
  treat the LLM feature as opt-in-with-warning there.
- We do NOT ship Llama on Android in v1: license complexity + size budget
  pressure on devices with 4GB RAM.

### Runtime selection — `llama.rn` vs `react-native-executorch`

As of mid-2026 we're betting on **`llama.rn`** (`mybigday/llama.rn`):

- Active maintenance through Q1 2026, broad GGUF support, JSI-backed.
- Executorch (Meta) is more architecturally aspirational but its model zoo
  is narrower and the Expo prebuild story is rougher — works but fights you.
- The action item before Phase 3 is to re-check this. If executorch's RN
  wrapper has stabilized and shipped Qwen support by then, swap.

(See Gemini section — this is the most fragile bet in the spec.)

### Download / first-run UX

1. User toggles "Local AI commentary" in Settings → Experimental → Local AI.
2. Confirmation modal: "This will download ~600 MB of model files. Once
   downloaded, all AI runs on your device — nothing leaves it."
3. Progress card with cancel button. Resume on resumed network.
4. On web: cached in IndexedDB via WebLLM's built-in caching layer.
   On native: downloaded to `FileSystem.documentDirectory/ai-models/` with
   SHA-256 integrity check against a manifest shipped in the app bundle.
5. After download, run a 2-second self-test: prompt `"Say hi in 3 words."`,
   assert non-empty response, log latency. If self-test fails, mark feature
   unavailable with a "diagnostics" link.
6. Settings exposes "Free up space — remove model" which deletes the cache.

### Prompt design

System prompt (frozen, snapshot-tested):

```
You are a fitness coach giving a one-line comment between sets.
Style: punchy, direct, no fluff, no emoji.
Length: ONE sentence under 20 words.
Tone: encouraging when reps held form, blunt when they didn't.
Do not invent metrics that aren't in the data.
Output exactly: {"line": "<your sentence>"}
```

User prompt template:

```
Just finished:
- Exercise: {{exercise_type}}
- Reps planned: {{planned_reps}} | Reps counted: {{actual_reps}}
- Avg concentric duration: {{avg_concentric_sec}}s
- Velocity drop on last 2 reps: {{velocity_drop_pct}}%
- Form flags: {{fault_flags or "none"}}
- Rest coming up: {{rest_seconds}}s
- This is set {{set_index}} of {{total_sets}} for this exercise

Reply with the JSON object only.
```

Inference parameters:
- `temperature: 0.6`, `top_p: 0.9`, `max_tokens: 60`
- Stop tokens: `}`, `\n\n`
- JSON-mode where supported; otherwise post-parse with a strict regex
- Banned-token list (computed once at init): tokens for `as a`, `As an`,
  `language model`, `cannot`, `apologize`, `I'm sorry` to suppress assistant
  refusal patterns common in small instruct models

### Inference invocation

Trigger: `TimerEngine` emits `intervalEnd` for a work interval.

```ts
// useLlmCommentary.ts
useEffect(() => {
  const offEnd = timer.on('intervalEnd', async (event) => {
    if (!event.wasWorkInterval) return;
    if (!settings.llmEnabled) return;

    const ctx = buildSetContext(event, repCounter, sequence, history);
    const restMs = event.upcomingRestMs;

    // Race: inference vs. rest-3s. Whichever finishes first wins.
    const line = await Promise.race([
      llm.generate(buildPrompt(ctx)),
      delay(restMs - 3000).then(() => null),
    ]);

    if (line) ttsPersona.speak(line);
  });
  return offEnd;
}, [...]);
```

Key points:
- Inference starts the moment the interval ends (rest is starting).
- We give up at `restMs - 3000ms` so the LLM doesn't talk over the next
  countdown. If the model is too slow, no commentary that round — silently.
- We DO NOT block the rest timer or any UI. Inference runs alongside.
- One generation in flight at a time. If user skips rest, we cancel.

### Latency budget + fallbacks

| Tier | Hardware | Target p50 (warm) | p99 budget | First-ever (cold) |
|---|---|---|---|---|
| Web high | M1 / RTX 3060+ / WebGPU | <2s | <5s | up to 15s (shader compile) |
| Web mid | Pixel 8 Chrome / M-series iPad | <4s | <8s | up to 20s (shader compile) |
| Web mid-laptop | 2020+ i5 + Iris Xe | <6s | <12s | up to 30s |
| Web low | Android budget Chrome / 8GB Win + iGPU | n/a — Qwen-0.5B only or off | n/a | n/a |
| Native iOS | A15+ | <3s | <7s | up to 8s |
| Native Android | Snapdragon 8 Gen 1+ | <5s | <10s | up to 12s |

**Cold-start TTFT is not the same as warm latency.** First-run shader
compilation in WebLLM is a 5–15s hang on consumer hardware. We pre-warm:
fire one zero-prompt generation when Settings → Local AI commentary is first
enabled, so the user's first real workout is hot. Display "Warming up the
commentator…" while it runs.

**KV cache eviction**: between sets the model can be paged out of VRAM if
other processes (MediaPipe rep tracking, browser, OS) demand memory. We pin
the model in memory during a workout by holding a reference to the WebLLM
engine and avoid `engine.unload()` until workout ends.

**GPU memory contention**: rep tracking via MediaPipe Pose uses ~500 MB of
VRAM. Plus Llama-1B at ~1.4 GB. Plus the browser/OS. On 8 GB laptops, this
is OOM territory. Mitigation: when MediaPipe is active in the same workout,
auto-downshift to Qwen-0.5B (~800 MB GPU) regardless of hardware tier. This
is a hard rule, not a benchmark check.

If p50 exceeds budget on a given device class for 5 consecutive runs, we
auto-downshift: Llama-3.2-1B → Qwen-0.5B → off (with toast: "Local AI
commentary disabled — your device is too slow to keep up between sets").

**Default ships the 0.5B model.** Llama-3.2-1B is opt-in via a "Higher quality
(slower)" toggle in the LLM settings section. This dodges the worst of the
cold-start, OOM, and thermal-throttling failure modes for most users.

Fallback if inference fails or returns empty: silent. Existing TTS continues
to announce "Next: <interval>" as it does today.

### Output safety guardrails

Small instruct models hallucinate weirdly. A 1B model under high temperature
can produce outright dangerous outputs — Gemini's example of "drop the bar
on your neck" is a real failure mode for quantized small models when the
prompt is unusual. Guardrails:

- **Regex output filter** (post-generation, before TTS): block sentences
  containing tokens for `drop`, `neck`, `injure`, `hurt`, `pain` (unless
  paired with `no` / `without`), or any imperative against `bar`, `weight`,
  `barbell` in a destructive context. Pattern list in `lib/ai/outputSafety.ts`,
  unit-tested.
- **Length filter**: outputs > 30 words are silently dropped (small models
  sometimes ignore the system-prompt length cap).
- **Self-confidence drop**: if logprobs of the generated tokens average
  below a threshold (where supported), drop the output. Indicates the model
  is rambling.
- **Fallback on filter trip**: silent — same as inference timeout.

The filter list is appended to, not replaced, by the banned-token list at
inference time. Both layers exist.

### Privacy & on-device claim verification

- Network monitoring in dev: a Jest test that boots the LLM, runs a generation,
  and asserts `fetch` and `XMLHttpRequest` are never called against any host
  other than the model CDN (and only during initial download). Use a network
  spy.
- The Settings copy says: "All AI runs on your device. No internet connection
  is used during workouts." This is testable, not aspirational.
- Manifest of every URL the AI subsystem may contact: model CDN host(s) for
  initial download only. Document this in `docs/privacy-network-manifest.md`.

### Testing strategy

- **Frozen-prompt snapshot tests**: a fixture set of 12 hand-crafted set
  contexts (good set, missed reps, last set, first set of session, big
  velocity drop, etc.). Run them through `promptBuilder` and snapshot. The
  prompt builder is pure — these are unit tests.
- **Output-shape integration tests** (web, opt-in): boot WebLLM in headless
  Chromium, run the 12 fixtures, assert each output is JSON, contains a
  `line` of 5–25 words, no banned phrases. Tolerant to model non-determinism.
- **Latency benchmark**: a Playwright test on `localhost:8081` that runs the
  12 fixtures and prints p50/p99. Run on CI daily, fail if regression >50%.
- **Cancellation test**: trigger generation, then immediately fire `skip`,
  assert no `ttsPersona.speak` is called.

---

## Feature 2 — Neural TTS personas

### Persona catalogue

| Persona | Voice asset | Style notes | Where it shines |
|---|---|---|---|
| Plain Coach | Piper `en_US-libritts-high` (or Kokoro `af_heart`) | Neutral, clear, slight warmth | Default. Anyone. |
| Drill Sergeant | Piper `en_US-ryan-high` + pitch -2 + rate 1.15 | Clipped, urgent | HIIT, conditioning |
| Calm Yogi | Kokoro `af_bella` + rate 0.85 + pitch -1 | Slow, breathy | Mobility, warmup |
| German Schlag-meister | Piper `de_DE-thorsten-high` speaking English | Playful homage to "Schlag" | Easter egg |

Voice selection in the Voice Picker shows a "Neural" group above system
voices. Each row has a play-preview button.

### Voice asset management (download, cache, swap)

- One voice = one ONNX model + a config JSON. Average 25–60 MB per voice.
- Voices download lazily — only when the user picks one. We don't preload all
  four (saves ~150 MB).
- Cache:
  - Web: IndexedDB via the same `modelManager.ts` that handles LLM.
  - Native: `FileSystem.documentDirectory/ai-models/tts/<voice-id>/`.
- Manifest with SHA-256 per file. App ships with the manifest, fetches files.
- "Free up space" in Settings shows per-voice size and lets the user evict.

### Web vs native split

**Web (Phase 2): Piper via `onnxruntime-web`**

- Piper is C++ but exports to ONNX cleanly. There are reference web
  implementations using `onnxruntime-web` running on WASM SIMD or WebGPU.
- Streaming: Piper's architecture is *frame-by-frame autoregressive* in
  practice, but the practical web ports generate the **full utterance** then
  decode to PCM — so we should NOT promise streaming on web v1. We promise
  *fast time-to-first-audio* (target <500ms for a 10-word sentence).
- Output: PCM Float32 → existing AudioContext (we already have one) →
  destination. Reuses unlock flow.

**Native (Phase 3, optional): Kokoro via `onnxruntime-react-native`**

- Kokoro (`hexgrad/kokoro`) is small (~80 MB), Apache 2.0, multi-voice from a
  single checkpoint. This is the right neural-TTS bet on native if we ship
  one.
- Realistic v1 fallback: **on native, only Plain Coach is neural; the other
  three personas use system TTS with prosody hints (rate/pitch tuning) until
  someone wires Kokoro up.** This is honest about effort — neural TTS on RN
  is a nontrivial integration and we shouldn't pretend it's a Phase 2 follow-on.

### Integration with existing VoicePicker

Currently `VoicePicker.tsx` lists `expo-speech` voices, sorted Enhanced-first.
The neural personas appear as a grouped section above:

```
Neural voices  (downloaded on first selection)
  ✓ Plain Coach          25 MB · Neural
    Drill Sergeant       30 MB · Neural · download
    Calm Yogi            28 MB · Neural · download
    German Schlag-meister 35 MB · Neural · download
─────────────────────────
System voices
  Samantha                en-US · Enhanced
  Daniel                  en-GB · Enhanced
  ...
```

`selectedVoiceId` becomes a tagged union: `system:<id>` | `neural:<persona>`.
The `getActiveVoice()` resolver in `AudioEngine` checks the prefix and routes
to either `SpeechEngine` (existing) or `ttsPersona` (new).

### Latency

- Cold start (first speak): up to 2s on web (model load + first tensor
  inference). We keep using existing `SpeechEngine.prewarm` pattern: fire a
  silent-zero-volume utterance through the neural path on user gesture
  (button press at start of workout) so the first real cue is hot.
- Warm: target <500ms time-to-first-audio for 10–15 word sentences, comfortable
  on M1 WebGPU. Document a measured number after Phase 2.

### Edge cases

- Voice download fails: fall back to Plain Coach if it's already downloaded,
  else to system default.
- Two cues fire back-to-back (interval-end + countdown-3): the new cue
  preempts the old one. Match existing `stopAndSpeak` pattern.
- User changes voice mid-workout: new voice takes effect on next utterance,
  same as today.
- WebGPU not available: fall back to WASM execution provider (slower,
  noticeably for first sentence). If WASM also fails, fall back to system TTS.

### Testing strategy

- **Snapshot-by-ear**: a Playwright test that records 5 reference utterances
  per voice to WAV, computes a perceptual hash (chromaprint or simpler MFCC
  fingerprint), and snapshots. Catches regressions where a model update
  changes voice character.
- **Voice swap unit test**: the `getActiveVoice()` router resolves
  `neural:plain-coach` → ttsPersona, `system:com.apple.voice.foo` →
  SpeechEngine. Pure unit test.
- **Manual QA matrix**: each persona × each cue type (interval start, T-3
  countdown, "Next: Squat", workout complete) — listen and rate
  intelligibility. Document in a spreadsheet.

---

## Feature 3 — Voice control

### Wake-word setup

- **Vendor**: Picovoice Porcupine. Free for non-commercial; this app is
  free/open-source so we qualify with attribution and an access key.
- **Custom keyword**: "Schlag" (pronounced /ʃlaːk/). Train via Picovoice
  console (≈3 min), download the `.ppn` keyword file per platform.
  - `schlag_wasm.ppn` (web)
  - `schlag_ios.ppn`
  - `schlag_android.ppn`
- **Access key**: stored as build-time env var `PORCUPINE_ACCESS_KEY`,
  injected via `app.config.ts`. NOT committed.
- **License files**: bundled per platform. Picovoice's license file is
  per-platform-per-app-id; we generate three.

Expo Go is out. Voice control requires a dev build (`expo prebuild`) on
native because Porcupine ships a native module. We document this.

### Intent grammar

Two-stage approach:

**Stage 1: Porcupine fires** → start a 3-second recording window.

**Stage 2A — `whisper.cpp` tiny-en (preferred)**:
- Bundle whisper-tiny-en (74 MB, English only) as an asset (web) or download
  on first use (native).
- WASM build runs at ~3× realtime on M1; expect ~1s latency for a 3s clip.
- Output: free-form text, run through `intentGrammar.ts`:

```ts
// intentGrammar.ts
export const INTENT_PATTERNS: Array<[RegExp, IntentName]> = [
  [/\b(skip|next)\b.*\b(rest|set|interval)?/i, 'skip'],
  [/\b(pause|stop|hold)\b/i, 'pause'],
  [/\b(resume|continue|go|start)\b/i, 'resume'],
  [/\b(start|begin)\b.*\bworkout/i, 'startWorkout'],
  [/\b(end|finish|stop)\b.*\bworkout/i, 'endWorkout'],
  [/\bhow.*(am|i.m|i)\s*(doing|going)/i, 'status'],
  [/\b(repeat|again|say.*again)/i, 'repeatLast'],
];
```

If no pattern matches: short error chime, no action. We do NOT silently
guess — bad voice recognition that triggers wrong commands is worse than no
voice control.

**Stage 2B — Picovoice Rhino (fallback if whisper.cpp is too slow on Android)**:
- Same vendor as Porcupine, fully offline, intent grammar defined declaratively
  (`.rhn` context file).
- Smaller (~3 MB) and faster than whisper.cpp.
- Less flexible — can't handle "uhh, I think, skip rest" type inputs.

Decide between A and B during Phase 4 benchmarking. Default plan: ship A on
web, evaluate B for native.

### Mic UX

- Mic permission prompt is the first time the user toggles voice control.
  Settings copy: "Voice control listens only for the wake word 'Schlag'.
  Audio never leaves your device. The mic indicator pulses when listening."
- A small ring icon in the workout screen header pulses red when actively
  listening (post-wake), gray when idle.
- "Mute mic" button in workout HUD — temporarily suspends Porcupine without
  changing settings.
- Haptic confirmation on every executed command (`expo-haptics`
  `ImpactFeedbackStyle.Medium`) so the user knows it worked even if music is
  loud.
- Voice acknowledgement is OPTIONAL ("Skip rest." → "Skipping."). Off by
  default — too chatty for a workout.

### Edge cases

- **Music playing**: Porcupine handles background noise reasonably (~10 dB
  SNR at gym levels). False activation rate target: <1 per 30 minutes.
  Verified by a 30-minute test playing typical gym playlists at 70 dB SPL
  through laptop speakers while running the wake-word detector.
- **Other people talking**: "Schlag" is rare enough in English that
  collision is low. Custom keywords have higher false-rejection though
  (~5–10%) than off-the-shelf ones — accept this tradeoff.
- **Active TTS**: when our own TTS is speaking, we duck the mic input or
  pause Porcupine to avoid self-trigger. Resume after `Speech.stop()` settles
  (200ms grace).
- **iOS background audio**: `AVAudioSession` category `.playAndRecord` is
  needed to listen while playing tones. This conflicts with the current
  `.playback` config (silent-switch bypass). We will need to switch
  categories dynamically: `.playback` when voice control is OFF (preserves
  silent-switch behavior), `.playAndRecord` when ON (unavoidable tradeoff).
- **Web tab backgrounded**: `getUserMedia` keeps running but `requestAnimationFrame`
  pauses. Wake-word continues; the timer falls behind. This is a separate
  pre-existing problem.
- **Permission denied**: feature toggles itself off, shows a "open Settings"
  link.

### Testing strategy

- **Wake-word false-positive rate**: 30-min ambient gym audio test, count
  triggers. Target <2.
- **Wake-word recall**: a recorded set of 50 utterances of "Schlag, skip
  rest" by 3 voices, count detections. Target >85%.
- **Intent regex unit tests**: 30 hand-crafted ASR-style inputs ("skip rest
  please", "uhhh skip", "schlag pause it") — assert correct intent or
  unmatched.
- **End-to-end manual checklist** in `docs/testing/voice-control-manual.md`:
  10 scenarios from the lifter's chair (start workout, pause mid-rep, resume,
  skip rest, end workout). Run before every release.

---

## Cross-cutting concerns

### Bundle size

| Component | Web | iOS | Android |
|---|---|---|---|
| App JS bundle delta (new code) | +400 KB | n/a | n/a |
| **WASM runtimes** (onnxruntime-web SIMD+threads, web-llm core) | **+18 MB** initial JS load | n/a | n/a |
| Native deps (Porcupine, llama.rn, onnxruntime) | n/a | +12 MB | +14 MB |
| LLM model (lazy, 0.5B default) | 360 MB | 400 MB | 250 MB |
| LLM model (1B, opt-in higher quality) | +600 MB | n/a | n/a |
| Neural TTS voices (lazy, per voice) | 25–60 MB ea | 25–60 MB ea | 25–60 MB ea |
| Whisper-tiny (lazy) | 74 MB | 74 MB | (skip — use Rhino, 3 MB) |
| Wake-word `.ppn` | <100 KB | <100 KB | <100 KB |
| **Worst-case total opt-in download (web, defaults)** | **~600 MB** | | |
| **Worst-case total opt-in download (web, all features + 1B + 4 voices)** | **~1.4 GB** | | |
| **Worst-case total opt-in download (iOS, all features)** | | **~750 MB** | |

**WASM bloat is shipped with the app, not lazy** — `onnxruntime-web` with
SIMD and multi-thread support adds ~15 MB before any model download. We
treat this as "AI features cost ~18 MB even with no models cached" and make
sure the WASM is only fetched when user opts into any AI feature for the
first time (dynamic `import()` of the AI bundle chunk).

**iOS Safari IndexedDB eviction**: iOS aggressively evicts IndexedDB under
storage pressure. Cached LLM models can disappear between sessions on tight
devices. Mitigation: detect missing model on workout start and prompt to
re-download (don't silently fail mid-rest); request "persistent storage"
permission via `navigator.storage.persist()` on first opt-in (ignored on
iOS, honored on Chrome).

We set a 1 GB ceiling per platform for opt-in downloads. The `modelManager`
warns if total cached AI assets exceed 80% of that.

App-bundle-only delta (without optional models) must stay under 20 MB so the
default install doesn't bloat. Native dependencies are the risk; benchmark
each integration before committing.

### Opt-in flow

Each feature has its own toggle under Settings → Experimental → Local AI:

1. Toggle is OFF by default.
2. Toggling ON triggers a confirmation modal explaining the download size.
3. Download progress shows in the toggle row. Cancel allowed.
4. After completion, the toggle is ON and the feature is live.
5. Toggling OFF leaves the model cached (next ON is instant). A separate
   "Free up space" action evicts.

### Settings UX

One page, three sections (LLM Commentary / Neural Voices / Voice Control).
Each section has:
- Description (1 sentence)
- Privacy note ("Runs on your device. No internet during workouts.")
- Toggle
- Conditional config (persona picker, voice control mute hotkey, etc.)
- "Diagnostics" link → shows runtime status, last latency, download path

### Privacy framing

Single sentence at the top of the Local AI page: "All three features run AI
models entirely on your device. No audio, video, or workout data is ever
sent over the internet. Models are downloaded once."

Backed by the network-manifest test. Avoid the word "private" without that
test passing.

### Accessibility

- Voice control commands are duplicated by existing on-screen buttons.
- Haptic confirmation on every voice-triggered action (mandatory, not
  optional).
- Mic indicator has an `accessibilityLabel` that announces state changes
  ("Listening for wake word", "Heard wake word, listening for command").
- TTS persona swaps don't change semantic announcements — only the voice.

---

## Risks & open questions

1. **WebLLM Llama-3.2-1B latency on a mid-tier laptop is unverified.** The
   <8s budget could be optimistic on a ~2020 i5 with integrated graphics in
   WebGPU. Mitigation: run Phase 1 benchmark on a known-mid-tier device
   first; if it busts, ship Qwen-0.5B as the web default.

2. **`llama.rn` vs `executorch`** — re-evaluate at Phase 3 start. Wrong bet
   here costs a week of integration work.

3. **Piper streaming claim is suspect.** The reference web ports we know of
   are utterance-level, not frame-streaming. Spec says we promise
   time-to-first-audio, not streaming. Don't oversell.

4. **iOS `AVAudioSession` `.playAndRecord` mode quietly degrades audio
   quality** (lower bitrate, different routing, ringer-switch behavior
   may change). Test before claiming voice control + silent-switch-bypass
   coexist.

5. **Picovoice free-tier monthly active user cap** — verify current limits
   (was 100 MAU when last checked; for a tech demo this is fine; growth
   would need a paid tier).

6. **Custom "Schlag" keyword false-rejection** could be high enough that
   users feel the feature is broken. Have an off-the-shelf fallback keyword
   ("Hey assistant", which Porcupine ships free) for users who can't get
   "Schlag" to fire reliably.

7. **Battery drain.** Continuous mic + wake-word detection is ~3% per hour
   on a Pixel 8. LLM inference between sets is bursty and shouldn't dominate.
   Add a battery-impact note in Settings.

8. **Model CDN reliability** — if Hugging Face / MLC's CDN is slow or
   geo-restricted, first-run UX suffers. Consider mirroring on Cloudflare R2
   with the existing deploy pipeline. Out of scope for v1.

9. **Web Audio output of streaming PCM has known glitching** when nodes are
   created and destroyed at rates >50/s. Use `AudioWorklet` for neural TTS
   playback instead of node-per-utterance. This is non-trivial; budget time.

10. **Apple App Store review** for an LLM-running app may flag content-safety
    concerns even though the model is tiny and prompt-locked. Have a written
    response prepared: "outputs are constrained to one sentence, banned-token
    list prevents off-topic responses, system prompt is frozen and reviewable
    in source, and a regex output safety filter (lib/ai/outputSafety.ts) blocks
    any sentence containing destructive imperatives toward weights/equipment
    before it reaches TTS."

11. **Thermal throttling** on Android phones running LLM + camera + Skia
    rendering. After ~10 minutes, OS downclocks the GPU and inference speed
    can collapse 10×. Mitigation: bias defaults toward 0.5B/0.36B native, log
    thermal-state hints (`UIDevice.thermalState` on iOS, `PowerManager
    .getCurrentThermalStatus()` on Android via small native shim), and
    auto-disable LLM commentary when `THERMAL_STATUS_SEVERE` or higher.

12. **Acoustic echo cancellation** when our own TTS speaks while the mic is
    open. The mic will hear "Next set: Squats" and try to wake-word-match it.
    On native, the platforms apply AEC if `AVAudioSession` /
    `AudioRecord` are configured for VOIP-style routing — but VOIP routing
    drops audio quality and changes ringer behavior. Compromise: pause
    Porcupine for the duration of any TTS utterance + 200ms grace, accept
    that wake words spoken during the coach's own announcement are missed.

---

## Gemini second-opinion summary

Gemini reviewed the spec as "a senior ML engineer who has actually deployed
these stacks." Verdict, paraphrased: *"Solid Phase 1 roadmap, but ship the
0.5B models by default, don't promise streaming TTS — promise 'Instant
Voice', and budget for thermal throttling."*

Critiques folded back into the spec:

1. **Cold-start TTFT is not warm latency.** First-run shader compilation in
   WebGPU is a 5–15s hang independent of model size. The latency table was
   split into "warm" and "first-ever (cold)" columns and a pre-warm step at
   feature opt-in was added.
2. **GPU memory contention with MediaPipe rep tracking** — Llama-1B (1.4 GB
   VRAM) + MediaPipe (~500 MB) + browser overhead = OOM on 8 GB laptops.
   New hard rule: when MediaPipe rep tracking is enabled, force-downshift to
   Qwen-0.5B. Default LLM ships as 0.5B; 1B is opt-in "higher quality".
3. **`llama.rn` is correct in mid-2026.** Executorch is still
   research-first, custom kernels per architecture. Stay on `llama.rn` —
   re-check at Phase 3 in case Apple-silicon-specific gains have shifted
   the picture.
4. **Piper-via-onnxruntime-web is NOT streaming.** VITS architecture needs
   the full text sequence for phoneme alignment. The spec now promises
   *time-to-first-audio* (~400 ms for 20 words) instead of "streaming."
   AudioWorklet caveat added to Risks.
5. **Bundle-size discipline missed WASM bloat** (~18 MB initial JS for
   onnxruntime-web with SIMD/threads + web-llm core). Table updated.
6. **iOS Safari IndexedDB evicts model caches** under storage pressure.
   Mitigation: `navigator.storage.persist()` on opt-in, graceful re-download
   prompt at workout start if cache missing.
7. **Output safety guardrail is mandatory, not optional.** Small quantized
   models can produce dangerous outputs ("drop the bar on your neck" was
   Gemini's example). New section "Output safety guardrails" defines the
   regex filter, length cap, and silent-drop fallback. Risk #10 (App Store
   review) updated to cite this filter.
8. **Thermal throttling on Android** running LLM + camera + Skia for 10+
   minutes drops GPU clocks 10×. Risk #11 added with thermal-state-hint
   monitoring and auto-disable on `THERMAL_STATUS_SEVERE`.
9. **Acoustic echo cancellation** when TTS speaks while mic is open. AEC via
   VOIP routing degrades audio quality and changes ringer behavior. We pause
   Porcupine for the duration of every TTS utterance + 200ms grace as the
   pragmatic compromise. Risk #12 added.

Raw Gemini output preserved at end of document for traceability.

---

## Related specs

- **Sensor Fusion** (`2026-05-07-sensor-fusion-spec.md`) — supplies HR + VBT signals that would meaningfully enrich the LLM's `setContextBuilder` (HR-zone, mean concentric velocity, fatigue trend). Combination spec deferred to `FOLLOWUPS.md`.
- **CV Deeper Dive** (`2026-05-07-cv-deeper-dive-spec.md`) — fault flags + tempo + velocity-decay are the natural narrative inputs for between-set commentary. The spec already references `fault_flags` in the prompt template; CV is where those flags originate.
- **Multiplayer P2P** (`2026-05-07-multiplayer-p2p-spec.md`) — both gate behind `Settings → Experimental`; unified Experimental hub is a cross-cutting follow-up.

## Out of scope (deferred)

- **LLM coaching beyond between-set commentary** — no intra-set narration,
  no plan generation, no chat.
- **Multi-language** — English only. The whole intent grammar, prompts, and
  TTS assets assume English.
- **Voice cloning** — user-recorded "my own voice as coach."
- **On-device fine-tuning** — even LoRA is out of scope.
- **AI-driven sequence generation** ("design me a 30-min push workout") — a
  v3 feature, not this bundle.
- **Cloud fallback** — explicitly forbidden. The whole point is on-device.
- **Form-feedback narration** ("your knees are caving") — would need
  per-rep landmark scoring + LLM in a hot loop, which busts the latency
  budget. Deferred indefinitely.
- **Rhino on web** — Picovoice Rhino is supported on web but we're picking
  one ASR per platform; whisper.cpp wins on web for flexibility.

---

## Appendix: Raw Gemini review

> I've deployed local LLMs and neural TTS on mobile/web for three years.
> This spec is a solid "Phase 1" roadmap, but as someone who has lived
> through the "WebGPU memory leak" and "Android thermal throttle" wars,
> here is the brutal reality check.
>
> **1. Latency: The "Cold Start" Problem.** Inference-wise: yes, Llama-3.2-1B
> on WebGPU does 30+ t/s on M1, 8–12 t/s on a 2022 Windows laptop with Iris
> Xe. The bite is TTFT and VRAM allocation: WebLLM compiles shaders on first
> hit (5–10s hang); model swapping versus MediaPipe = OOM on 8 GB laptops;
> KV cache must be pre-warmed or first-token can stall 4s while paging back
> into VRAM.
>
> **2. Bundle Size: 1.5 GB is the honest floor.** Weights are realistic;
> runtime overhead is missing. `onnxruntime-web` SIMD+threads + web-llm core
> = ~15–20 MB initial JS. iOS Safari IndexedDB evicts aggressively under
> storage pressure — 600 MB model can disappear mid-workout.
>
> **3. Frameworks: `llama.rn` is the only choice.** ExecuTorch is still
> research-first; custom C++ kernels per architecture. llama.cpp under
> `llama.rn` is the production standard for 2026.
>
> **4. Neural TTS: The Streaming Lie.** Piper-via-ONNX on Web is NOT
> streaming. VITS needs the full text for phoneme alignment. Sentence-level
> chunking has audible robotic gaps. TTFA ~400 ms for 20 words is "fast
> enough" but it's generate-then-play. True streaming needs `AudioWorklet` +
> a frame-based model like quantized Matcha-TTS — much higher lift.
>
> **5. What will bite.**
> - Thermals: 1B LLM + MediaPipe + screen = throttling in 10 min. Android
>   downclocks GPU; 20 t/s → 2 t/s. Commentary starts talking over next set.
> - Wake-word AEC: app shouting "Next: Squats" through speakers, mic must
>   still hear "Schlag" — needs perfect `AVAudioSession` tuning.
> - Content safety: small models hallucinate weirdly under high-T quantized.
>   "Drop the bar on your neck" is a real failure mode. Need regex output
>   guardrail, not just input.
>
> **Verdict:** Ship the 0.5B models by default. The 1B models are for your
> "High Performance" tier only. Don't promise streaming TTS; promise
> "Instant Voice."
