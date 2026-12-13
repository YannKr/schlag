# Stunt Round — Implementation Plan

**Spec**: `docs/superpowers/specs/2026-05-07-stunt-round-spec.md`
**Status**: Drafted, awaiting implementation
**Date**: 2026-05-07

---

## Pre-flight

Before starting any phase, do the following once:

1. Re-read the spec (`docs/superpowers/specs/2026-05-07-stunt-round-spec.md`)
   end to end. Edge cases and Gemini critiques are scattered throughout.
2. Confirm production web domain (spec assumes `https://schlag.ypk.sh/`).
3. Add three feature flags to `types/settings.ts` and `constants/defaults.ts`:
   ```ts
   experimentalFaviconTimer: true,    // Phase 1 default ON (cosmetic only)
   experimentalStealthMode: false,
   experimentalQrShare: false,
   ```
4. Add a new "Experimental" section to `app/(tabs)/settings.tsx`. Keep it
   above the dev/Pro section but below the main settings.

This pre-flight is ~15 minutes and unblocks all three phases.

---

## Phases

### Phase 1 — Favicon timer (web)

**Estimate**: half-day. ~50 LOC of meaningful code, plus tests.
**Risk**: Low. Pure cosmetic. Worst case: feature flag off, no harm done.

#### Tasks

1. Create `lib/web/faviconTimer.ts` with `paintFavicon(seconds, hexColor)`,
   `resetFavicon()`, and the contrasting-ink helper. Reference
   implementation in spec.
2. Cache the original `<link rel="icon">` href on first call so reset works
   even if React unmounts the workout screen abruptly.
3. Verify (or add) `pickContrastingInk(hex)` in `constants/colors.ts` — the
   12-color palette includes Off-White `#E2E8F0` which fails with white
   text. Use a YIQ check: `((r*299 + g*587 + b*114) / 1000) > 128 ? darkInk : '#FFFFFF'`.
4. Add `useFaviconTimer(tickData, enabled)` hook (or inline `useEffect`) to
   `app/workout/[id].tsx` next to the existing `document.title` effect at
   line 607. Gate on `Platform.OS === 'web'` and on
   `settings.experimentalFaviconTimer`.
5. Use `tickData.formattedTime` (the `mm:ss` string) as the dependency, not
   `tickData.remainingMs`. This naturally throttles repaints to once per
   integer second.
6. On unmount, call `resetFavicon()`.

#### Verification

- **Jest**: render with seconds 0, 1, 9, 59, 99; assert each
  `paintFavicon()` returns a `data:image/png;base64,…` URL. Snapshot
  prefix lengths.
- **Playwright e2e** (`tests/e2e/favicon.spec.ts`):
  ```ts
  test('favicon ticks during workout', async ({ page }) => {
    await page.goto('/');
    // Set up a quick sequence with 5s intervals, start workout
    await startQuickWorkout(page);
    await page.waitForTimeout(2000);
    const href = await page.locator("link[rel='icon']").getAttribute('href');
    expect(href).toMatch(/^data:image\/png;base64,/);
    // Stop, verify reset
    await stopWorkout(page);
    const reset = await page.locator("link[rel='icon']").getAttribute('href');
    expect(reset).not.toMatch(/^data:image/);
  });
  ```
- **Manual**: open four browser tabs, start workout, confirm tab strip
  shows colored countdown badge.

#### Rollback

Single feature flag. If shipped broken: set
`experimentalFaviconTimer: false` in `constants/defaults.ts`, hot patch.

---

### Phase 2 — QR sequence share

**Estimate**: 1 day. Generation in builder + decode reuses existing import.
**Risk**: Medium. Real risk is QR scan reliability in gym lighting (Gemini's
core warning). Mitigated by compact wire schema and EC level M.

#### Pre-task: measure first

Before writing UI, write a one-off script that:
1. Constructs a 50-interval test sequence with full-length names (32 chars)
   and notes (80 chars).
2. Encodes it through the planned pipeline:
   `toCompactWire → JSON.stringify → fflate.gzipSync → base64url`.
3. Prints the byte size at each stage and the resulting QR version
   required at error correction level M.

If the 50-interval sequence overflows v15, tighten the wire schema further
or accept v20 as the cap. **Do this before writing the share-button UI.**

#### Tasks

1. Install dependencies:
   ```bash
   npm install fflate@^0.8.0 react-native-qrcode-svg@^6.3.0
   ```
   (`fflate` is ~25KB, MIT, RN-compatible. `react-native-qrcode-svg` uses
   `react-native-svg` which is already in deps.)

2. Create `lib/sharing/qrShare.ts`:
   - `WIRE_VERSION = 1` constant.
   - `toCompactWire(seq: Sequence): WireSeq` — strips defaults, IDs,
     timestamps; uses 1–2 char keys per spec.
   - `fromCompactWire(wire: WireSeq): Sequence` — regenerates IDs, sets
     `created_at`/`updated_at` to now, defaults all stripped fields.
   - `encodeSequenceToUrl(seq, baseUrl?)` — full pipeline with size check.
   - `decodeUrlToSequence(url)` — full inverse pipeline with version check.
   - `base64urlEncode/Decode` — standard URL-safe variant. Use a tiny
     hand-rolled implementation (~10 LOC).
   - Error classes: `SequenceTooLargeError`, `InvalidPayloadError`,
     `UnsupportedVersionError`.

3. Add a Share button to the builder top bar in `app/builder/[id].tsx`,
   visible only when `settings.experimentalQrShare` is on. Tapping opens
   a new `<ShareSheet>` modal component:
   - Renders QR via `react-native-qrcode-svg` at 256×256, EC level M.
   - Shows the encoded URL truncated underneath.
   - "Copy link" button (uses `Clipboard.setStringAsync`).
   - "JSON export" button as fallback (calls existing
     `exportSequences()`).
   - On `SequenceTooLargeError`: replace QR with the friendly fallback
     message and JSON-export shortcut.

4. Create `app/i.tsx` (web import-preview route):
   - Read `window.location.hash`.
   - Call `decodeUrlToSequence(window.location.href)`.
   - Render preview: name, description, total duration, round count,
     compact timeline (reuse the timeline strip component from the
     builder).
   - "Add to Library" → `importSequences([decoded])` and route to `/`.
   - "Cancel" → `router.back()` (or `/` if no history).
   - Error states: bad payload, unsupported version, both with explanatory
     copy.

5. Create `app/import.tsx` (native deep-link route):
   - Same UI as `app/i.tsx` but reads the URL from `expo-linking`'s
     `Linking.useURL()`.
   - Verify `app.json` `"scheme": "schlag"` is correctly registered
     (already present per pre-flight check).

6. Update `expo-router` linking config (in `app/_layout.tsx` if it
   declares one explicitly, else just verify default linking works) so
   that `schlag://import#payload` maps to `app/import.tsx`.

#### Verification

- **Jest unit** (`lib/sharing/qrShare.test.ts`):
  - Round-trip a fixture sequence; assert deep equality modulo
    regenerated `id`/timestamps.
  - Property test (or hand-written cases) over 1, 5, 12, 50 intervals
    with edge-case names (emoji, unicode, max length).
  - Assert version mismatch throws `UnsupportedVersionError`.
  - Assert oversized sequence throws `SequenceTooLargeError`.
  - Size budget test: 50-interval realistic sequence stays under 1KB
    gzipped (i.e. inside QR v15–v20).
- **Playwright e2e**: builder → click Share → assert QR `<svg>` renders
  with non-zero pixel content. Then `page.goto(encodedUrl)` in a fresh
  context, assert preview shows correct sequence name, click Add to
  Library, assert library lists the new sequence.
- **Manual**: generate a QR, scan with iPhone native camera, confirm
  Schlag.ypk.sh/i opens, tap Add, sequence appears in library.
  **Test in actual gym lighting if possible** (Gemini's cautionary tale).

#### Rollback

Feature flag `experimentalQrShare: false` hides the Share button. The
`app/i.tsx` and `app/import.tsx` routes remain accessible to anyone with
a previously-generated link — desired behavior. If something is critically
broken, revert the route file to display "QR import temporarily disabled."

---

### Phase 3 — Stealth haptic mode (basic, JS-only)

**Estimate**: 1 day.
**Risk**: Low–Medium. iOS UX may feel mushy (Gemini's warning). Ship anyway
as Phase 3 baseline; Phase 4 (CoreHaptics) is opt-in if demand materializes.

#### Tasks

1. Add settings to `types/settings.ts`:
   ```ts
   stealthModeEnabled: boolean;   // user toggle
   ```
   Default false in `constants/defaults.ts`.

2. Create `lib/haptics/hapticEngine.ts`:
   - `PATTERNS` map (per spec table).
   - `class HapticEngine` with `fire(cue: ToneName)` method.
   - Platform branches: web (`navigator.vibrate`), Android
     (`Vibration.vibrate(pattern)`), iOS (`expo-haptics` preset feedback).
   - Per Gemini's feedback: on iOS, do NOT try to chain
     `expo-haptics` calls with `setTimeout` to fake patterns. Use a
     single appropriate `notificationAsync()` or `impactAsync()` for each
     cue. The "long-short-long-short-long" workout-complete pattern
     compresses to a single `notificationAsync(Success)` on iOS in
     Phase 3. Document this honestly in a code comment.

3. Wire into `useTimerLoop` (or wherever `audioEngine.playXxx()` is called
   today): after each `audioEngine.play*()` call, also call
   `hapticEngine.fire(cue)` if `settings.stealthModeEnabled` is true.

4. When `stealthModeEnabled` is true: `audioEngine` short-circuits all
   `playTone` and TTS calls. Add an `isMuted` flag inside `AudioEngine`
   that callers can set, or do the gate at the call site — the latter is
   simpler if all calls go through `useTimerLoop`.

5. Settings UI:
   - Add the "Stealth Mode" toggle to the new Experimental section in
     `app/(tabs)/settings.tsx`.
   - Below the toggle, render an inline info row when on iOS Safari /
     desktop browsers without `navigator.vibrate`:
     "Your browser does not support vibration. Stealth Mode will mute
     audio only." Use `Platform.OS === 'web' && typeof navigator.vibrate
     !== 'function'` to detect.
   - When stealth is on, the "Keep screen awake" setting becomes greyed
     out and forced false during workouts. Restore the user's saved
     value when stealth turns off.

6. Verify that `keepScreenAwake` toggle is honoured. Workout screen
   should NOT call `useKeepAwake()` (or whatever the existing hook is)
   when stealth is on.

#### Verification

- **Jest** (`lib/haptics/hapticEngine.test.ts`):
  - Mock `react-native`'s `Vibration` and `expo-haptics`.
  - For each platform (`Platform.OS = 'android' | 'ios' | 'web'`), call
    every cue and assert the expected API was called with the expected
    arguments.
  - Assert `web` no-ops when `navigator.vibrate` is undefined.
- **Manual checklist** (live phone, both Android and iOS):
  1. Toggle Stealth Mode on. Audio rows render as overridden/disabled.
  2. Start a 3-interval workout (5s / 5s / 5s, no rest).
  3. Place phone face-down (Android) or in a pocket (iOS).
  4. Confirm: start buzz, three countdown taps, end buzz, repeat ×3,
     workout-complete flourish.
  5. Pause via on-screen button. Confirm double-tap pause-click haptic.
  6. Toggle stealth off. Audio resumes on next cue.
  7. Verify on a desktop browser: stealth toggle works (mutes audio),
     vibration row shows the unsupported notice.
  8. Verify on iOS Safari: same as desktop.

#### Rollback

Feature flag `stealthModeEnabled: false`. If a bad cue hangs the timer,
the haptic engine never throws — all calls are fire-and-forget with
try/catch wrappers (mirror the `audioEngine.logError` pattern).

---

### Phase 4 — Stealth haptic mode (CoreHaptics native bridge)

**Estimate**: 2–3 days. **Optional.** Skip if Phase 3 already feels good
on Android and there is no demonstrated user demand for richer iOS
patterns.

This is the phase Gemini called out as "secretly not a weekend feature."
The spec correctly defers it. Do not bundle this with the rest of the
stunt round.

#### Pre-conditions for starting Phase 4

- Phase 3 is shipped.
- ≥1 user has explicitly asked for richer iOS haptics, OR Yann personally
  finds the iOS stealth experience too mushy in real use.
- Time budget: 3 working days minimum, 5 days realistic.

#### Tasks (high level)

1. Create an Expo Modules native module for iOS (`modules/schlag-haptics`)
   exposing `playPattern(pulses: { duration: number; intensity: number }[])`.
2. Implement using `CHHapticEngine` and `CHHapticPattern`.
3. Bridge: `lib/haptics/hapticEngine.ios.ts` overrides the platform
   branch to call the native module on iOS.
4. Add fallback: if `CHHapticEngine.start` fails (rare, but possible on
   older iPads without taptic engine), drop back to `expo-haptics` Phase 3
   behavior.
5. Add iOS-specific patterns to the `PATTERNS` table that exploit
   amplitude (tested in real life — verify the "Morse code" feel is
   actually distinguishable from Phase 3's preset feedbacks).

#### Verification

- iOS device test only (no simulator support for haptics).
- Test on iPhone 13+ (taptic engine v3) and iPhone SE 2nd gen (taptic
  engine v2) for compatibility.
- Confirm the workout-complete flourish actually feels like a flourish
  rather than one buzz.

---

## Verification per phase — summary

| Phase | Jest | Playwright | Manual                            |
|-------|------|------------|-----------------------------------|
| 1     | Y    | Y          | Open 4 tabs, watch favicon tick   |
| 2     | Y    | Y          | Scan QR with real phone camera in gym lighting |
| 3     | Y    | -          | Face-down 3-interval workout, both platforms |
| 4     | -    | -          | iPhone 13+ and SE 2nd gen device test  |

## Rollback / feature flags

Three independent flags in **Settings → Experimental**, all gated at the
call site. None of them touches existing user data, so rolling back is a
config flip — no migration required.

| Flag                         | Default | Effect when off                         |
|------------------------------|---------|-----------------------------------------|
| `experimentalFaviconTimer`   | true    | Favicon stays static (legacy behavior)  |
| `experimentalStealthMode`    | false   | Stealth Mode toggle still visible but no-op-on-the-engine; same as audio mode |
| `experimentalQrShare`        | false   | Share button hidden in builder; `app/i.tsx` and `app/import.tsx` still functional for inbound links |

If a feature ships broken: set the flag default to `false`, hot patch,
push web build immediately. Native users get the fix on next app store
update — but in the meantime the broken feature is one tap away from
turning off in their settings.

## Estimated effort

| Phase | Description                                | Wall-clock      |
|-------|--------------------------------------------|-----------------|
| 0     | Pre-flight (flags + Settings section)      | ~15 min         |
| 1     | Favicon timer                              | ~4 hours        |
| 2     | QR sequence share                          | ~1 day          |
| 3     | Stealth haptic mode (basic)                | ~1 day          |
| 4     | Stealth haptic mode (CoreHaptics)          | 2–3 days (optional) |

**Total without Phase 4**: ~2.5 days for all three stunt features +
pre-flight. Genuinely a long weekend.

**Recommended starting phase**: **Phase 1**. It is the smallest, most
visually rewarding, and lowest-risk. A working favicon countdown is a
flex demo in 4 hours of work.

## Gemini second-opinion on the plan

Gemini's frank review of this plan, integrated below as concrete plan
amendments:

### Missing prep steps (added to Phase 0 pre-flight)

- **Deep-link registry** — `app.json`'s `"scheme": "schlag"` is necessary
  but not sufficient. `expo-router` needs an explicit linking config in
  `app/_layout.tsx` mapping `schlag://import` and `https://schlag.ypk.sh/i`
  to the `/i` and `/import` routes. **Do this before writing the QR
  generator.** Otherwise the generator emits links that won't resolve.

- **Favicon asset baseline** — A 16×16 (or even 32×32) canvas render of
  the seconds-text needs to be readable. The current static favicon at
  `assets/favicon.png` should be inspected: if it's a complex multi-color
  illustration, a glyph-only simplified version may be needed for the
  timer-style render so the underlying brand isn't visually mismatched.
  Cost: ~30 min in Figma if it's an issue, zero if not.

### Ordering changes (apply during implementation)

- **Phase 2 internal order: build the reader first.** Gemini's
  recommendation, adopted: implement `app/i.tsx` with a hardcoded mock
  payload *before* writing the share UI. You can't verify the generator
  end-to-end without a working decoder, and the decoder is the more
  delicate of the two (validation, version checks, error states). Flip
  task order in Phase 2: tasks 4 and 5 (decode routes) come before task
  3 (share button UI).

- **Phase 3 internal order: settings toggle first.** Wire the toggle and
  the settings UI before fleshing out the haptic patterns. You'll want
  the toggle present so you can flip it on and off while iterating on
  the patterns.

### "Secretly multi-day" risks reaffirmed

- **Phase 2 high-density-QR dim-gym risk.** If the compact wire schema
  still produces a v20+ QR for realistic sequences, day 2 will be spent
  shaving bytes (drop description, drop notes, ship single-byte color
  codes from a palette index). **Mitigation in plan: the
  measure-first pre-task. If realistic sequences land in v20+ even after
  the wire schema, scope down — drop notes from the QR payload entirely
  and document.** Notes are coaching cues, not data.

- **Phase 2 "too large" UX rabbit hole.** Designing a tasteful fallback
  ("the QR didn't fit, here's a JSON download instead") is more design
  work than it sounds. **Mitigation: ship a one-line "Sequence too long;
  use JSON export" message and a single button in the share modal. Don't
  try to design partial-payload imports. That is Phase 5+ if ever.**

### Trivial-but-missing checklist additions

- **In-app QR scanner** — explicitly *not* built (system camera handles
  decode). Document this in the share modal copy: "Recipient scans with
  their phone's camera." No `expo-barcode-scanner` in this round.

- **Successful-import haptic** — when an imported sequence is added to
  the library via the deep-link path, fire a `Haptics.notificationAsync(Success)`
  (or `navigator.vibrate(120)` on web). Tiny, satisfying. Free with Phase 3.
  Add as a checklist line item to Phase 2.

- **Favicon dark-mode contrast** — Gemini correctly flags that browsers
  have dark tab strips now. The `pickContrastingInk` helper picks
  contrast against the *interval color background of the favicon disk*,
  which is correct (the favicon is its own colored disk, not transparent).
  No change needed, but document this distinction in the helper's
  comment so the next implementer doesn't try to "fix" it by detecting
  `prefers-color-scheme`.

### Other plan amendments

- Add `tests/manual/stealth-mode-checklist.md` so the manual test plan
  survives across implementer sessions.
- When shipping any phase: version bump per CLAUDE.md conventions
  (`0.3.0.0` if all three phases land together; `0.2.2.0` if Phase 1
  ships alone). Note in the PR description.
- Do not start universal-link configuration during this sprint. Hard rule.

Net conclusion from Gemini: **"Start Phase 1. For Phase 2, stick to the
system camera shortcut to stay under the 1-day limit; don't get sucked
into building an in-app scanner yet."** Plan is shippable as drafted with
the amendments above.