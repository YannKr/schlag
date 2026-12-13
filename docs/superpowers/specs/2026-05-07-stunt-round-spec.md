# Stunt Round — Spec

**Status**: Drafted, not yet implemented
**Date**: 2026-05-07
**Author**: spec written by Claude Opus 4.7, second opinion by Gemini

---

## Summary

Three small, weekend-shippable tech-demo features for Schlag that each carry
disproportionate "huh, didn't expect that" delight per line of code. Bundled
under one spec because they share a vibe (small, surprising) but they share
zero code. Each feature is independently shippable behind its own toggle.

1. **Animated SVG favicon timer (web)** — when a workout is running, the
   browser-tab favicon shows the current interval's remaining seconds tinted
   with the active interval color. Glanceable from a tab strip across other
   open tabs. ~50 LOC.
2. **Stealth-gym haptic-only mode** — full workout runnable face-down, audio
   off, headphones off. All cues are vibration patterns. Inspired by Morse
   timing. ~150 LOC plus optional native bridge.
3. **QR-code workout broadcasts** — print a QR on a gym whiteboard or paste
   into a chat; anyone with Schlag scans it and the sequence loads, no
   internet needed. ~200 LOC.

## Goals / Non-goals

### Goals
- Three independently shippable features. Each gates behind a Settings toggle
  in **Settings → Experimental** so they can ship/unship independently.
- Zero coupling between the three features. No shared module is required.
- Web-first where it makes sense (favicon, QR scan target page); native + web
  where the platform supports it (haptics, QR generation).
- Reuse existing flows: QR decoding hands off to the existing JSON import
  flow; haptic mode reuses `getAudioCuesToFire()` cue pipeline.

### Non-goals (explicit)
- **If any one feature balloons in scope, it gets carved out of this spec.**
  The bundle thesis is "weekend stunt round." If QR sharing turns into "build
  a server-side image-cache CDN," it gets its own ticket.
- No iOS CoreHaptics native bridge in v1. JS-only `Vibration` + `expo-haptics`
  is enough to ship Phase 3. CoreHaptics is Phase 4 (optional).
- No QR decoding via in-app camera in v1. The decode path is "user scans QR
  with their phone's native camera, the OS opens the deep link, Schlag
  handles it." This avoids pulling in a vision library.
- No multi-sequence QR (each QR encodes exactly one sequence).
- No localization beyond English.

## Architecture overview

Three independent features, no shared modules required:

| Feature           | Lives in                          | New deps                              |
|-------------------|-----------------------------------|---------------------------------------|
| Favicon timer     | `lib/web/faviconTimer.ts`, hook in `app/workout/[id].tsx` | None (uses `<canvas>`) |
| Stealth haptic    | `lib/haptics/hapticEngine.ts`, settings toggle | none new in Phase 3 (uses `expo-haptics` + RN `Vibration`) |
| QR sequence share | `lib/sharing/qrShare.ts`, button in builder | `qrcode-svg` (gen, ~10KB), `fflate` (gzip, ~25KB) |

All three plug into existing systems:
- Favicon timer reads the same `tickData` that `document.title` already reads.
- Haptic engine becomes a sibling to `audioEngine` and is invoked from the same
  `getAudioCuesToFire()` pipeline.
- QR share serializes a single `Sequence` object using the same shape as
  `exportSequences()` in `stores/sequenceStore.ts`, and decoding routes
  through the same `importSequences()` reducer.

---

## Feature 1 — Favicon timer

When a workout is running and the user has tabbed away, the browser-tab
favicon visibly ticks down second by second. The favicon background is the
active interval's color (so a row of tabs reveals at a glance "I'm in the red
zone, 7s left").

When the workout is not running, the favicon reverts to the static brand
favicon (`./assets/favicon.png`).

`document.title` already shows `0:23 – Push-ups | Schlag` while running and
restores to `Schlag` on unmount (verified at `app/workout/[id].tsx:607-621`).
We piggyback on the same lifecycle.

### Implementation sketch

New file `lib/web/faviconTimer.ts`:

```ts
// Render a 32x32 PNG at runtime via canvas, swap the <link rel="icon"> href.
// Cache the brand favicon's original href on first call so we can restore.

let originalHref: string | null = null;

function getOrCreateFaviconLink(): HTMLLinkElement {
  let link = document.querySelector<HTMLLinkElement>("link[rel*='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  if (originalHref === null) originalHref = link.href;
  return link;
}

export function paintFavicon(seconds: number, hexColor: string): void {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 32;
  const ctx = c.getContext('2d')!;
  // Filled circle background
  ctx.fillStyle = hexColor;
  ctx.beginPath();
  ctx.arc(16, 16, 15, 0, Math.PI * 2);
  ctx.fill();
  // Seconds text
  ctx.fillStyle = pickContrastingInk(hexColor);  // white or near-black
  ctx.font = 'bold 18px -apple-system, "Inter", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(seconds), 16, 17);

  getOrCreateFaviconLink().href = c.toDataURL('image/png');
}

export function resetFavicon(): void {
  const link = getOrCreateFaviconLink();
  if (originalHref) link.href = originalHref;
}
```

Hook `useFaviconTimer(tickData)` in `app/workout/[id].tsx`:

```ts
useEffect(() => {
  if (Platform.OS !== 'web' || !tickData) return;
  const isLive = tickData.status === 'running' || tickData.status === 'paused';
  if (!isLive) {
    resetFavicon();
    return;
  }
  const secs = Math.ceil(tickData.remainingMs / 1000);
  paintFavicon(secs, tickData.currentInterval.color);
  return () => resetFavicon();
}, [tickData?.formattedTime, tickData?.currentInterval.color, tickData?.status]);
```

The dependency on `formattedTime` (a `mm:ss` string) instead of `remainingMs`
ensures we only repaint once per second-boundary change, not on every rAF
tick.

### Update cadence + perf

- Repaint occurs at most once per second (driven by the integer second
  boundary in `formattedTime`).
- Each repaint is a 32×32 canvas operation: <1ms on any laptop.
- `toDataURL` produces a data URL ~1.5KB; setting `link.href` triggers no
  network request — the browser parses the data URL directly.
- Tab strip in Chrome refreshes the favicon visually within 1 frame on macOS
  and Windows.

### Edge cases

- **Safari**: Safari historically had bugs with dynamic favicon swaps. As of
  Safari 17 (macOS Sonoma) the data-URL favicon swap works reliably in the
  tab bar but does not animate in pinned tabs (which use the SVG mask icon
  declared via `<link rel="mask-icon">`, if present — Schlag does not declare
  one, so this is moot).
- **Firefox**: Works. Has worked since circa 2018.
- **Tab discard / page freeze**: When Chrome and Safari background a tab,
  rAF and `setInterval` are aggressively throttled (often to one tick every
  30+ seconds to save power). The favicon will not literally tick every
  second from a backgrounded tab — it will catch up when refocused or when
  the throttler wakes the tab. Per Gemini's review: this is a feature, not
  a bug — the at-a-glance value when *briefly* tabbing-away (the common
  case) is preserved. Do not market this as "second-perfect background
  accuracy."
- **Multiple tabs**: Each tab manages its own favicon independently. If a
  user opens two workout tabs, both favicons tick. Not a bug.
- **Pause state**: When paused, the favicon shows a frozen number, same color.
  Optionally darken the color by 20% to visually distinguish. (v1: keep
  identical color to keep the code small.)
- **Color contrast**: The 12-interval palette includes Off-White `#E2E8F0`
  which fails WCAG with white text. Use the existing `pickContrastingInk()`
  helper that already exists in `constants/colors.ts` (verify path during
  implementation; if absent, add a tiny YIQ check).
- **Light mode browsers / dark mode browsers**: The data-URL PNG looks the
  same in both, but the surrounding tab background differs. Saturated
  interval colors render fine in both.
- **`Platform.OS !== 'web'` guard**: All canvas/DOM access is gated. On
  native, the hook is a no-op.

### Testing strategy

- **Unit (jest)**: Render seconds 0–99, color `#E63946`, snapshot the
  data-URL prefix length & ensure it starts with `data:image/png;base64,`.
- **Playwright e2e**: Start a workout in headless Chrome; assert that
  `document.querySelector("link[rel='icon']").href` starts with
  `data:image/png;base64,` after 2 seconds. Stop the workout; assert href
  reverts to the original `assets/favicon.png` URL.
- **Manual**: Open four tabs, start workout, check that the tab strip shows
  the colored countdown badge.

---

## Feature 2 — Stealth haptic mode

Inspired by Morse-code timing. The entire workout becomes feel-only: phone
in pocket, screen face-down, headphones off.

The user enables **Stealth Mode** in **Settings → Experimental**. When on:
- All audio is muted (overrides per-sequence audio config).
- Screen wake lock is released; we expect the screen to go dark.
- All cues fire as vibration patterns instead of tones.
- Speech (TTS) is suppressed.

The Settings toggle is a single global switch (not per-sequence) to match the
"weekend feature" scope. Per-sequence stealth can be added later.

### Pattern catalogue

Patterns are plain `number[]` arrays in milliseconds, alternating `[wait,
vibrate, wait, vibrate, ...]`. The first value is wait-before-first-pulse;
many platforms accept a leading `0` to start immediately.

| Cue                | Pattern (ms)                    | Mnemonic                | Approx. total |
|--------------------|---------------------------------|-------------------------|---------------|
| `intervalStart`    | `[0, 60, 80, 200]`              | dot–DASH (Morse "A" lite) | 340 ms        |
| `countdown3`       | `[0, 40]`                       | tap                     | 40 ms         |
| `countdown2`       | `[0, 60]`                       | tap (firmer)            | 60 ms         |
| `countdown1`       | `[0, 90]`                       | tap (firmest)           | 90 ms         |
| `intervalEnd`      | `[0, 250]`                      | one long buzz           | 250 ms        |
| `workoutComplete`  | `[0, 200, 100, 60, 100, 200, 100, 60, 100, 200]` | long-short-long-short-long flourish | 1080 ms |
| `pauseClick`       | `[0, 30, 50, 30]`               | double-tap              | 110 ms        |
| `halfway`          | `[0, 80]`                       | one medium pulse        | 80 ms         |

Note on amplitude: only Android (API 26+ via `VibrationEffect.createWaveform`
with amplitudes) and iOS CoreHaptics support amplitude variation. The
RN-cross-platform `Vibration.vibrate(pattern)` API only encodes timing.
For Phase 3 we accept the constraint and rely on duration to convey
emphasis (longer = stronger). Phase 4 introduces amplitude on supported
devices via a native bridge.

### Per-platform implementation matrix

| Platform     | API used                                                  | Pattern support  | Amplitude | Notes                                  |
|--------------|-----------------------------------------------------------|------------------|-----------|----------------------------------------|
| iOS (RN)     | `Vibration.vibrate(pattern)` from `react-native`          | Single pulse only — iOS reduces patterns to one ~400ms vibration | No | iOS limitation. CoreHaptics needed for true patterns. |
| iOS (Phase 4)| Native bridge using `CHHapticEngine` via Expo Modules API | Full waveform    | Yes       | ~2–3 days. Worth it for "stealth feels like Morse." |
| Android      | `Vibration.vibrate(pattern)`                              | Full pattern     | API 26+   | Works reliably on all modern Android. |
| Android (impulse)| `expo-haptics` `impactAsync(Heavy)` for single pulses | n/a              | Yes (preset) | Used for `countdownN` cues for snappier feel. |
| Web (Chrome Android, Edge, Firefox Android, Samsung Internet) | `navigator.vibrate(pattern)` | Full pattern     | No | Works.                                 |
| Web (Safari, Safari iOS, Chrome iOS) | `navigator.vibrate` not implemented | Not supported | n/a | Detect & show "Stealth mode requires Android" notice. |
| Web (desktop)| Vibration API generally absent on desktop OSes            | No-op            | n/a       | Stealth mode toggles still mute audio + suppress wake lock. Document. |

Implementation lives in `lib/haptics/hapticEngine.ts` and dispatches based on
`Platform.OS`. Web detection: `typeof navigator !== 'undefined' &&
typeof navigator.vibrate === 'function'`.

```ts
// lib/haptics/hapticEngine.ts (sketch)
import { Platform, Vibration } from 'react-native';
import * as Haptics from 'expo-haptics';
import type { ToneName } from '@/types';

const PATTERNS: Record<ToneName, number[]> = { /* table above */ };

export class HapticEngine {
  fire(cue: ToneName): void {
    const pattern = PATTERNS[cue];
    if (!pattern) return;

    if (Platform.OS === 'web') {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
      return;
    }

    if (Platform.OS === 'android') {
      Vibration.vibrate(pattern);
      return;
    }

    // iOS: pattern compresses to one buzz. Use expo-haptics for distinct feels.
    if (Platform.OS === 'ios') {
      switch (cue) {
        case 'intervalStart':   Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); break;
        case 'countdown3':      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);  break;
        case 'countdown2':      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); break;
        case 'countdown1':      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);  break;
        case 'intervalEnd':     Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); break;
        case 'workoutComplete': Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); break;
        case 'pauseClick':      Haptics.selectionAsync(); break;
        case 'halfway':         Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); break;
      }
    }
  }
}
```

### Settings UX

A single row in `Settings → Experimental`:

```
[ Stealth Mode (haptics-only)              ◯ Off ]
   No sound. Vibration cues only. Best in pockets.
```

When toggled on:
1. `settings.stealthModeEnabled = true` is persisted.
2. `audioEngine` short-circuits all `playTone` calls (return early).
3. `speechEngine.stop()` and the `speakNextInterval` calls become no-ops.
4. `keepScreenAwake` is implicitly forced false for the workout (the user
   wants the screen off). The user's saved `keepScreenAwake` setting is
   preserved and restored when stealth turns off.
5. `hapticEngine.fire(cue)` is called wherever `audioEngine.playXxx()` is
   currently called from `useTimerLoop`.

### Edge cases

- **Haptics not supported (web Safari, web desktop)**: Toggle still works
  visibly; engine no-ops. Show an inline warning under the toggle: "Your
  browser does not support vibration. Stealth Mode will mute audio only."
- **Phone in DND / focus mode**: Vibration still fires (iOS CoreHaptics and
  Android `VIBRATOR_SERVICE` ignore DND for app-triggered haptics).
- **Phone face-down**: Many Android phones disable proximity wake but allow
  vibration. Test on Pixel + Samsung; document.
- **Phone in pocket**: This is the target use case. Stronger pulses
  (workoutComplete) should be feelable through 1 layer of fabric. Test.
- **Apple Watch wrist haptics**: Out of scope. Tracked separately in the
  forward-looking sensor-fusion spec.
- **Background tab (web)**: `navigator.vibrate` may be throttled or ignored
  in inactive tabs. Stealth mode is most useful with the workout tab as the
  active tab anyway.
- **Battery**: Vibration draws meaningful current. A 30-minute HIIT with
  ~200 cues is fine. A 4-hour endurance session with stealth on may notice.
  Not a v1 problem.
- **Permission**: No special permissions required on either platform.
- **Concurrency with audio**: When stealth toggles off mid-workout, audio
  re-engages on the next cue. We do not retroactively replay missed cues.
  Document.

### Testing strategy

- **Unit (jest)**: Mock `Platform.OS`, mock `react-native`'s `Vibration`,
  call `HapticEngine.fire(cue)` for every cue, assert
  `Vibration.vibrate(expectedPattern)` was called.
- **Web jest**: Mock `navigator.vibrate`, assert calls.
- **Manual checklist** (live phone):
  1. Toggle Stealth Mode on. Audio settings show as overridden.
  2. Start a 3-interval workout (5s / 5s / 5s, no rest).
  3. Place phone face-down.
  4. Confirm: start buzz, three countdown taps, end buzz, repeat ×3,
     workout-complete flourish.
  5. Pause via on-screen button. Confirm double-tap pause-click haptic.
  6. Toggle stealth off. Audio resumes on next cue.

---

## Feature 3 — QR sequence share

Share a single Schlag sequence as a QR code. Use cases:
- Coach prints the day's WOD on the gym whiteboard.
- Friend pastes a QR screenshot in Discord; everyone scans, everyone runs the
  same workout.
- Print on a paper card stuck in your gym bag with the sequence saved offline.

No internet required at scan time on either side.

### Encoding scheme + payload size budget

Pipeline:

```
Sequence object  →  toCompactSchema  →  JSON.stringify  →  fflate.gzipSync
                →  base64url  →  embed in URL fragment  →  qrcode-svg renders
```

**Schema minification (v1 wire format)** — apply *before* gzip, because
shorter keys gzip even better than verbose keys:

```ts
// Wire schema for QR payloads. NOT the same as the in-memory Sequence shape.
// Defaults are stripped on encode, regenerated on decode.
type WireSeq = {
  v: 1;                      // schema version — REQUIRED, future-proofing
  n: string;                 // name
  d?: string;                // description (omitted if empty)
  r?: number;                // repeat_count (omitted if 1; 0 = infinite)
  rs?: number;               // rest_between_sets_seconds (omitted if 0)
  aa?: 0 | 1;                // auto_advance (omitted if 1=true, the default)
  iv: Array<{                // intervals
    n: string;               // name
    s: number;               // duration_seconds
    c: string;               // color hex (3-char #RGB form when possible)
    nt?: string;             // note (omitted if empty)
  }>;
  ac?: { hw?: 0|1; an?: 0|1 }; // audio_config — only set non-default keys
};
```

The `v: 1` field is **mandatory** and **must be checked on decode**.
Future schema changes get `v: 2`, `v: 3`, etc. Old apps must reject newer
versions cleanly with "This QR was made by a newer version of Schlag."
Per Gemini's review: shipping QR codes without a version field would brick
every printed gym whiteboard the first time we evolve the schema.

The encoder strips `id`, `last_used_at`, `created_at`, `updated_at`, and the
top-level audio_config defaults — the importer regenerates IDs and
timestamps anyway.

Why each step:
- **JSON**: matches existing export format; reuses validation in
  `importSequences()`.
- **gzip (fflate)**: fflate is 25KB, smaller than pako (47KB), MIT-licensed,
  works in RN (no Buffer dep).
- **base64url**: URL-safe variant (`+` → `-`, `/` → `_`, no `=`). Standard
  trick.
- **URL fragment** (`#…`): the fragment is never sent to the server, so even
  if our domain is offline the payload is local. Web app reads
  `window.location.hash` on `/i#payload` and routes to import preview.

URL formats:

```
https://schlag.ypk.sh/i#<base64url-gzipped-json>      ← scanned by phone camera, opens in browser
schlag://import#<base64url-gzipped-json>              ← deep link if Schlag app is installed
```

We embed **only the HTTPS URL** into the QR. Why: the phone camera scans
the URL and prompts to open in a browser. If the app is installed, expo-router's
linking config (web fallback to native scheme) routes to the import screen.
This avoids the double-QR awkwardness of "QR for app users, different QR
for web users."

**Target QR density**: Per Gemini, v40 QR codes (the maximum size, ~177×177
modules) are notoriously hard to scan in real-world gym lighting with
phone cameras. The goal is to keep the payload small enough to land in
**QR v10–v15** (57×57 to 77×77 modules), which scans reliably even on a
printed whiteboard.

QR payload size budget by version, error correction level **M** (medium —
good real-world tradeoff between size and scan-robustness):

| Version | Module size | Byte capacity (M) | Practical net (post-prefix) | Difficulty |
|---------|-------------|-------------------|------------------------------|------------|
| v10     | 57×57       | 271 bytes         | ~250 chars                   | Easy scan  |
| v15     | 77×77       | 520 bytes         | ~500 chars                   | Easy scan  |
| v20     | 97×97       | 858 bytes         | ~830 chars                   | OK scan    |
| v30     | 137×137     | 1732 bytes        | ~1700 chars                  | Hard scan  |
| v40     | 177×177     | 2331 bytes (M) / 2953 (L) | ~2900 chars         | Often fails on whiteboards |

Subtract URL prefix `https://schlag.ypk.sh/i#` (24 chars).

**Estimated payloads** for the compact wire schema (`v: 1` shape) after
gzip + base64url:

- 5-interval sequence, no notes: ~120 bytes → fits in **v10**.
- 12-interval HIIT, names only: ~250 bytes → fits in **v15**.
- 50-interval sequence, full names + notes: ~700–900 bytes → **v20**.

This is a substantial improvement over the original "stringify the
in-memory shape" approach (~6KB JSON, ~1.5KB gzipped).
**Verify with real test sequences at implementation time.**

If the gzipped payload exceeds 1KB (i.e., would force v25+ which scans
poorly), the share modal shows a friendly error: "This sequence is too
long for a reliable QR code. Use the JSON export instead." We do not
silently emit an unscannable QR.

Use error correction level **M** rather than L: it is more robust to gym
smudges, costs only ~25% capacity, and matches the realistic use case of
"scan a printed whiteboard."

### URL format + deep-link routing

Web (Expo Router):
- Add a route `app/i.tsx` that reads `window.location.hash`, decodes,
  validates, shows an import preview screen, and on confirm calls
  `importSequences([seq])` and routes to `/`.

Native (expo-linking):
- `scheme: "schlag"` is already declared in `app.json`.
- Add `app/import.tsx` that handles both:
  - `schlag://import#<payload>` from a deep link tap.
  - Universal link from `https://schlag.ypk.sh/i#<payload>` (requires
    `apple-app-site-association` and `assetlinks.json` on the web host;
    document as Phase 3.5 follow-up).

Routing logic in `lib/sharing/qrShare.ts`:

```ts
export function encodeSequenceToUrl(seq: Sequence, baseUrl = 'https://schlag.ypk.sh/i'): string {
  const json = JSON.stringify(seq);
  const gz = fflate.gzipSync(new TextEncoder().encode(json));
  const b64 = base64urlEncode(gz);
  if (b64.length > 2900) throw new SequenceTooLargeError(b64.length);
  return `${baseUrl}#${b64}`;
}

export function decodeUrlToSequence(url: string): Sequence {
  const hash = url.split('#')[1] ?? '';
  if (!hash) throw new InvalidPayloadError('No payload');
  const gz = base64urlDecode(hash);
  const json = new TextDecoder().decode(fflate.gunzipSync(gz));
  const parsed = JSON.parse(json);
  if (!isValidSequenceShape(parsed)) throw new InvalidPayloadError('Bad shape');
  return parsed;
}
```

### Generation UX

In the Sequence Builder (`app/builder/[id].tsx`), add a **Share** button next
to **Save** in the top bar. Tapping it opens a modal:

```
┌─────────────────────────┐
│         [QR]            │   <- 256×256 SVG, rendered via react-native-qrcode-svg
│                         │
│    schlag.ypk.sh/i      │
│                         │
│  [ Copy link ]  [ JSON ]│   <- alternatives
└─────────────────────────┘
```

For very large sequences that overflow the QR budget, the QR area shows the
error message in place: "This sequence is too long for a QR code (3.4KB
gzipped, max 2.1KB). Use JSON export instead." with a button shortcut to the
JSON download.

Library: `react-native-qrcode-svg` (uses `react-native-svg` which is already
in deps). Renders identically on web (via react-native-web) and native.

### Decode UX

Two entry points:

1. **User scans QR with phone camera** → OS opens
   `https://schlag.ypk.sh/i#payload` in the default browser.
   - If Schlag app is installed and universal links are configured: opens
     the app at `/import`.
   - If not: opens the web version, which displays an import-preview screen.

2. **User taps a `schlag://import#payload` deep link** (e.g. shared via
   Messages) → expo-linking routes to `app/import.tsx`.

Import-preview screen shows:
- Sequence name + description.
- Total duration, round count, interval count.
- Compact timeline preview (reuse the timeline strip from the builder).
- Two buttons: **Add to Library** and **Cancel**.

On confirm: call `importSequences([decoded])` and navigate to the library.
On cancel: `router.back()`.

### Edge cases

- **Oversized sequence**: Friendly error in the share modal with link to
  JSON export. Do not generate a malformed QR.
- **Malformed payload**: `decodeUrlToSequence` throws; the import-preview
  screen displays "This QR code is corrupted or not a Schlag sequence." with
  a Cancel button.
- **Old/future schema**: The `v` field gates compatibility. If
  `decodedPayload.v > SUPPORTED_WIRE_VERSION`, the import-preview screen
  displays "This QR was made by a newer version of Schlag. Update the app
  and try again." with a Cancel button. If `decodedPayload.v < 1` or
  missing entirely, treat as malformed.
- **Sequence with custom audio URLs**: `custom_audio_url` may point to a
  local file URI on the sender's device. On import, we keep the field but
  the receiver will fall back to default tones (existing behavior in
  `audioEngine.playIntervalEnd`).
- **Duplicate ID on import**: Existing `importSequences()` already handles
  this — assigns a fresh UUID. Reuse.
- **QR scan via existing camera apps that don't follow URL fragments**:
  Some QR scanners strip URL fragments. Mitigation: if the destination URL
  has no fragment, the import page shows a "Couldn't decode payload" message
  with copy-paste instructions. Document.
- **iOS Safari QR opening**: iOS native camera prompts before opening any
  URL — friction, but expected.
- **Universal links not yet configured**: v1 ships without universal-link
  setup. The QR opens the web version always. The web version preview can
  detect mobile UA and offer "Open in Schlag app" if installed.
  Universal-link setup is a Phase 3.5 follow-up.

### Testing strategy

- **Unit (jest)**: Round-trip a fixture sequence through
  `encodeSequenceToUrl` / `decodeUrlToSequence`; assert deep equality
  modulo `id` (which the importer regenerates).
- **Property test (jest-property)**: Generate random sequences (1–50
  intervals, varied names/notes), assert encode→decode round-trip matches.
- **Size test**: Generate a "max realistic" sequence (50 intervals, 32-char
  names, 80-char notes) and assert payload < 2.1KB, otherwise document
  a design tightening required.
- **Playwright e2e**: Render builder, click Share, assert QR `<svg>`
  renders. Then visit the encoded URL in a fresh tab, assert the import
  preview shows the right sequence name. Click Add to Library; assert the
  library shows the new sequence.
- **Manual**: Generate QR, scan with iPhone native camera, confirm
  Schlag.ypk.sh/i opens in Safari; tap Add; sequence appears.

---

## Cross-cutting concerns

Three independent **Settings → Experimental** toggles, all default OFF:

```
[ Animated favicon (web)        ◯ Off ]   ← gates Feature 1
[ Stealth Mode (haptics)        ◯ Off ]   ← gates Feature 2
[ QR sequence share             ◯ Off ]   ← gates Feature 3 (Share button visibility)
```

Each feature is independently shippable. Feature flags live in
`AppSettings` and persist to MMKV via existing storage helpers.

Add three keys to `types/settings.ts`:
```ts
experimentalFaviconTimer: boolean;
experimentalStealthMode: boolean;
experimentalQrShare: boolean;
```

Defaults in `constants/defaults.ts`:
```ts
experimentalFaviconTimer: true,    // Phase 1 ships on by default
experimentalStealthMode: false,
experimentalQrShare: false,
```

(Phase 1 is on by default because it is non-disruptive — purely cosmetic on
the favicon. Phases 2 and 3 default off to reduce surface area until the
user opts in.)

## Risks & open questions

1. **Safari favicon fidelity** — Confirmed working in Safari 17. Re-verify in
   Safari 18 / Tahoe at implementation time. If broken, the feature
   degrades gracefully (favicon stays static, document.title still ticks).
2. **iOS Vibration API uselessness for patterns** — Phase 3 shipping with
   `expo-haptics` impact/notification feedback is acceptable as a "feels
   pretty good" baseline. Phase 4 (CoreHaptics bridge) is needed to make
   stealth mode feel literally like Morse code on iOS.
3. **Real-world QR payload sizes** — Worst-case test (50-interval sequence
   with verbose names and notes) needs to be measured early in Phase 2. If
   gzip gets us to 2.1KB on realistic sequences this is fine; if not, we
   pivot to a shorter URL via a hash (server-side resolver) and the feature
   becomes online-only — which kills the point. **Measure first.**
4. **Universal links** — Configuring `apple-app-site-association` and
   `assetlinks.json` is fiddly. Phase 3 ships QR-to-web only. App deep-link
   handoff is Phase 3.5.
5. **Web app domain** — The spec assumes `https://schlag.ypk.sh/`. Confirm
   the production domain at implementation time.

## Gemini second-opinion summary

Gemini's review of this spec (run via `gemini -p` against the full text)
returned the following pragmatic notes; all are integrated above where
appropriate, or explicitly noted as deferred:

- **Favicon-canvas in Safari 2026**: The data-URL favicon swap still works
  in modern Safari. **However**, all major browsers (Safari and Chrome both)
  aggressively throttle backgrounded tabs in 2026 — `setInterval` /
  `requestAnimationFrame` may tick once every 30+ seconds when the tab
  loses focus. The favicon will not literally tick second-by-second from
  a backgrounded tab. The "tab strip glanceability" use case (briefly
  tabbed away) is preserved. **Action**: spec was updated to document
  this honestly in the favicon edge cases section; do not market the
  feature as background-accurate.

- **`navigator.vibrate` on iOS**: Hard "no" in 2026. Apple treats it as a
  fingerprinting vector and has explicitly declined to ship it. On iOS
  Safari, Stealth Mode is "silent mode" — no audio, no haptics. The Settings
  UX shows an inline disabled-feature notice when toggled in iOS Safari.

- **iOS haptics — is the CHHapticEngine bridge avoidable?** Gemini was
  blunter than the original framing: calling `expo-haptics` sequentially
  from JS to simulate Morse-code rhythm has significant scheduling jitter
  and will feel "mushy and unprofessional." For *discrete* events
  (start, end, pause), `expo-haptics` is fine. For *rhythmic* multi-pulse
  patterns, CHHapticEngine is mandatory. **Action**: Phase 3's pattern
  catalogue was kept simple (mostly single-pulse cues using
  notification/impact preset feedback). The "long-short-long-short-long"
  workout-complete pattern in particular is honestly ambitious for
  `expo-haptics` — implementers should ship a single
  `notificationAsync(Success)` for that cue on iOS in Phase 3 and revisit
  in Phase 4 when CoreHaptics lands.

- **QR payload size — 2.8KB enough for realistic Schlag sequences?**
  Gemini's frank verdict: even though the math says 2.8KB v40 codes can
  hold a 50-interval sequence, **v40 QR codes scan terribly in dim gym
  lighting on smudged phone cameras (~50% failure rate)**. Hitting 2.8KB
  isn't the goal — fitting in v10–v15 is the goal. **Action**: spec was
  substantially rewritten:
  1. Introduced a compact **wire schema** with 1–2 character keys (`n`,
     `d`, `s`, `iv`, etc.) that gzips much better than the verbose
     in-memory shape.
  2. Added a mandatory **`v: 1` schema-version field**, which Gemini
     correctly flagged as critical — without it, the first schema change
     bricks every printed gym whiteboard QR. Now mandated and tested.
  3. Switched error correction from L → M for real-world scan robustness.
  4. New target: most Schlag sequences fit in v10–v15. Hard cap at 1KB
     gzipped (would force v25+) with a "use JSON export instead" fallback.

- **Genuinely small features missing — Gemini's contribution**:
  - **Proximity-pause** (added as a stretch idea below): use the proximity
    sensor (RN: `expo-sensors` `LightSensor` or platform-specific). When
    the phone is face-down on the floor (the stealth-mode use case),
    picking it up automatically pauses the timer. Very few lines of code,
    high "magic" factor. **Status**: noted as a stretch addition under
    Stealth Mode (Phase 3.5 or as a separate small ticket); not formally
    spec'd here to keep scope tight.

- **Anything secretly two-weeks-of-work**:
  - **Universal links** (Phase 3.5) are correctly deferred. Apple's
    `apple-app-site-association` plus the SSL/host-header gauntlet plus
    "wait for Apple to crawl" easily eats a week.
  - **The CoreHaptics bridge** (Phase 4) is a real iOS native module —
    2–3 days minimum. Gemini's recommendation, which the spec adopts:
    "Ignore the native CoreHaptics bridge for now — stick to simple
    `expo-haptics` thumps and see if anyone actually uses Stealth Mode
    before committing to native code."

Net conclusion from Gemini: **Do the favicon (it's easy), do the QR share
(but with the compact schema and version field), and ignore the
CoreHaptics bridge until there is demonstrated demand.**

## Related specs

- **Multiplayer P2P** (`2026-05-07-multiplayer-p2p-spec.md`) — also encodes payloads in QR codes (SDP for ghost-partner pairing). Different payload, same encoding pipeline (compress → base32/base64url → render). A future "QR codec" cross-cutting module could serve both; see `FOLLOWUPS.md`.
- **Sensor Fusion** (`2026-05-07-sensor-fusion-spec.md`) — Apple Watch wrist haptics is mentioned and explicitly deferred there too.

## Out of scope (deferred)

- iOS CoreHaptics native bridge (Phase 4 / future).
- In-app QR scanning via camera (would require `expo-barcode-scanner` and
  ~1 day; not in this bundle).
- Universal links (Phase 3.5 follow-up).
- Multi-sequence QR (one QR per sequence in v1).
- Custom audio file inclusion in QR payload (would balloon payload size).
- Apple Watch haptics (separate sensor-fusion spec).
- Tab-discard recovery (browser-controlled, no mitigation possible).
- Animated favicon GIF (PNG snapshots are sufficient and simpler).
- **Proximity-pause** (Gemini's bonus suggestion): face-down phone is the
  stealth-mode default; picking it up pauses the timer automatically.
  Tracked as a separate small ticket; complementary to Stealth Mode but
  not blocking.
- Workout-complete share-to-clipboard (one-click "I just did Yann's 4-min
  Tabata × 8 in 32:14 + sequence link"); cute, defer.
