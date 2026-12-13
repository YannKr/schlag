# Schlag Tech-Demo Spec Bundle (2026-05-07)

Five spec/plan pairs exploring directions Schlag could go beyond v0.2.1.0. Each spec was drafted by Claude Opus 4.7, critiqued by Gemini 0.40.1, and revised. None are committed to — they exist so a future implementation session can start work without having to re-research the space.

Each spec/plan pair is **self-contained**: a future implementer can open the plan, work the phases, and cross-reference the spec for design rationale.

## The five bundles

### 1. CV Deeper Dive — `2026-05-07-cv-deeper-dive-spec.md`

Three new analyzers built on top of the existing MediaPipe pose-landmark stream — no new ML pipeline, just smarter consumption of the same per-frame landmarks the rep counter already uses:

- **Tempo grading** — eccentric/concentric/pause durations per rep, with per-interval target tempo adherence
- **Form-fault classifier** — rule-based knee valgus, depth, elbow flare, OHP hyperextension
- **Bar-path tracker** — wrist-proxy trajectory overlay with deviation-from-vertical metrics

Velocity-decay fatigue cue (Gemini's high-impact suggestion) replaced the original "best-rep ghost" stretch goal.

### 2. Sensor Fusion — `2026-05-07-sensor-fusion-spec.md`

"The timer that knows what your body is doing without you touching it." Three independent sensor channels:

- **VBT (velocity-based training)** via phone IMU strapped to the bar — Madgwick filter + ZUPT + bar-speed → estimated 1RM%
- **BLE heart-rate strap** — pair any GATT 0x180D device, live HR ring on workout screen, optional auto-extend rest
- **AirPods head-nod controls** — `CMHeadphoneMotionManager` for nod-to-skip-rest

VBT cut from web entirely (60 Hz + inconsistent gyro = "toy grade"). Web Bluetooth auto-reconnect cut (`getDevices()` flakes ~50%).

### 3. Multiplayer P2P — `2026-05-07-multiplayer-p2p-spec.md`

Serverless real-time collaboration. The "no backend" constraint *is* the demo:

- **WebRTC ghost partner** — two devices pair via QR-encoded SDP, lift in sync, see each other's countdown + reps + status
- **CRDT shared sequences** — Yjs-backed collaborative sequence editing, auto-converging across devices

Reality check from Gemini: STUN-only fails on cellular-to-cellular pairs (CGNAT). Documented as a LAN-friendly demo, with a 100-line stateless signaling relay flagged as the natural v2 upgrade.

### 4. On-Device Intelligence — `2026-05-07-on-device-intelligence-spec.md`

Three AI workloads running locally — no API calls, no cloud:

- **LLM commentary between sets** — Qwen-0.5B (default) / Llama-3.2-1B (opt-in) via WebLLM (web) and llama.rn (native), 60-token coach lines
- **Neural TTS personas** — Drill Sergeant, Calm Yogi, German Schlag-meister, Plain Coach via Piper or Kokoro ONNX
- **Wake-word + voice control** — Picovoice Porcupine + whisper.cpp tiny-en for offline "Schlag, skip rest"

Heaviest bundle by far. AVAudioSession mode-switching is the riskiest single task. Effort revised 39 → ~59 days; minimal scope (Phases 0–2 only, web LLM + neural TTS) ships in ~22 days.

### 5. Stunt Round — `2026-05-07-stunt-round-spec.md`

Three small features — high "huh, didn't expect that" density per LOC:

- **Animated SVG favicon timer** — browser tab favicon counts down second-by-second when workout is running
- **Stealth-gym haptic mode** — entire workout runnable headphones-off, screen face-down, vibration patterns only
- **QR-code workout broadcasts** — gzipped sequence in a URL fragment, scannable from a printed QR on a gym whiteboard

Reality check from Gemini: `navigator.vibrate` is a hard "no" on iOS Safari in 2026; favicon throttles to ~30s when tab fully backgrounded; QR target dropped from v40 → v10–v15 with hard 1KB cap.

## Decision matrix

| Bundle | Effort | Wow | Risk | Best entry phase | Hardest single task |
|---|---|---|---|---|---|
| **Stunt Round** | 2.5 days (Phases 1–3) / +2–3 if Phase 4 | M | L | Phase 1: Favicon timer (~4 hrs, ~50 LOC) | iOS CHHapticEngine bridge (Phase 4, deferrable) |
| **CV Deeper Dive** | 16.5 days | H | L | Phase 1: Tempo grading | Bar-path with barbell detection (Phase 4, deferrable) |
| **Multiplayer P2P** | 13–15 days | H | M | Phase 0 + standalone Yjs POC | Phase 2: QR pairing + sequenceStore Yjs refactor |
| **Sensor Fusion** | 14–18 days | H | M | Phase 1: BLE HR native | VBT filter math on Reanimated worklets (Phase 3) |
| **On-Device Intelligence** | 22 days minimal / 59 days full | XH | H | Phase 0 spikes (audio routing, COOP/COEP, llama.rn smoke) | AVAudioSession mode switching |

**Wow** = audience reaction in a demo / blog post. **Risk** = probability of running into a wall mid-implementation that requires architectural rework.

## Cross-bundle synergies

Worth noting because some features compound:

- **Sensor Fusion BLE HR** → **CV Deeper Dive intensity** → **On-Device LLM commentary** is a natural pipeline. HR drives the existing narrative-arc engine; CV provides rep velocity; the LLM gets richer context to riff on.
- **Stunt Round QR share** → **Multiplayer P2P pairing**. QR-encoded SDP for ghost partners reuses the same encoding pipeline as gzipped-sequence-in-QR. Build the QR infrastructure once, reuse twice.
- **On-Device LLM commentary** + **Neural TTS personas** are spec'd together but ship-orderable independently. Phase 1 LLM with system TTS works fine; Phase 2 Piper voices upgrade the audio layer without touching the brain.

## Recommended starting points (by mood)

- **"I have a weekend"** → Stunt Round Phase 1 (favicon). Half a day, web-only, immediately demo-able.
- **"I want a real win in a week"** → CV Deeper Dive Phases 1+2 (tempo + form-fault, ~8.5 days). Defensible "form coach" demo, no new ML.
- **"I want the showiest single feature"** → Sensor Fusion Phase 1 (BLE HR). Live HR ring on workout screen pulls demo weight far above its build cost.
- **"I want the deepest tech-demo cred"** → On-Device Intelligence Phase 0 + Phase 1 (web LLM commentary). 1B-param model running in a browser remains a "wait, that's running locally?" moment.
- **"I want something nobody else does"** → Multiplayer P2P Phase 1 (Yjs collab editing). Live multi-device sequence editing with no backend has almost no comparables.

## File map

```
docs/superpowers/
├── specs/
│   ├── README.md                                    ← this file
│   ├── FOLLOWUPS.md                                 ← unfinished business + combination-spec ideas
│   ├── 2026-05-07-cv-deeper-dive-spec.md
│   ├── 2026-05-07-sensor-fusion-spec.md
│   ├── 2026-05-07-multiplayer-p2p-spec.md
│   ├── 2026-05-07-on-device-intelligence-spec.md
│   └── 2026-05-07-stunt-round-spec.md
└── plans/
    ├── 2026-04-11-camera-rep-tracking.md            ← prior, shipped
    ├── 2026-05-07-cv-deeper-dive-plan.md
    ├── 2026-05-07-sensor-fusion-plan.md
    ├── 2026-05-07-multiplayer-p2p-plan.md
    ├── 2026-05-07-on-device-intelligence-plan.md
    └── 2026-05-07-stunt-round-plan.md
```

**See also**: [`FOLLOWUPS.md`](./FOLLOWUPS.md) for the post-review notes — issues found but not fixed, cross-bundle combination spec ideas, cut features that deserve their own specs, and a recommended ship order if all five bundles land.

## How each spec was produced

1. Sub-agent read the relevant Schlag source (timer, audio, rep tracking, stores, components)
2. Researched libraries / APIs / state-of-2026 for the proposed tech
3. Drafted the spec
4. Ran `gemini -p` with a tailored critique prompt (different angle per bundle: feasibility, accuracy, distributed-systems realism, ML feasibility, cross-browser pragmatism)
5. Integrated Gemini's findings into earlier sections AND appended a "Gemini second-opinion summary" section documenting the changes
6. Drafted the implementation plan
7. Ran a second `gemini -p` on the plan asking specifically for hidden ordering issues, missing prep, and tasks that hide multi-day work behind one-line items
8. Integrated round-2 findings; appended a second Gemini summary to the plan

The Gemini sections in each doc are worth reading before implementing — they capture concrete failure modes that aren't obvious from the spec text.
