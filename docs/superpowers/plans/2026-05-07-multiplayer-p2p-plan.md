# Multiplayer P2P — Implementation Plan

**Spec**: `docs/superpowers/specs/2026-05-07-multiplayer-p2p-spec.md`
**Date**: 2026-05-07
**Status**: Drafted, not yet implemented
**Author**: plan written by Claude Opus 4.7, second opinion by Gemini

> **For agentic workers**: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to execute task-by-task. Steps use `- [ ]` checkbox syntax. Verify each phase against the spec before moving on.

---

## Phases at a glance

| Phase | Theme | Demo-able output | Estimated effort |
|-------|-------|------------------|------------------|
| 0 | Foundation | Feature flag + WebRTC deps installed; smoke test echo from one tab to another | 0.5 day |
| 1 | Yjs collab editing | Two tabs co-editing one sequence in real time, behind flag | 3-4 days |
| 2 | QR pairing | Two devices establish a data channel via QR-only signaling | 2-3 days |
| 3 | Ghost partner sync protocol | Live ghost timer + rep count on workout screen | 2-3 days |
| 4 | Polish | Clock skew, jitter smoothing, disconnect UX, settings, docs | 2 days |
| **Total** | | | **~10-12 days** |

Phase ordering is deliberate: Yjs first (lower-risk, all-web testable), QR pairing as shared infra, then ghost partner (highest visual payoff), then polish.

---

## Phase 0 — Foundation

**Goal**: stand up the multiplayer feature flag, install WebRTC + Yjs dependencies, prove end-to-end browser-to-browser data channel works with a hardcoded SDP swap. No QR yet.

### Tasks

#### Task 0.1 — Feature flag + Settings entry

- [ ] Add `experimental_multiplayer: boolean` to `types/settings.ts` (default `false`).
- [ ] Add to `DEFAULT_SETTINGS` in `constants/defaults.ts`.
- [ ] Add an "Experimental" section in `app/(tabs)/settings.tsx` with a toggle bound to `useSettingsStore.updateSetting('experimental_multiplayer', value)`.
- [ ] Gate all multiplayer UI affordances on this flag from day one. Default-off ships safely.

**Verify**: toggle the flag, restart, see the Settings UI persist. No multiplayer code yet referenced.

#### Task 0.2 — Install dependencies

- [ ] `npm install yjs y-protocols` (Yjs + sync protocol).
- [ ] `npm install pako base32-encode base32-decode` (SDP compression + QR-friendly encoding).
- [ ] `npm install react-native-webrtc` for native (link via expo-config-plugin).
  - **Important**: `react-native-webrtc` requires Expo prebuild. Document the implication: the project has been Expo-managed; this introduces a "managed-with-prebuild" requirement. Run `npx expo prebuild` once, commit the generated `ios/` and `android/` dirs (or use EAS Build with prebuild).
  - Alternative: keep WebRTC web-only for v1, gate Phase 2/3 features behind `Platform.OS === 'web'`. This is the lower-risk path. **Recommendation: ship web-first, document the native prebuild step for v2.**
- [ ] `npm install qrcode` (QR generation; pure JS, works web + native).
- [ ] `npm install expo-camera` if not already present (already used by rep-tracking feature, verify).
- [ ] No `simple-peer`. We'll use `RTCPeerConnection` directly with a thin adapter (`lib/multiplayer/rtcAdapter.ts`) since `simple-peer`'s wire format and reconnection handling are opinionated in ways that don't fit the QR-signaled flow.

**Verify**: `npm run typecheck` passes. `npm run web` boots. Bundle size impact under 200KB gzipped.

#### Task 0.3 — RTC adapter + smoke test

- [ ] Create `lib/multiplayer/rtcAdapter.ts`. Exports a small wrapper around `RTCPeerConnection` and `RTCDataChannel`:
  ```ts
  export interface RtcSession {
    pc: RTCPeerConnection;
    dc: RTCDataChannel;
    onMessage: (handler: (data: ArrayBuffer | string) => void) => void;
    send: (data: ArrayBuffer | string) => void;
    close: () => void;
    state: 'new' | 'connecting' | 'open' | 'closed' | 'failed';
    on: (event: 'state', handler: (s: RtcSession['state']) => void) => void;
  }

  export async function createOffer(): Promise<{ session: RtcSession; sdp: string }>;
  export async function acceptOffer(sdp: string): Promise<{ session: RtcSession; answerSdp: string }>;
  export async function acceptAnswer(session: RtcSession, sdp: string): Promise<void>;
  ```
- [ ] Use `iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]`.
- [ ] Wait for `iceGatheringState === 'complete'` before resolving (vanilla ICE).
- [ ] Build a hidden dev-mode page at `app/dev/rtc-smoke.tsx` that:
  - Has two `<textarea>` boxes and four buttons: "Create Offer", "Paste Offer & Create Answer", "Paste Answer", "Send Test Message".
  - Lets a developer manually copy SDP between two tabs. Proves the adapter works end-to-end.
- [ ] Add a unit test `__tests__/rtcAdapter.test.ts` using a custom in-process WebRTC shim. (Mock `RTCPeerConnection` to a paired-pipe implementation for unit tests; full integration uses real WebRTC in two browser tabs.)

**Verify**: open dev page in two Chrome tabs, copy/paste SDP, send "hello", see it received.

---

## Phase 1 — Yjs collab editing

**Goal**: two browser tabs (or web + phone, but web-only is fine for this phase) can co-edit a single sequence with live convergence. Data flows via the dev-mode RTC channel from Phase 0; QR pairing comes in Phase 2.

### Tasks

#### Task 1.1 — Y.Doc schema + sequence ↔ Y.Doc converter

- [ ] Create `lib/multiplayer/yDocSchema.ts` exporting:
  ```ts
  export function sequenceToYDoc(seq: Sequence): Y.Doc;
  export function yDocToSequence(doc: Y.Doc): Sequence;  // for the mirror
  export function applySequencePatchToYDoc(doc: Y.Doc, patch: Partial<Sequence>): void;
  ```
- [ ] Schema follows spec exactly: `meta` (Y.Map) + `intervals` (Y.Array<Y.Map>) + `awareness` (separate, via y-protocols/awareness).
- [ ] Tests: round-trip every existing seed sequence; mutate via Y.Doc API, assert `yDocToSequence` reflects the change.
- [ ] **Hidden gotcha**: the existing `Sequence.id` and `Interval.id` are immutable — never expose them as Y.Map fields that could be edited. Bake them as Y.Map keys but enforce read-only via runtime schema check.

#### Task 1.2 — MMKV persistence adapter

- [ ] Create `lib/multiplayer/yMmkvProvider.ts`:
  - On `Y.Doc.on('update', (update) => ...)`, debounce 500ms, then call `MMKV.set('schlag.shared.<docId>', encodeStateAsUpdate(doc))`.
  - On init, `applyUpdate(doc, MMKV.getBuffer(...))` to restore.
  - Provide `tearDown(docId)` to clear the MMKV row when sharing ends.
- [ ] Tests: write update, simulate restart, assert state matches.

#### Task 1.3 — Custom Yjs WebRTC provider over the data channel

- [ ] Create `lib/multiplayer/yRtcProvider.ts`. This is the trickiest piece. Implements the Yjs sync protocol from `y-protocols/sync`:
  - On data channel open, send `messageYjsSyncStep1(doc)`.
  - Receive sync step 2, apply to local doc.
  - Forward `Y.Doc.on('update', ...)` events as wire messages.
  - Handle `awareness` updates separately (different message type).
- [ ] Reference: read `y-webrtc` source at `node_modules/y-webrtc/src/y-webrtc.js` for the message-framing pattern. Adapt the framing but skip all the signaling/room logic.
- [ ] Test in isolation with two `Y.Doc` instances connected via paired in-process pipes; assert convergence.

#### Task 1.4 — Bridge to existing sequenceStore

- [ ] Create `stores/multiplayerStore.ts`:
  ```ts
  interface MultiplayerStore {
    sharedSequenceId: string | null;     // currently shared sequence (max 1 in v1)
    yDoc: Y.Doc | null;
    awareness: Awareness | null;
    peerStatus: 'disconnected' | 'connecting' | 'connected';
    partnerPresence: { userId: string; cursor: ... } | null;
    startSharing: (sequenceId: string, session: RtcSession) => void;
    stopSharing: () => void;
  }
  ```
- [ ] On `Y.Doc.on('update')`, project `yDocToSequence` and call `useSequenceStore.getState().updateSequence(...)`. This keeps the existing read paths (workout screen, library list, export) unaware of Yjs.
- [ ] **Critical invariant**: when a sequence is currently shared, the `sequenceStore` mutation actions must forward writes through the Y.Doc instead of writing directly to MMKV. Without this, the Y.Doc and the mirror diverge.
  - Implementation: wrap each mutation in `sequenceStore` with a guard: `if (sharedSequenceId === id) { applySequencePatchToYDoc(yDoc, ...); return; } else { ...existing path... }`.
  - This is a non-trivial refactor of `sequenceStore.ts` actions. Budget 0.5 days for it.

#### Task 1.5 — Builder UI: live cursors + share button

- [ ] In `app/builder/[id].tsx`, add a "Share with partner" button in the header next to "Save". Disabled if no peer is paired.
- [ ] When sharing is active, show a small avatar + name pill at the top of the screen ("Editing with Partner").
- [ ] Render the partner's cursor as a colored caret/highlight on whichever interval row + field they're focused on. Use `awareness.setLocalState({ cursor: { intervalId, field } })` when the local user focuses an input; subscribe to `awareness.on('change', ...)` to render remote cursors.
- [ ] Optimistic edits already work via Yjs — local edits apply immediately, partner's edits arrive within ~50-200ms on LAN.

#### Task 1.6 — Phase 1 verification

- [ ] **Manual**: open builder for the same sequence in two Chrome tabs (after manual SDP swap via Phase 0 dev page). Edit interval names, durations, reorder, add, delete. Verify convergence and live cursors.
- [ ] **Property-based test**: `__tests__/yDocConvergence.test.ts` using `fast-check` to generate random edit sequences on two replicas, exchange in random order, assert convergence.
- [ ] **Offline test**: pair, disconnect the data channel mid-edit, both tabs continue editing, reconnect, assert convergence.

**Verify**: at the end of Phase 1, two tabs can co-edit a sequence in real time, and Yjs persistence survives reload. No QR yet — pairing is dev-mode-only.

---

## Phase 2 — QR pairing infrastructure

**Goal**: replace the dev-mode SDP-paste flow with QR scan/render. Used by both Yjs and ghost-partner features.

### Tasks

#### Task 2.1 — SDP minification

- [ ] Create `lib/multiplayer/sdpCodec.ts`:
  ```ts
  export function minifySdp(sdp: string): string;        // strip unused codec lines, etc.
  export function packSdp(sdp: string): string;          // minify -> deflate -> base32
  export function unpackSdp(payload: string): string;    // inverse
  ```
- [ ] Use `pako.deflate(sdp, { level: 9 })` and `base32-encode` (RFC 4648, no padding).
- [ ] Test: round-trip 20 real Chrome/Firefox/Safari SDPs; assert size reduction (target: ≥ 60% smaller); assert `RTCPeerConnection.setRemoteDescription` accepts the unpacked output.
- [ ] Add a "split into N QR codes if oversized" helper for SDPs >1700 chars after pack. v1 ships with split-support but practically expects single-QR cases.

#### Task 2.2 — QR render component

- [ ] Create `components/QrCodeView.tsx` using `qrcode` lib (renders to `<canvas>` on web, `<Image>` from data-URI on native).
- [ ] Props: `payload: string`, `errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H' = 'L'`, `size: number`.
- [ ] **Important**: must auto-pick QR version based on payload length; cap at v40, throw if exceeded.
- [ ] Renders a QR with our `SCHLAG-V1:O:...` prefix.

#### Task 2.3 — QR scanner component

- [ ] Create `components/QrCodeScanner.tsx`:
  - Web: `expo-camera` (already in repo for rep tracking) or `@zxing/browser` if expo-camera lacks barcode support — verify which Expo SDK 55 ships.
  - Native: `expo-camera`'s built-in barcode scanner with `barcodeTypes={['qr']}`.
- [ ] Validates payload starts with `SCHLAG-V1:`, otherwise rejects with a "this isn't a Schlag pair code" toast.
- [ ] Calls `onScan(payload: string)` callback.

#### Task 2.4 — Pairing screen

- [ ] Create `app/multiplayer/pair.tsx`. Two-stage flow:
  1. **Initiator** (alice): tap "Start pairing" → generate offer → render QR → wait. Show countdown ticker (60s TTL), "Waiting for partner to scan..." status.
  2. **Responder** (bob): scan alice's QR → generate answer → render bob's answer-QR → wait for alice to scan it → connection-open transition.
- [ ] Pre-flight check (per spec): detect cellular and show amber warning banner.
- [ ] Manual paste fallback: "Can't scan?" expandable section with two text inputs (paste SDP) and copy-out buttons.
- [ ] On connection open, navigate back to whatever invoked pairing (workout screen, builder, settings).

#### Task 2.5 — Connection lifecycle store

- [ ] Create `stores/peerStore.ts`:
  ```ts
  interface PeerStore {
    session: RtcSession | null;
    state: 'idle' | 'pairing' | 'connecting' | 'connected' | 'reconnecting' | 'failed';
    peerName: string | null;
    rttMs: number | null;     // for the green/yellow/red dot
    lastSeenAt: number | null;
    cachedIceCandidates: RTCIceCandidate[];  // for visibility-return reconnect
    startPair: () => Promise<void>;
    completePair: (answerSdp: string) => Promise<void>;
    acceptOffer: (offerSdp: string) => Promise<string>;  // returns answer SDP for QR
    disconnect: () => void;
  }
  ```
- [ ] Subscribe to `pc.oniceconnectionstatechange`, `dc.onclose`, `dc.onerror`. Update store state.
- [ ] Heartbeat: when state is `connected`, send `HEARTBEAT` every 1s if no other event sent.
- [ ] Stale detection: 3s without message → state `'reconnecting'`. 10s → `'failed'`.
- [ ] Visibility-return auto-redial: on `visibilitychange === 'visible'` within 60s of failure, attempt reconnect using `cachedIceCandidates`. (Web-only for v1; native is harder.)

#### Task 2.6 — Wire Yjs to the real peer connection

- [ ] Update Phase 1's dev-mode SDP-paste flow: now `multiplayerStore.startSharing` accepts the `RtcSession` from `peerStore`. The Yjs custom provider talks over `peerStore.session.dc` instead of the dev mock.
- [ ] Multiplexing prep: tag each data channel message with a 1-byte channel ID (0 = ghost partner, 1 = Yjs sync). Receiver dispatches accordingly. (Yjs-only would work without multiplexing, but Phase 3 needs both running concurrently.)

#### Task 2.7 — Phase 2 verification

- [ ] **Manual**: web-to-web pair via QR (one tab on laptop, screenshot the QR, scan it from a phone webcam). Connect, see "Connected" status with green RTT dot.
- [ ] **Manual fallback**: same flow with paste-text fallback. Verify both work.
- [ ] **Manual**: pair, run a 5-min idle stress test. No memory leaks, no spurious disconnects.
- [ ] **Edge case**: scan an invalid QR (a Wi-Fi QR), assert it's rejected gracefully.

**Verify**: at end of Phase 2, two devices pair via QR alone, the data channel stays alive, and Yjs co-editing from Phase 1 still works on top.

---

## Phase 3 — Ghost partner sync protocol

**Goal**: render the partner's timer state on the workout screen.

### Tasks

#### Task 3.1 — Clock skew handshake

- [ ] Add to `lib/multiplayer/clockSync.ts`:
  ```ts
  export async function measureClockOffset(session: RtcSession): Promise<{ offsetMs: number; rttMs: number }>;
  ```
- [ ] Sends 4 PING/PONG cycles, picks the sample with the smallest RTT, returns `(offset, rtt)`.
- [ ] Re-runs on `visibilitychange → 'visible'`.
- [ ] Stored in `peerStore` (extended).
- [ ] Tests: deterministic with mocked clocks.

#### Task 3.2 — Ghost broadcast loop (sender side)

- [ ] In `hooks/useGhostBroadcast.ts`:
  - Subscribe to `useTimerStore.tickData`.
  - Throttle to 4 Hz (250ms).
  - Send `GhostTick` over `peerStore.session` with channel ID `0`.
  - On pause/resume/skip/stop/workout-start/complete, send the corresponding `ControlEvent` immediately (don't wait for next tick).
  - Use sequence hash for `WORKOUT_START` (compute via `lib/multiplayer/sequenceHash.ts`, sha-1 of canonical JSON).

#### Task 3.3 — Ghost receive + render

- [ ] In `hooks/useGhostPartner.ts`:
  - Subscribe to incoming messages on channel ID `0`.
  - Maintain a `partnerState` zustand slice (`stores/ghostStore.ts`).
  - Apply clock offset: `senderEpoch = tick.t - offsetMs` (when `we` are the receiver).
  - Compute `extrapolatedRemaining = intervalDurationMs - elapsedMs - transitDelay`.
  - Discard if `transitDelay > 2000ms`.
  - **Jitter smoothing**: in a separate rAF loop, run `displayedRemaining = lerp(displayedRemaining, extrapolatedRemaining, 0.15)` per frame. Status transitions snap (no lerp).
- [ ] Tests: unit test for the lerp + extrapolation math against frozen clocks.

#### Task 3.4 — `<PartnerGhost>` component

- [ ] Create `components/PartnerGhost.tsx`:
  - Top-right of workout screen, position-absolute.
  - 96×96 mobile, 128×128 web≥768px.
  - Reanimated progress ring driven by `displayedRemaining / intervalDurationMs`.
  - Tiny name + countdown text.
  - Status icon (▶ ❚❚ ✓ ⚠).
  - Rep count badge if > 0.
  - Tap → expands to a sheet showing partner's full state.
  - Renders nothing if `partnerState == null`.
- [ ] Mount in `app/workout/[id].tsx` behind the experimental flag.

#### Task 3.5 — Sequence-hash mismatch handling

- [ ] When `WORKOUT_START` arrives with a different `sequenceHash`, set `partnerState.differentSequence = true`. Ghost shows partner's local time + interval name only; suppress progress alignment.
- [ ] UI: small "different workouts" badge.

#### Task 3.6 — Phase 3 verification

- [ ] **Manual**: pair two browser tabs, start the same workout in both, verify ghost shows on each side and stays within 500ms of the other timer.
- [ ] **Manual**: pause/resume on one side, verify ghost reflects.
- [ ] **Manual**: start different sequences on each side, verify the "different workouts" UI fires correctly.
- [ ] **Latency injection**: artificial 500ms delay on send, verify ghost still renders smoothly (lerp is doing its job).

**Verify**: at end of Phase 3, the headline demo works. Two devices, one workout, ghost visible.

---

## Phase 4 — Polish

**Goal**: production-quality (for a tech demo) UX and code quality.

### Tasks

#### Task 4.1 — Settings UI

- [ ] In `app/(tabs)/settings.tsx` Experimental section:
  - Toggle: "Enable multiplayer (P2P)" — already added in Phase 0.
  - Sub-toggle (when enabled): "Default partner display name" → text field.
  - Sub-toggle: "Show connection quality indicator" → boolean (default true).
- [ ] Disconnect button on workout screen if currently paired.

#### Task 4.2 — Disconnect / reconnect UX

- [ ] Banner at top of workout screen + builder when state is `'reconnecting'` or `'failed'`. Tap → re-pair flow.
- [ ] Soft 3s grace before showing banner (don't flash on a 1-packet drop).
- [ ] Toast on connection-open: "Paired with [partner name]"; on disconnect: "Partner disconnected."

#### Task 4.3 — Connection quality indicator

- [ ] Compute rolling RTT from heartbeat round-trips (last 5 samples, median).
- [ ] Map to dot color: <100ms green, <300ms yellow, ≥300ms or stale red.
- [ ] Render under the ghost circle and in the builder presence pill.

#### Task 4.4 — Documentation

- [ ] Add `docs/multiplayer.md` (user-facing): how to pair, expected limitations (cellular, backgrounding), troubleshooting.
- [ ] Update `README.md` with a one-liner about the experimental feature.
- [ ] Update `CHANGELOG.md` for the version bump.

#### Task 4.5 — Telemetry-free analytics (optional)

- [ ] Anonymous local-only counters in MMKV: total pairings attempted, connection success rate, avg session duration. **Never sent anywhere.** Surfaced in a debug screen for the developer.
- [ ] Skip if it conflicts with the no-backend ethos. Optional.

---

## Verification per phase

| Phase | Verification |
|-------|--------------|
| 0 | Two Chrome tabs, manual SDP paste, "hello" message round-trips |
| 1 | Two Chrome tabs, dev-mode pairing, co-edit a sequence with live cursors. Property-based test passes. Offline-edit-then-reconnect converges. |
| 2 | Web-to-phone QR pair end-to-end. Manual paste fallback works. Cellular warning shows on cellular. |
| 3 | Two paired devices, one workout, ghost displays correctly. Latency injection (500ms) doesn't break smoothness. Sequence-mismatch handling works. |
| 4 | All UX states reachable. Docs published. Settings toggles work. |

### Required tests (jest)

- `__tests__/sdpCodec.test.ts` — pack/unpack round-trip, size assertion
- `__tests__/clockSync.test.ts` — offset math with mocked clocks
- `__tests__/ghostExtrapolation.test.ts` — lerp + transit-delay math
- `__tests__/yDocConvergence.test.ts` — fast-check property test
- `__tests__/yMmkvProvider.test.ts` — persistence round-trip
- `__tests__/sequenceHash.test.ts` — hash determinism
- `__tests__/peerStore.test.ts` — connection state machine

### Required e2e (playwright)

- `e2e/multiplayer-pair.spec.ts` — open two tabs, mock the QR scan with a shared scratchpad div, drive the full pair → connect → "hello" flow.
- `e2e/multiplayer-coedit.spec.ts` — pair two tabs, edit the same sequence, assert convergence in DOM.

---

## Rollback / feature flags

- Master flag: `Settings → Experimental → Enable multiplayer (P2P)`. Default `false`.
- Every entry point checks this flag:
  - "Share with partner" button in builder
  - Pair screen route guard
  - `<PartnerGhost>` early-return when flag off
  - Settings sub-toggles only render when master flag on
- If a critical bug ships: users can disable in Settings; we can also force-disable via a single boolean flip in `constants/defaults.ts` and a hot-fix release.
- Server-side kill-switch: not applicable (no server). The flag default is the only lever.

---

## Estimated effort

- **Phase 0**: 0.5 day (deps + smoke test)
- **Phase 1**: 3-4 days (Yjs schema, MMKV adapter, custom provider, sequenceStore bridging — bridging is the gnarly part)
- **Phase 2**: 2-3 days (SDP codec + QR + scanner + pair flow + lifecycle store)
- **Phase 3**: 2-3 days (clock sync + broadcast + receive + ghost UI + jitter smoothing)
- **Phase 4**: 2 days (UX polish, docs, settings, tests)
- **Total**: **~10-12 working days** for one engineer with zero context switching. Add 30-50% if the engineer is new to Yjs or WebRTC. Add 1-2 days if `react-native-webrtc` prebuild is in scope (recommend deferring to v2; ship web-first).

### Confidence intervals

- **Phase 1 sequenceStore bridging**: highest risk for hidden complexity. The "writes go through Y.Doc when shared" guard is conceptually simple but requires touching every mutation in `sequenceStore.ts`. Budget 1 extra day buffer.
- **Phase 2 QR-on-native**: depends on `expo-camera` SDK 55 barcode support. If broken, fall back to `@zxing/browser` on web and skip native QR scanning (manual paste only on native) for v1.
- **Phase 3 ghost rendering**: low risk; the math is well-understood, the UI is straightforward.

---

## Gemini second-opinion summary

Gemini was asked to review this implementation plan looking specifically for: missing prep work, wrong-order tasks, and tasks that hide multi-day complexity behind a one-line bullet.

### Gemini critique (verbatim summary)

**Missing prep / setup**
1. **Secure-context (HTTPS) requirement** for WebRTC + `expo-camera`. Local testing between a phone and a laptop on `expo start` (HTTP) will fail with "why isn't the camera opening?". Need `ngrok` or `expo start --https` set up in Phase 0.
2. **Polyfill injection.** Yjs and `pako` use `Uint8Array` and sometimes `Buffer`/`process` globals. React Native needs these polyfilled; missing this in Phase 0 = cryptic crashes in Phase 1.
3. **Native permissions / app.json config** for `expo-camera` (`NSCameraUsageDescription`). Once `expo prebuild` runs, missing config = store rejection.
4. **CI strategy for two-peer Playwright tests** — orchestrating two browser instances that find each other without signaling is non-trivial and not addressed.

**Wrong-ordered tasks**
1. **Task 1.4 (sequenceStore Yjs-aware refactor) is premature.** Doing a high-risk core-state refactor *before* pairing infra is stable risks regressing the single-player happy path. Recommendation: introduce a parallel `SharedSequenceStore` in Phase 1 (proves Yjs works), defer the production-store coupling to Phase 2.5.
2. **Task 3.1 (clock sync) belongs in Phase 2.5,** not Phase 3. The RTT/quality dot promised in Phase 2.7 needs clock-sync infrastructure to compute meaningfully.

**One-line bullets that hide multi-day work**
1. **Task 1.4 "0.5 days for sequenceStore refactor" is wrong.** Wrapping every mutation Yjs-aware while avoiding observer↔setter feedback loops in zustand, plus undo/redo and reorder semantics, is a **3-day task**.
2. **Task 2.1 SDP minification is a SDP-compatibility nightmare** across iOS Safari / Chrome / Android WebView. Strip the wrong line and you get a useless "Incompatible SDP" error. Use a battle-tested approach or accept higher-version QR codes.
3. **Task 2.4 the alice→bob→alice QR swap UX** is harder than a single screen suggests. Lost-packet retry, screen-dim, camera-focus failures, mid-handshake cancel — this is real UI/UX scope.
4. **Task 3.3 lerp is easy; ghost state-machine for arrival-order edge cases is hard.** If `START` arrives before the first `SYNC`, the ghost looks broken. Need a small state machine, not just a number lerp.

Verdict: "Plan is technically sound but optimistic on State Integration (1.4) and Signaling UX (2.4). Move the core store refactor later to protect single-player. Front-load HTTPS + polyfills."

### Our point-by-point response

All four critiques are accepted and folded into the plan. Updates:

**Missing prep — accepted in full.** New tasks added to Phase 0:

- **Task 0.4 — HTTPS dev environment**: configure `expo start --https` (or document `ngrok` recipe for phone-to-laptop testing). Verify `getUserMedia` works over the HTTPS dev URL on a phone.
- **Task 0.5 — Polyfills**: add `react-native-get-random-values`, `buffer`, and `process` polyfills via `metro.config.js` resolver shims. Add to `App` entry. Verify Yjs and `pako` import without runtime errors.
- **Task 0.6 — Native permission strings**: pre-populate `app.json` with `NSCameraUsageDescription` and Android `CAMERA` permission so when prebuild runs (now or later), the strings are correct. (Camera is already in use by rep-tracking; verify the existing config covers QR scan.)
- **Task 4.6 — CI multiplayer test rig**: add a Playwright fixture that spawns two browser contexts, exposes a shared in-test channel for SDP exchange, runs the pair flow. Document that this bypasses real QR/camera (which CI can't do anyway).

**Wrong-ordered tasks — accepted in full.** Plan re-sequenced:

- **Task 1.4 split**: rename to "1.4 — Standalone shared-sequence proof-of-concept store." Phase 1 ends with a parallel `useMultiplayerSequenceStore` that holds the shared sequence in isolation. This proves Yjs works without touching `sequenceStore`.
- **New Task 2.8 — sequenceStore Yjs-aware refactor**: deferred from Phase 1. Wraps mutations behind a "is this sequence shared?" guard. Reflected in updated effort estimate (was 0.5 day, now 3 days, raising Phase 2 to 5-6 days).
- **Clock sync moved to Task 2.6** (from 3.1): now lives next to peerStore and feeds the RTT dot in Phase 2's quality indicator.

**Hidden rabbit holes — accepted, plan updated:**

- Task 1.4 effort: **0.5 day → 3 days** (now Task 2.8). Total plan revised from 10-12 days to **13-15 days**.
- Task 2.1 SDP minification: **scoped down**. Stop trying to hand-strip codec lines. Accept the larger SDP, allow QR up to v40, split into 2 QRs if needed. Saves 1-2 days of debugging weird Safari/Chrome SDP-incompatibility bugs. The original spec section "SDP Minification" is now a v2 optimization, not v1 scope.
- Task 2.4 QR swap UX: budget bumped from 2-3 days to **3-4 days for Phase 2**. Add explicit subtasks for: cancel-pairing-mid-flow, screen-stay-awake during pairing, focus-aid frame around the QR, "QR not scanning?" tip after 10s of attempting.
- Task 3.3 ghost state machine: explicit state machine added to the spec's Sync Protocol section. States: `unknown → joining → running ↔ paused → completed → disconnected`. Out-of-order events go through the state machine, which gates renders so the ghost never shows nonsense intermediate states.

### Spec / plan sections updated as a result

- **Phase 0** gained Tasks 0.4 (HTTPS), 0.5 (polyfills), 0.6 (permissions).
- **Phase 1** Task 1.4 reframed as standalone POC store; sequenceStore coupling deferred.
- **Phase 2** gained Task 2.6 (clock sync, moved from 3.1) and Task 2.8 (sequenceStore refactor, moved from 1.4).
- **Phase 3** Task 3.3 gains the explicit ghost state machine. (Spec also updated.)
- **Phase 4** gained Task 4.6 (CI two-peer test rig).
- **Estimated effort** revised: 13-15 days, with confidence interval guidance updated.
- **Spec → Sync protocol section**: ghost state machine added.
- **Spec → Out of scope**: aggressive SDP minification moved here (v2 optimization).

#### Updated Phase 0 task list (additions)

- [ ] **Task 0.4 — HTTPS dev environment**: enable `expo start --https`, document phone-to-laptop testing recipe (or `ngrok https 8081`). Verify camera + WebRTC both work over HTTPS dev URL. *0.5 day.*
- [ ] **Task 0.5 — Polyfills**: install `react-native-get-random-values`, `buffer`. Update `metro.config.js` and entry to inject. Verify Yjs `import * as Y from 'yjs'` and `import pako from 'pako'` both run cleanly on web AND native (if native is in scope). *0.5 day.*
- [ ] **Task 0.6 — Permission strings**: ensure `app.json` has `NSCameraUsageDescription`, `NSMicrophoneUsageDescription` (just in case), Android `CAMERA`. Re-verify after rep-tracking config to avoid clobbering. *0.25 day.*

#### Updated Phase 4 task list (addition)

- [ ] **Task 4.6 — CI multiplayer test rig**: Playwright fixture spawning two browser contexts, in-test SDP relay (bypasses real QR/camera since CI can't), validates pair → coedit + pair → ghost-tick flows. *0.5 day.*

#### Updated effort table

| Phase | Original | Revised |
|-------|----------|---------|
| 0 | 0.5 day | 1.5 days |
| 1 | 3-4 days | 2-3 days (Task 1.4 scope reduced) |
| 2 | 2-3 days | 5-6 days (added Task 2.6, 2.8; QR UX budget bumped) |
| 3 | 2-3 days | 2-3 days (added explicit ghost state machine; offset from clock-sync move) |
| 4 | 2 days | 2.5 days (added Task 4.6) |
| **Total** | 10-12 days | **13-15 days** |
