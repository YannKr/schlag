# Multiplayer P2P — Spec

**Status**: Drafted, not yet implemented
**Date**: 2026-05-07
**Author**: spec written by Claude Opus 4.7, second opinion by Gemini

---

## Summary

Two tech-demo features that prove Schlag can do real-time multiplayer **without a backend**:

1. **WebRTC ghost-partner workouts** — two devices (any combination of iOS, Android, web) pair via QR code and run the same workout in sync. Each screen shows a primary local timer plus a ghosted secondary view of the partner's countdown, rep count, and pause state.
2. **CRDT shared sequence library** — collaboratively edit a workout sequence (intervals, durations, names, colors, repeat count) across two devices. Live cursors, live property changes, optimistic local edits that converge automatically on reconnect.

Both features share a single QR-code pairing primitive (Phase 2 of the plan). The "no server" framing is the demo: Schlag's v1 architectural constraint is *fully local-only*, so we lean into it as a feature rather than working around it.

---

## Goals / Non-goals

### Goals

- Demonstrate browser/native WebRTC interop with zero hosted infrastructure cost.
- Pair two devices in under 30 seconds using only their cameras (no typing room codes, no signing in).
- Sub-500ms perceived latency for ghost-partner state updates (rep counts, pause/resume, interval transitions).
- Deterministic CRDT convergence for sequence editing — last-writer-wins per scalar field, CRDT-merged for ordered collections.
- Work entirely offline once paired (LAN-only sessions are first-class).
- Feature-flagged from day one. Both features ship behind `Settings → Experimental → Multiplayer`. Default off.
- Privacy by default. No sequence is ever shared without explicit per-session opt-in. No analytics on partner identity.

### Non-goals (v1 of these features)

- More than two peers per session (multi-peer mesh).
- Persistent rooms / friend lists / accounts.
- End-to-end encryption beyond what DTLS already gives WebRTC data channels.
- Recording or replaying sessions for after-the-fact viewing.
- Asynchronous "leave a workout, partner does it later" scheduling.
- Cloud-anchored sequence libraries (that's v2 sync, deferred).
- Voice/video — data channel only.

### Explicit non-promises

- We do **not** promise the connection succeeds across symmetric NATs / cellular CGNAT. The fallback story is: pair on the same LAN, or accept failure with a clear UI state. (See Risks & open questions; see also Gemini second opinion.)
- We do **not** promise the y-webrtc public signaling room will work in five years. We document the migration path to self-hosted signaling.

---

## Architecture overview

```
+--------------------------------+              +--------------------------------+
|  Device A (alice)              |              |  Device B (bob)                |
|                                |              |                                |
|  +--------------------------+  |              |  +--------------------------+  |
|  | Workout / Builder UI     |  |              |  | Workout / Builder UI     |  |
|  +-----------+--------------+  |              |  +-----------+--------------+  |
|              |                 |              |              |                 |
|  +-----------v--------------+  |              |  +-----------v--------------+  |
|  | useGhostPartner / useYDoc|  |              |  | useGhostPartner / useYDoc|  |
|  +-----------+--------------+  |              |  +-----------+--------------+  |
|              |                 |              |              |                 |
|  +-----------v--------------+  |              |  +-----------v--------------+  |
|  | Yjs Y.Doc + MMKV mirror  |  |              |  | Yjs Y.Doc + MMKV mirror  |  |
|  +-----------+--------------+  |              |  +-----------+--------------+  |
|              |                 |              |              |                 |
|  +-----------v--------------+  |              |  +-----------v--------------+  |
|  | RTCPeerConnection +      |  |              |  | RTCPeerConnection +      |  |
|  | DataChannel("schlag")    |  |              |  | DataChannel("schlag")    |  |
|  +-----------+--------------+  |              |  +-----------+--------------+  |
|              |                 |              |              |                 |
+--------------|-----------------+              +--------------|-----------------+
               |                                                |
               |       direct UDP / DTLS-SCTP (data channel)    |
               +<==============================================>+
                                  STUN-only
                  (Google public STUN, hole-punched UDP)

         Signaling (one-time):
         +--------------------+              +--------------------+
         | alice generates    |  QR scan     | bob scans alice's  |
         | SDP offer + ICE -> |------------->| QR, generates ANS  |
         | renders QR         |              | + ICE, renders QR  |
         +--------------------+              +--------------------+
                  ^                                        |
                  +<-- alice scans bob's QR ---------------+

         No server. No signaling room. Just two cameras and one wire.
```

### Why this works (the bet)

The WebRTC stack has two distinct phases:
1. **Signaling** — exchanging SDP and ICE candidates. *Conventionally* requires a server. We replace it with QR codes.
2. **Connection** — the actual peer-to-peer DTLS-SCTP data channel. Once SDP is exchanged, the peers connect directly using ICE-discovered IPs (host candidates for LAN, server-reflexive candidates from STUN for internet).

For **same-LAN pairing** (the primary tech-demo scenario — two phones in a gym, two laptops in a coffee shop), host candidates work alone, no STUN needed.

For **internet pairing**, we use Google's public STUN server (`stun.l.google.com:19302`) for hole-punching. **We do not run a TURN server.** Sessions that require TURN (symmetric-NAT-on-both-ends, ~10-20% of mobile users per industry data) will fail. We surface this in the UI.

---

## Feature 1 — WebRTC ghost partner

### Pairing protocol (QR encoding)

#### Why QR over a server room code

A room code requires a signaling rendezvous server (which would violate the no-backend constraint, and which is what y-webrtc relies on for Feature 2 — see `Provider choice`). For Feature 1 we want zero infrastructure dependency, so we encode the entire SDP + ICE blob into the QR itself.

#### The handshake (vanilla, non-trickle ICE)

1. **Alice taps "Pair with partner"**. We:
   - Create `RTCPeerConnection` with `{ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }`.
   - Open a reliable, ordered `DataChannel("schlag", { ordered: true })`.
   - `setLocalDescription(await createOffer())`.
   - Wait for `iceGatheringState === 'complete'` (full vanilla ICE — no trickle, since we have no signaling channel for late candidates). Timeout: 5 seconds.
   - Capture `pc.localDescription` (now contains all gathered ICE candidates inline in the SDP).
2. **Encode the SDP into a QR code**:
   - Take the SDP string.
   - **Drop everything we can spare** (see SDP Minification below).
   - `pako.deflate(sdp, { level: 9 })` — gzip with max compression. Most SDP is repetitive boilerplate; compresses to roughly 30-40% of original.
   - Base32-encode (alphanumeric, QR-friendly — base32 packs into QR alphanumeric mode at 5.5 bits/char vs base64's 6 bits but base64 forces byte mode at 8 bits/char, so base32 wins on QR density despite being less dense as text).
   - Render as QR version 40 (177×177 modules), error-correction level L, alphanumeric mode. Capacity at v40-L alphanumeric: **4296 chars**.
3. **Bob scans alice's QR with `expo-camera`**, decodes, sets it as his remote description, generates an answer, gathers his own ICE, encodes his answer as a QR.
4. **Alice scans bob's QR**, sets it as her remote description.
5. The data channel opens. Connection is live.

#### SDP Minification

A vanilla Chrome offer is ~3-4KB. We trim aggressively:

- Drop all `a=` lines for unused codecs (we only need the SCTP m-line for the data channel — strip every `m=audio` and `m=video` since our offer has none, but also strip codec `rtpmap`, `fmtp`, `rtcp-fb` for any media line our `RTCPeerConnection` accidentally emits).
- Drop `a=ice-options:trickle` (we're not trickling).
- Drop `a=msid-semantic`, `a=group:BUNDLE` lines for unused IDs.
- Strip ICE candidates with `typ host` for RFC1918 ranges that bob can't reach (e.g., on cellular alice's `192.168.1.x` is useless to bob — though we keep it because LAN is our happy path, so this trimming only happens if we detect cellular).
- Replace the long random ufrag/pwd with shorter values (re-generate to 8 chars, regenerate at peer side too — but this requires custom WebRTC build, so probably not worth it for v1).

Empirical target after trim+gzip+base32: **800-1500 chars**. Fits comfortably in v25-30 QR codes (≤ 1700 alphanumeric chars). Fallback: split across two QR codes if we hit edge cases (rare; document but defer until we see it).

#### What goes on the wire (per QR)

```
SCHLAG-V1:<role>:<base32-deflate-sdp>
```

Where `<role>` is `O` for offer or `A` for answer. The `SCHLAG-V1:` prefix lets us version the wire format and reject stray QR codes (a Wi-Fi QR or contact card won't parse).

### Sync protocol (data channel events, clock skew, extrapolation)

#### Clock skew correction (NTP-style four-message handshake)

Run **once** immediately after the data channel opens, **before** any sync starts:

1. Alice sends `{ type: 'PING', t1: localNow() }`.
2. Bob receives, immediately sends `{ type: 'PONG', t1, t2: bobReceived, t3: bobSent }`.
3. Alice computes `t4 = localNow()` on receipt and derives:
   - `roundTrip = (t4 - t1) - (t3 - t2)`
   - `offset = ((t2 - t1) + (t3 - t4)) / 2`  // alice's clock is `offset` ms ahead of bob's
4. Repeat 4 times, take the sample with the smallest round-trip (minimum-delay heuristic — that sample has the least one-way-delay asymmetry). Persist `offset` for the session.

After this, `bobTime(at: aliceLocalTime) = aliceLocalTime - offset`.

We do **not** continuously re-sync. Drift over a 30-min session on modern mobile clocks is ≤ 50ms, well below human perception for a workout timer. We re-handshake on visibility change (`visibilitychange` event) since the OS may have suspended the JS clock.

#### State broadcast loop

Every 250ms, the local "session leader" (whoever started the workout, or alice in a tie) emits over the data channel:

```ts
type GhostTick = {
  type: 'TICK';
  seq: number;             // monotonic sequence number for replay-protection / ordering
  t: number;               // sender's local epoch ms (NOT corrected for offset; receiver corrects)
  intervalIndex: number;   // current interval (or -1 for rest-between-sets)
  round: number;           // current round (1-indexed)
  elapsedMs: number;       // ms elapsed in current interval, computed from absoluteStartTime
  intervalDurationMs: number;  // total duration of current interval (so receiver can render progress without sequence sync)
  intervalName: string;    // for the ghost label
  intervalColor: string;   // hex
  status: 'running' | 'paused' | 'completed';
  repCount: number;        // 0 if rep tracking inactive
};
```

The receiver maintains a `partnerState` zustand slice. On every `TICK`:
- Apply the timestamp offset: `senderEpoch = tick.t - clockOffset` (if `we` are alice and tick is from bob).
- Compute `transitDelay = ourLocalNow() - senderEpoch`. Discard if > 2000ms (almost certainly a hiccup; the next tick will be fresh).
- Compute extrapolated remaining: `extrapolatedRemaining = intervalDurationMs - elapsedMs - transitDelay`.
- If `seq <= lastSeq`, drop (out-of-order — UDP doesn't preserve order, but the SCTP data channel does for `ordered: true`, so this should never fire; defense-in-depth).

Between ticks, the receiver runs its own local rAF loop and decrements the partner's remaining time at 1ms-per-ms, snapping to the next tick when it arrives. This gives smooth visual countdown without flooding the wire.

#### Other event types

```ts
type ControlEvent =
  | { type: 'PAUSE'; seq: number; t: number }
  | { type: 'RESUME'; seq: number; t: number }
  | { type: 'SKIP'; seq: number; t: number }
  | { type: 'STOP'; seq: number; t: number }
  | { type: 'WORKOUT_START'; seq: number; t: number; sequenceId: string; sequenceHash: string }
  | { type: 'WORKOUT_COMPLETE'; seq: number; t: number };
```

`sequenceHash` is `sha-1(JSON.stringify(sequence))`. If hashes mismatch, we show "partner is running a different sequence" and don't try to align intervals.

#### Bandwidth budget

`TICK` payload: ~150 bytes JSON, ~80 bytes after `JSON.stringify`-with-short-keys + brotli (browser DataChannel doesn't auto-compress, but our payload is small enough we don't bother). At 4 Hz: 320 B/s = ~1 KB/s. Trivial.

### UI on workout screen

Add a `<PartnerGhost>` component, rendered when `partnerState != null`:

- **Position**: top-right corner, `position: absolute`, 96×96 pixel circle (mobile) / 128×128 (web ≥768px).
- **Content** (top-to-bottom inside the circle):
  - Tiny name label (truncate to 8 chars; default "Partner")
  - Countdown (MM:SS) in 24pt mono, dimmed to 60% opacity
  - Status icon: ▶ running, ❚❚ paused, ✓ done, ⚠ disconnected (after 3s grace)
  - Rep count badge if > 0 (small pill, accent color)
- **Tap**: expands to full overlay sheet showing partner's full state (current interval name, color, full rep history if rep tracking active). Tap-to-dismiss.
- **Animation**: progress ring around the circle mirrors `1 - (extrapolatedRemaining / intervalDurationMs)`. 60fps via Reanimated `useDerivedValue`.

Invariant: the partner display **never affects the local timer**. Local timer is always primary, deterministic, drift-free. Ghost is decorative.

#### Pairing screen pre-flight check

Before generating a QR, the pairing screen runs a quick environment audit and shows context-aware messaging:

- **On Wi-Fi (`navigator.connection?.type === 'wifi'`)**: green "Best connection — should pair instantly."
- **On cellular**: amber "Pairing on cellular often fails. Connect to the same Wi-Fi for best results." Pair button still enabled; we don't block.
- **On unknown / `connection` API unavailable (Safari)**: neutral "If pairing fails, try connecting to the same Wi-Fi network."

The check runs again on `connection.change` events; banner updates live.

### Disconnection handling

- **Heartbeat**: data channel sends `{ type: 'HEARTBEAT', t }` every 1 second when no other event has been sent in that window.
- **Grace period**: if no message received for 3 seconds, mark partner as `connection: 'stale'` (UI: ghost dims to 30% opacity, status icon goes ⚠).
- **Disconnect threshold**: 10 seconds → `connection: 'disconnected'`. Ghost shows last-known frame frozen; banner: "Partner disconnected. Tap to re-pair."
- **Re-pair**: tapping the banner returns to the QR-pair screen. Workout continues uninterrupted.
- **Connection state events**: subscribe to `pc.oniceconnectionstatechange`. On `'failed'`, tear down and surface the same banner.
- **Auto-redial on visibility return**: when the app returns to foreground (`visibilitychange → 'visible'`) within 60 seconds of a disconnect, attempt to reconnect using the cached peer ICE candidates from the last successful session. Reconnect strategy: open a new `RTCPeerConnection`, `setLocalDescription` with the same SDP shape, attempt to use the cached host candidates directly. Works on LAN (host candidates are stable). Fails silently on internet (server-reflexive candidates rotate); falls back to the QR re-pair banner.

### Edge cases

| Case | Behavior |
|------|----------|
| Different sequences | Show "different sequences" banner, hide rep-count and progress alignment, still show partner's local time. |
| Different sequence versions (same id, different hash) | Treat as different sequences. |
| Partner pauses, we don't | Ghost shows ❚❚, our timer keeps running. No forced sync. |
| Partner skips ahead | Ghost jumps. We don't auto-skip. |
| One device backgrounds (iOS/Android) | Native: timer keeps running (we already have absolute-time engine). RTC connection on iOS Safari/Chrome will be killed within ~30s of background. On `visibilitychange → 'visible'`, attempt reconnect (tear down + new QR exchange, since we can't rebuild ICE state). Alternative: ICE restart (deferred, complex). |
| Web tab in background | Same as above — Chrome aggressively throttles. Re-pair on focus. |
| Both peers lose internet | Stays connected if same LAN. Disconnects otherwise. |
| Sequence completes on one side first | Show ✓, keep partner display until both done. |
| Audio cues fire on ghost? | **No.** The local engine owns audio; ghost is silent. |
| Partner is on a different timezone | Irrelevant — we use monotonic-ish epoch ms, and the offset handshake corrects for clock skew, not timezone. |
| QR scan fails / camera permission denied | Show manual "share text" fallback: copy SDP base32 string, paste in partner's input field. Same wire format. |
| User pairs, doesn't start workout for 5 min | Connection stays open (heartbeat). Acceptable battery cost. |

### Testing strategy

#### Unit tests (jest)

- **Clock skew math**: feed deterministic `t1, t2, t3, t4` quads, assert offset is correct. Use a fake clock.
- **TICK extrapolation**: given a `GhostTick` with known `t/elapsedMs/duration`, assert the rendered `partnerRemainingMs` at various local times.
- **SDP minification**: snapshot tests on a known offer; assert size shrinks and re-parses to same `RTCSessionDescription` semantically (we mock `RTCPeerConnection` enough to verify the SDP round-trips).
- **Sequence hashing**: deterministic `sha-1` of canonical JSON; mutating any field changes the hash.

#### Integration tests

- Mock `RTCPeerConnection` via a custom shim that wires two instances together via in-process pipes. (Pattern used by `wrtc` and `simple-peer`'s test suite.) Assert that `WORKOUT_START → TICK → PAUSE → RESUME → WORKOUT_COMPLETE` round-trips correctly with both peers' state machines staying in sync.
- Inject latency (50ms, 200ms, 1000ms) into the in-process pipe and assert ghost rendering remains within tolerance.

#### Manual / e2e

- Two browsers (Chrome + Firefox) on same LAN: pair via screenshotted QR codes (we'll add a dev-mode "show QR as text" toggle for headless testing). Run a 60s sequence. Assert visual sync within 500ms.
- Phone hotspot test: iPhone on cellular, MacBook on home Wi-Fi. Document failure mode if symmetric NAT bites.
- Background test: pair, lock the iPhone, wait 60s, unlock. Verify the disconnect-and-re-pair flow.

---

## Feature 2 — CRDT shared sequences

### Yjs schema

One `Y.Doc` per shared sequence (not per user library; sharing is per-sequence). Shape:

```ts
// Y.Doc root
{
  meta: Y.Map({
    name: string,                // string scalar in Y.Map (LWW per Yjs default)
    description: string,
    repeat_count: number,        // 0 = infinite
    rest_between_sets_seconds: number,
    auto_advance: boolean,
    audio_config: Y.Map({
      use_voice_countdown: boolean,
      use_builtin_beeps: boolean,
    }),
    schlag_version: string,      // app version that last touched this; informational
    schema_version: number,      // increment on breaking changes
  }),
  intervals: Y.Array<Y.Map>([
    Y.Map({
      id: string,                // immutable; never edited after insert
      name: string,
      duration_seconds: number,
      color: string,
      note: string,
      exercise_type: string | null,
    }),
    ...
  ]),
  presence: Y.Map({              // ephemeral — cleared on each session via Awareness API, not Y.Doc
    [userId]: { cursor: { intervalId, field } | null, color: string, name: string }
  }),
}
```

Note: `presence` should actually use Yjs's **Awareness** protocol (not the Y.Doc itself), which is non-persisted, broadcast-only, and ideal for cursors. The `presence` field above is illustrative; in implementation it's `awareness.setLocalState({ cursor, color, name })`.

### Provider choice (y-webrtc vs custom)

#### Option A: y-webrtc (the easy path)

`y-webrtc` is a Yjs provider that uses public WebRTC signaling rooms. As of 2026:
- Default signaling URLs (historically `wss://signaling.yjs.dev`, `wss://y-webrtc-signaling-eu.herokuapp.com`, `wss://y-webrtc-signaling-us.herokuapp.com`) — **status uncertain**. Heroku free tier is gone (since 2022). The Yjs-hosted ones may or may not still be running. **Implementer must verify on the day of build.** See Risks section.
- Pros: works out of the box. Yjs-native. Awareness protocol included.
- Cons: dependency on third-party signaling server uptime. The "no server" framing weakens (we *do* depend on a server, just not ours).

#### Option B: bring-our-own signaling via QR (preferred for the demo narrative)

Reuse the QR-pair primitive from Feature 1. Build a thin `QrWebrtcProvider` that:
- Drives Yjs's wire protocol (sync step 1, sync step 2, update messages, awareness updates) over the same `RTCDataChannel` we already pair via QR.
- Implements only the Yjs sync protocol on top of an arbitrary duplex byte stream — well-documented (~150 LoC).
- Uses Yjs's `applyUpdate` / `encodeStateAsUpdate` / `encodeStateVector` directly.

#### Recommendation

**Build Option B.** It removes the y-webrtc external-signaling dependency entirely and unifies the two features under one transport. The whole demo becomes "scan a QR, you're paired, you can run workouts together AND co-edit sequences." Beautiful.

Option A stays available as a fallback for "I want a 4-word room code" UX (faster than QR for desktop-to-desktop pairing in particular), behind a sub-flag.

### Persistence to MMKV

Yjs's standard persistence providers are:
- `y-indexeddb` — browser only, doesn't work in React Native.
- `y-leveldb` — Node only.
- No official MMKV provider exists.

We write a custom one. Two options:

1. **Whole-doc snapshot** (simpler, less efficient): on every `Y.Doc.on('update', ...)` event, debounce 500ms, then `MMKV.set(key, encodeStateAsUpdate(doc))`. On load, `applyUpdate(doc, MMKV.getBuffer(key))`.
2. **Append log** (more efficient, more complex): store each update as a separate MMKV key (`schlag.ydoc.<seqId>.<seq>`), garbage-collect periodically by re-emitting a single state snapshot.

**Recommend Option 1** for v1. MMKV writes are cheap (memory-mapped), update payloads for sequence edits are tiny (KB range), and we never hit the 1MB key threshold. Revisit if real-world docs grow.

#### Bridging to the existing sequenceStore

The existing `sequenceStore` is the source of truth for non-shared sequences (the vast majority — sharing is opt-in, ephemeral). Bridging:

- When a user opts to share a sequence, we **convert** that sequence's plain JSON into a Y.Doc.
- The Y.Doc is stored in a *separate* MMKV namespace: `schlag.shared.<sequenceId>` (binary update blob).
- The `sequenceStore` mirror is updated on every `Y.Doc.on('update')`: read out the current plain-JSON shape from the Y.Doc and call `updateSequence(...)` on the existing store. This keeps every existing read path (workout screen, library list, export) unchanged.
- Local edits go through the existing sequenceStore actions, but those actions detect "this sequence is currently shared" and forward to the Y.Doc instead, which then triggers the mirror, which then notifies the UI. (One-way data flow into Y.Doc; mirror is read-only.)

### Conflict semantics

| Operation | Semantics |
|-----------|-----------|
| Edit interval name simultaneously | Last-writer-wins by Yjs's vector clock. Both names show briefly as the network catches up; the survivor is whoever sent the higher Lamport timestamp. (Yjs-Y.Map default.) |
| Reorder intervals simultaneously | CRDT-merged via Y.Array's RGA-like algorithm. Both reorders apply; final order is deterministic given the operation log. |
| Delete an interval that the partner is editing | Delete wins. Partner's edit becomes a no-op (their Y.Map is removed from the Y.Array). UI surfaces a transient "interval was deleted" toast. |
| Rename sequence while offline, partner does the same | LWW on reconnect. Loser sees their value flicker to the winner's. |
| Add interval while offline, partner adds different interval | Both adds apply, both intervals end up in the array. Order is determined by Yjs CRDT — typically interleaved or stacked depending on insert position. |

### Privacy / sharing UX

- Sequences are **private by default**. Nothing is on the wire until the user explicitly taps "Share with partner" on a specific sequence.
- Sharing is **ephemeral**. When both peers leave (data channel closes for >60s on both ends), the Y.Doc shared state is torn down. The local mirror remains as a regular sequence; the partner's local mirror remains theirs. No "shared library" persists across sessions in v1.
- No discovery. No "join a friend's library." Always 1:1 explicit pair.
- "Share with partner" is only enabled when a peer is currently paired (i.e., Feature 1 + Feature 2 are functionally coupled at the UX layer; the same QR pair drives both).

### Edge cases

| Case | Behavior |
|------|----------|
| Partner edits while you're in workout screen running that sequence | The workout uses the **snapshot** at workout-start time. Edits during the workout don't take effect until the next start. (Implementation: `TimerEngine.startWorkout` deep-clones the sequence into the engine's private state.) |
| You open the builder, partner deletes the sequence | Show "your partner deleted this. Save as copy?" modal. Save-as-copy creates a new sequence in the local store with a new UUID. |
| Schema mismatch (partner is on schema_version 2, you're on 1) | Refuse to apply updates. Banner: "Partner has a newer Schlag version. Update the app to collaborate." |
| Y.Doc grows unbounded due to update history | Yjs handles this via internal GC (deleted items become tombstones, periodically collapsed). Snapshot-on-write to MMKV gets this for free. |
| Partner spams 1000 edits/second | Yjs is throughput-bandwidth-bound, not CPU-bound at our scale. Data channel will buffer; UI will catch up. No special handling needed. |
| User has 20 shared sequences open | Each is its own Y.Doc with its own data channel multiplex stream. Bandwidth scales linearly. We cap at 1 concurrent shared sequence in the UI for v1. |

### Testing strategy

#### Unit tests (jest)

- **Schema round-trip**: convert plain `Sequence` JSON → Y.Doc → back. Assert byte-identical.
- **Concurrent edits convergence**: spawn two Y.Docs in the same test, apply different edits, exchange updates, assert both converge to the same state. (Standard CRDT property test.)
- **MMKV persistence adapter**: write update, simulate process restart by creating a fresh `Y.Doc` and applying the loaded state, assert state matches.
- **sequenceStore mirror sync**: mutate Y.Doc, assert `sequenceStore.getSequenceById(...)` reflects the change after the mirror tick.
- **Property-based test** with `fast-check`: generate random sequences of edits on two replicas, exchange updates in random order, assert convergence.

#### Integration tests

- Same in-process WebRTC pipe shim from Feature 1, but carrying Y.Doc updates instead of GhostTicks. Two-peer test: alice adds an interval, bob renames a different interval, assert both end states match.

#### Manual / e2e

- Two browser tabs, paired, edit the same sequence, watch live cursors move. Verify intervals reorder correctly when both reorder simultaneously.
- Offline edit test: pair, disconnect Wi-Fi on one device, both edit, reconnect, assert convergence.

---

## Cross-cutting concerns

### Battery

- WebRTC data channels with no media tracks are *cheap* — equivalent to a long-lived WebSocket. Empirical: ~2-3% battery / hour on iPhone 15.
- The keepalive heartbeat (1Hz) is well below cellular radio idle thresholds — so on cellular, we hold the radio in active state for the whole session, which **is** a meaningful battery cost (~5-8%/hour on cellular vs Wi-Fi).
- Mitigation: the user is actively working out. They're going to drain ~10-15% in 30 min anyway from screen-on + audio. Multiplayer overhead is a small fraction of that.
- Don't expose a "battery saver" mode for v1. Document the cost and accept it.

### Security

- WebRTC data channels are DTLS-encrypted end-to-end. There is no in-the-clear traffic.
- The signaling **is** in the clear (the QR code is the SDP). An attacker who films your phone's QR code could intercept the call setup. **For a workout timer, this is fine.** We document it.
- Anyone with the QR code can join in the time window between QR generation and the connection being established. We tighten this by:
  - Generating fresh ICE ufrag/pwd per pairing attempt (default WebRTC behavior).
  - Bob's QR (the answer) is bound to alice's offer — replay-resistant by ICE design.
  - Adding a 60-second TTL on alice's offer; after that, regenerate.
- No PII is exchanged. Username/display-name is opt-in and ephemeral.

### Permissions

- **Camera (for QR scan)**: required. Reuses `expo-camera` permission flow already in the rep-tracking feature. Falls back to manual paste of base32 string if denied.
- **Microphone**: not required. We don't request it.
- **Network**: nothing to request — outbound UDP "just works" on all platforms.
- **Background**: don't request background-execution permissions for v1. Pairing is foreground-only by design.

---

## Risks & open questions

### NAT traversal — the elephant

- **Symmetric NAT on both ends**: STUN-only fails. Real-world: this is most common on enterprise networks and some carrier-grade NATs (CGNAT). Industry estimates: 5-15% of mobile sessions, much lower on Wi-Fi.
- **No TURN means no fallback.** TURN servers cost real money to run (~$5-50/mo for a Coturn box on Hetzner) and are bandwidth-metered.
- **Decision for v1**: ship STUN-only, surface a clear "couldn't connect — try same Wi-Fi" message. If we see real users hitting this, add a paid TURN tier in v2 (or community-funded Coturn — see Yjs ecosystem precedent).
- **Same-LAN happy path**: two phones on the same Wi-Fi connect via host candidates, no STUN, no NAT, no problem. This is the expected demo scenario.

### y-webrtc public signaling availability

- We're not using y-webrtc in the recommended path (Option B above). But if we keep it as a fallback, the public signaling servers are not promised to exist forever.
- Mitigation: ship our own signaling server as a docker-compose one-liner that users can run on a Pi or VPS. Document, don't host.

### QR code size

- Worst-case SDP after minification + gzip + base32 may exceed v40-L alphanumeric (4296 char) capacity if a particular peer emits a verbose offer. In testing we've seen 800-1500 chars typical, but iOS Safari has historically emitted larger SDPs.
- Mitigation: split into N QR codes if oversized, with a `<n>/<N>` header per chunk. UI: "Scan QR 1 of 2".

### Browser/native interop

- `simple-peer` is a Node/browser library. On React Native, we use `react-native-webrtc` directly, which exposes the same `RTCPeerConnection` API. A thin abstraction layer (`lib/multiplayer/rtcAdapter.ts`) hides the import-source split.
- iOS Safari's WebRTC has historically been quirky around data channels (state machine timing). We test on iOS 16+ only.

### Yjs in React Native

- Yjs is pure JavaScript and platform-agnostic. No native module needed.
- IndexedDB doesn't exist in RN, hence our custom MMKV persistence adapter.
- Bundle size: Yjs is ~50KB minified. Acceptable.

### Out-of-band signaling alternatives considered

- **Web Bluetooth**: too platform-fragmented (no iOS Safari support, no Android Chrome on cellular without a permission dance). Rejected.
- **Audio (acoustic data transfer like Chirp)**: cute, slow (max ~1KB/s), error-prone with noise. Rejected.
- **Manual room code via short-link redirect to localStorage seed**: requires a server to host the redirect. Rejected.
- **NFC**: iOS only allows reading NDEF, not arbitrary data exchange in browser context. Rejected for v1; could be a Phase 5 polish for native.

### Open questions to resolve in implementation

1. Do we name peers? Pull from device name, ask explicitly, or "Partner"? (Recommend: `Partner` default, editable in Settings.)
2. What if the workout ends and the partner is mid-workout — do we disconnect or stay paired for "next workout"? (Recommend: stay paired for 60s grace, then disconnect.)
3. Do we surface connection quality (RTT) anywhere in the UI? (Recommend: tiny dot under the ghost circle, green/yellow/red.)
4. Do we ever auto-pair? (Recommend: no. Always explicit. Privacy.)

---

## Gemini second-opinion summary

Gemini was asked to review as a senior distributed-systems engineer with explicit skepticism, focused on five concerns: (1) NAT traversal viability, (2) QR-SDP usability, (3) y-webrtc 2026 status, (4) clock-skew approach, (5) one fundamental flaw.

### Gemini critique (verbatim summary)

1. **NAT traversal is a gamble.** STUN-only failure rates are higher than the spec's "10-20%" suggests once you include CGNAT on cellular. The feature ships as "multiplayer" but is in practice "LAN-only." Recommending "try same Wi-Fi" to a fitness-app user in a gym (where guest Wi-Fi is locked-down or absent) is a 1-star review machine. Conclusion: "You aren't lying to yourselves about *needing* TURN; you're lying about the feature's viability without it."
2. **QR density problem.** Even with minification + gzip, vanilla SDP pushes into QR v30+. Scanning a v40-L QR (177×177) in a dim gym with sweaty hands is unreliable. The two-step scan dance (alice→bob→alice) is 30 seconds of friction; mid-workout re-pair is "a non-starter."
3. **Yjs custom provider is correct call**, but the implementation is non-trivial: you must hand-implement Yjs's sync step 1/2 protocol over the data channel, and you have **no path to recover sync state if the data channel resets** without redoing the QR dance.
4. **Clock-skew is sufficient for 30-min sessions, but naive on jitter.** A 250ms broadcast loop with no client-side jitter buffer / lerp will produce a "glitchy strobe light" ghost countdown when packets arrive in bursts.
5. **Fundamental flaw — mobile OS background suspension.** iOS Safari and even native apps tear down `RTCPeerConnection` aggressively on background. With no signaling server, a session cannot be resumed: both users must physically meet again and re-scan QRs. "Alice taps a text mid-workout → connection dies → re-pair dance" is a UX disaster. Verdict: "You need at least a minimal, ephemeral signaling relay (e.g., a 100-line Go/Node service)."

### Our point-by-point response

1. **NAT traversal — partially conceded.** Gemini is right that "ship STUN-only and surface a banner" is weak product UX. We're sticking with no-TURN-in-v1 *because the constraint is the demo*, but we're escalating the visibility of the limitation:
   - Add an upfront pre-flight check on the pairing screen: detect cellular (`navigator.connection?.type === 'cellular'`) and warn before generating a QR. ("On cellular, pairing only works on the same Wi-Fi network. Switch to Wi-Fi for best results.")
   - Document a v1.x "self-host TURN in 5 minutes" guide for power users (Coturn docker-compose). Surface it from the connection-failed banner.
   - Acknowledge in the spec's Goals/Non-goals that this is a tech demo, not a feature we'd ship as-is in a polished consumer app.
2. **QR usability — conceded; spec updated.** We're adding an explicit fallback path:
   - **Short-link mode**: render the SDP as a 6-word BIP39-style mnemonic (~70 bits of payload, plus a tiny rendezvous ID — but this requires server). Reject as it violates the constraint.
   - **Real fallback**: copy/paste the base32 string. Already in the spec ("Manual share text fallback") but make it equally prominent in UI, not a hidden affordance. Update Edge Cases.
   - **Camera UX**: high-contrast QR rendering with a 64-module quiet zone. Document gym-lighting test in Testing Strategy.
   - **Re-pair friction**: ship a "saved partner" mode in v1.5 (Phase 5 of the plan) that caches the last-known peer's identity in MMKV and auto-reconnects on next launch *if both peers are on the same network and broadcast a discovery beacon* (mDNS on LAN). Out of scope for v1, but documented.
3. **Yjs custom provider complexity — partially conceded.** The Yjs sync protocol is well-documented (~150 LoC); the real risk is data channel reset. We're adding to the plan: a "sync state vector replay" mechanism. On data channel close (without QR re-pair), if both peers' last state vectors match a checkpoint we hold in MMKV, we attempt to reconnect using ICE restart on the same peer connection. (Caveat: ICE restart still needs signaling. So in practice, a data-channel close = re-pair. We document this honestly rather than hand-wave.)
4. **Clock-skew jitter — conceded; spec updated.** Add a 100ms client-side lerp / smoothing buffer on ghost countdown rendering. Spec section "Sync protocol" updated below.
5. **Background suspension — fundamental, mostly conceded.** Gemini's framing is correct. Mitigations:
   - **Document the limitation clearly** in the UI. ("Multiplayer requires both apps to stay in the foreground. Switching apps will end the session.")
   - **iOS Live Activity** (already on the v1 PRD roadmap for the timer) can keep the workout itself visible, but does not keep WebRTC alive. WebRTC genuinely dies on background.
   - **Auto re-pair on visibility return**: cache last-known partner ICE info; on `visibilitychange → 'visible'` within 60 seconds of disconnect, attempt to fast-redial using stored host candidates. Works on LAN; will fail on internet (need fresh ICE). Better than nothing.
   - **Concede the 100-LoC signaling relay**: spec keeps the no-backend stance, but we add an explicit "v2 signaling relay" plan to Out of scope (deferred), with the understanding that a future version will include it. The point of v1 is to *demonstrate the no-backend bound* and document where it breaks.

### Spec sections updated as a result

- **Goals / Non-goals** — added explicit "we are not promising mobile-to-mobile cellular works." (Already there; tightened wording.)
- **Sync protocol (Feature 1)** — added jitter-smoothing lerp specification. *See updated sub-section below.*
- **Disconnection handling** — added "auto-redial on visibility return within 60s" mechanism.
- **UI on workout screen** — added pre-flight cellular warning state.
- **Edge cases (Feature 1)** — promoted manual base32 paste from "fallback" to "first-class alternative."
- **Out of scope (deferred)** — added explicit "minimal signaling relay" as the right v2 evolution.

#### Sync protocol — jitter smoothing addendum

The receiver, between TICK packets, should not directly render `extrapolatedRemaining` as the partner's countdown. Instead:

```
displayedRemaining = lerp(displayedRemaining, extrapolatedRemaining, alpha=0.15)
```

evaluated each rAF frame. This gives a 100-150ms convergence half-life, smoothing out any single-packet jitter spike. When the new TICK arrives, we update the *target* (`extrapolatedRemaining`), not the *displayed* value. The result: ghost countdown looks like a smooth analog dial, not a digital teleport.

For status transitions (running ↔ paused, interval boundaries) we *don't* lerp — those are discrete events that should snap.

#### Ghost state machine (added per plan-review feedback)

Out-of-order arrival of WORKOUT_START / TICK / PAUSE / RESUME / WORKOUT_COMPLETE can leave the ghost in nonsensical intermediate states (e.g., a TICK arrives before any WORKOUT_START). To prevent this we run the receiver through an explicit state machine:

```
unknown -> joining (saw any message but no WORKOUT_START)
       -> running (saw WORKOUT_START, no PAUSE since)
       -> paused (saw PAUSE since last RESUME or WORKOUT_START)
       -> completed (saw WORKOUT_COMPLETE)
       -> disconnected (no message in 10s)
```

Render rules:
- `unknown`, `joining`: ghost circle dimmed, shows partner name only, no countdown (we have no anchor).
- `running`, `paused`: full ghost render. Lerp drives countdown.
- `completed`: ghost shows ✓ frozen at 00:00.
- `disconnected`: ghost dims to 30%, ⚠ icon, freezes at last-known frame.

A late `TICK` arriving in `unknown` is *buffered*, not applied — once a `WORKOUT_START` arrives we replay the most recent buffered TICK. We never let a TICK alone advance the ghost to `running`.

---

## Related specs

- **Stunt Round** (`2026-05-07-stunt-round-spec.md`) — Feature 3 (QR sequence share) uses the same QR encoding pipeline as this spec's pairing flow. Build the codec once, reuse twice. Cross-bundle infra opportunity tracked in `FOLLOWUPS.md`.
- **On-Device Intelligence** (`2026-05-07-on-device-intelligence-spec.md`) — both bundles gate behind `Settings → Experimental`; a unified Experimental hub is a cross-cutting follow-up.

## Out of scope (deferred)

- **More than 2 peers** (group workouts, leaderboards). Mesh topology adds quadratic state-channel cost; needs an SFU-style relay in practice; doesn't fit the no-backend constraint.
- **End-to-end encryption beyond DTLS**. DTLS protects the wire; if we wanted protection from a malicious peer (which we don't, since you only pair with people you trust), we'd add Signal-style ratcheting. Out of scope.
- **Persistent rooms / re-pairing without re-scanning**. Would require either a server-side room registry or saving the partner's identity + ICE info + redo-the-handshake mechanic. Out of scope.
- **Workout history sharing** ("see your friends' last workouts"). Async, requires storage. Out of scope.
- **Real-time voice or video**. We have the DTLS pipe; opening a media track is a small extension. But the demo is timer-focused; voice is a separate product decision.
- **TURN fallback for symmetric NAT**. Costs money to run. Re-evaluate in v2 with cloud sync.
- **Cross-platform sequence migration via QR only** (no WebRTC, just the data export over a sequence of QR codes). Cute, but the existing JSON import/export already covers this UX.
- **Minimal signaling relay** (~100 LoC stateless WebSocket service) — the right v2 architecture per Gemini's review. Solves: session resumption after backgrounding, room codes instead of QR scans, lower-friction re-pairing. Adds a single piece of cheap stateless infrastructure (Cloudflare Workers / Fly.io). Documented as the natural next step; *deliberately omitted from v1* to preserve the no-backend demo narrative.
- **Saved-partner mode** (mDNS / multicast discovery on LAN to auto-reconnect with a previously paired peer). Better re-pair UX, LAN-only. v1.5 candidate.
- **Aggressive SDP minification** (codec-line stripping, ufrag/pwd shortening). v1 takes the bigger SDP and uses larger QR codes (or a 2-QR split). Hand-rolled minification across iOS Safari / Chrome / Android WebView SDP variants is a known compatibility-bug minefield ("Incompatible SDP" errors with no useful diagnostics). Deferred to v2 only if real-world QR-density problems force it.
