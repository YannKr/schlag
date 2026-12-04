# TODOS

## Testing

### E2E coverage for v0.3.0.0 features
**Priority:** P1
**What:** Playwright specs for: settings JSON import flow (oversized file → limit alert, non-array JSON → error alert), workout-screen E/M/? wiring + MUTED indicator + overlay render, un-gated templates smoke pass, and an offline test (build production, `context.setOffline(true)`, reload, assert app shell renders — covers `public/sw.js` strategies that jsdom can't).
**Added:** 2026-06-10 via /ship coverage audit

## Workout Screen

### Decide the fate of the "Workout theme" setting
**Priority:** P1
**What:** The Dark/Light/Color segmented control in Settings writes `settings.workoutTheme`, but the Signal-redesigned workout screen hardcodes full-bleed interval color and never reads it. Either remove the control or re-wire the screen to honor it.
**Why:** Users toggle a setting that does nothing.
**Added:** 2026-06-10 via /ship design review

### Contrast on light interval colors
**Priority:** P2
**What:** RingButton outline (`rgba(255,255,255,0.75)`), the solid white pause button, and the 30%-white progress track are near-invisible on light interval colors (lime, bone, yellow) where text correctly inverts to ink. Derive these from `textColor` like `mutedOnColor` does. Verify visually (`/design-review`).
**Added:** 2026-06-10 via /ship design review

### Small visual polish batch
**Priority:** P2
**What:** Volume +/- buttons are 36px (< 44px tap-target minimum; add hitSlop or resize). Templates header uses hardcoded `paddingTop: 60` instead of safe-area insets. Complete-screen button label uses fullwidth "＋" (U+FF0B) — screen readers say "plus done". Settings footer hardcodes "Schlag v1.0" instead of reading the real version.
**Added:** 2026-06-10 via /ship design review

## Timer / Notifications

### expo-audio migration device QA
**Priority:** P1
**What:** The SDK 57 upgrade moved native beeps from expo-av to expo-audio; only mocks cover it. On real hardware verify: iOS beeps play with the ringer switch off and music playing (music keeps full volume); the first beep after Start fires on a cold launch; TTS announcements are not cut off by an overlapping beep; on Android, headset/Bluetooth play-pause still controls the music app after a beep (each expo-audio player owns a Media3 MediaSession).
`npx expo install --fix` (Expo 58.0.23) adds the `expo-audio` config plugin to `app.json`. It was left out: by default it adds the `RECORD_AUDIO` permission, `NSMicrophoneUsageDescription` and an Android media-playback foreground service. If device QA shows that background beeps need the plugin, add it with `"microphonePermission": false` and `"recordAudioAndroid": false`.
**Added:** 2026-09-22 via Expo SDK 57 upgrade review

### Expo SDK 58 device QA
**Priority:** P1
**What:** The SDK 58 upgrade was verified with unit tests, the web e2e suite and JS bundle exports only. On real hardware check: an Android release build, where R8 minification is now on by default (`android.enableMinifyInReleaseBuilds`), still starts and runs MMKV, Skia and Reanimated; on iOS, the new scene-delegate life cycle keeps background audio and the backgrounding notifications working; the first beep after a cold start still plays (tone files now use `File.writeSync()`). Also create a sequence and finish a workout: `uuid` v4 needs a global `crypto`, and neither React Native nor Expo installs one (this was already true with uuid 13). If Hermes has none, add `react-native-get-random-values` or switch to `expo-crypto`'s `randomUUID()`.
**Added:** 2026-10-23 via Expo SDK 58 upgrade

### Background notification hardening (device QA)
**Priority:** P1
**What:** Verify on real hardware: Android Doze/OEM battery optimization can delay DATE-trigger notifications (no SCHEDULE_EXACT_ALARM; test Samsung/Xiaomi); force-quitting mid-workout leaves up to 60 future notifications firing with no in-app cancel path (consider a wall-clock horizon cap or a final summary notification); iOS permission dialog appears while the timer is already counting.
**Added:** 2026-06-10 via /ship adversarial review

### Test the real audio output in CI
**Priority:** P1
**What:** Add a Playwright spec (Chromium only, it is silent when headless) that runs a short workout, records the sum of everything the app sends to the Web Audio destination, and fails when a sample goes over full scale or when `speechSynthesis.speak` is called with the voice countdown off. The method is proven: patch `AudioNode.prototype.connect` so that connections to the destination go through a recording node.
**Why:** The unit tests mock the tone generator, so they cannot see clipping, overlap or stray speech. The 0.3.3.4 boundary distortion was in the web build from v1.0 and no test saw it.
**Added:** 2026-12-04 via beep distortion investigation

### One audio bus and one cue per moment
**Priority:** P2
**What:** (1) Web: send every tone through one master gain and a limiter (`DynamicsCompressorNode`) before the destination, so that tones that overlap cannot clip. (2) Let the timer engine give one boundary event, and let one function choose the sound for it. `useTimerLoop` now has three separate filters that remove cues after the engine made them (rest end beep, repeated name, start beep after an end beep). (3) Schedule cues on the audio clock (`AudioContext.currentTime`) some seconds ahead instead of on the animation frame. A hidden tab gets no animation frames, so the cue loop stops there (from the code, not measured).
**Why:** Each fix for a burst of beeps added one more filter (a866386, f1146b9, 07e7e80, 0.3.3.4). The cause stays: cues are independent and nothing owns the mix.
**Added:** 2026-12-04 via beep distortion investigation

### Voice countdown through Web Audio instead of speech synthesis
**Priority:** P2
**What:** For "3", "2", "1" and "Halfway", play recorded clips through the same Web Audio path as the beeps. Keep speech synthesis only for interval names, or remove it on web.
**Why:** Browser speech synthesis is outside the app's audio path. It ignores the tab mute and the beep volume, it needs a prewarm, each browser and system voice sounds different, and Firefox made the prewarm audible (0.3.3.4). The voice countdown on Firefox was not checked by ear after that fix.
**Added:** 2026-12-04 via beep distortion investigation

### The first start beep does not play on Firefox
**Priority:** P2
**What:** `ToneGeneratorWeb.playTone` returns when the `AudioContext` is not `running`. On Firefox, `resume()` has not finished when the first interval-start cue fires, so that beep is lost. Wait for the `resume()` promise before the first cue, or schedule the tone and let the context play it when it starts.
**Why:** The first beep of every workout is silent on Firefox.
**Added:** 2026-12-04 via beep distortion investigation

### Mute should also cut in-flight tones
**Priority:** P3
**What:** `setMuted(true)` stops TTS mid-utterance but lets an already-playing tone finish (built-in beeps are ≤1.5s so it's barely noticeable; a long custom end-audio file would keep playing). Add a `stopAll()` to the ToneGenerator interface and call it from `AudioEngine.setMuted`.
**Added:** 2026-06-10 via Gemini cross-model review

### Service worker cache eviction is racy under concurrent puts
**Priority:** P3
**What:** Concurrent `putStaticAsset` calls on first load can read the same `cache.keys()` snapshot and double-delete the same "oldest" entries — harmless (deletes are idempotent) but can over-evict a few assets. Defer pruning to the `activate` event or serialize it.
**Added:** 2026-06-10 via Gemini cross-model review

### Unify nextPosition() with TimerEngine.advanceToNext
**Priority:** P2
**What:** `computeUpcomingBoundaries`' position-walking helper mirrors the engine's advance semantics by hand. The catch-up fix made them agree, but nothing structurally pins them together — extract a shared pure helper or add a property test asserting boundaries match an actual engine run.
**Added:** 2026-06-10 via /ship maintainability review

## Camera Rep Tracking

### Native camera rep tracking
**Priority:** P2
**What:** Use the device camera to watch the user and automatically count reps during work intervals (web already shipped via MediaPipe). Native blocked on RN MediaPipe package maturity / Expo compatibility — see learnings (`rn-mediapipe-expo-risk`).
**Why:** Removes manual rep counting on mobile, where most gym users are.
**Added:** 2026-04-02 via user backlog

### Revisit MediaPipe 1.x when it ships a metrics opt-out
**Priority:** P3
**What:** `@mediapipe/tasks-vision` is held at 0.10.34. Version 1.1.0 added "stats logging to Web Tasks": every task POSTs usage metrics to `odml.pa.googleapis.com` every 60 s, with no option to turn it off (`enableLogging` is declared in the types but not in the bundle). Upgrade once MediaPipe ships a working opt-out. Then re-check the web export too: 0.10.35+ contains an `import()` with a non-literal argument, which Metro rejects.
**Re-checked 2026-11-06:** 1.2.2 still has no opt-out. Every task still starts the 60-second metrics upload when it is created, and `enableLogging` is still missing from the bundle. The `globalThis.__HOST_ENVIRONMENT__` override added in 1.2.0 only changes the platform reported in the metrics.
**Re-checked 2026-11-14:** 1.2.3 is the same. The bundle still posts to `odml.pa.googleapis.com/v1/log`, and `enableLogging` is still only in the types.
**Re-checked 2026-11-19:** 1.2.3 is still the latest release.
**Added:** 2026-10-23 via Expo SDK 58 upgrade

## Maintainability

### Adopt React Compiler lint rules
**Priority:** P3
**What:** The Expo SDK 57 upgrade turned off six `react-hooks/*` React Compiler rules in `eslint.config.js` (refs, purity, set-state-in-effect, immutability, preserve-manual-memoization, globals). They flagged 28 existing sites, mostly ref and `Date.now()` reads during render in `app/workout/[id].tsx`. Refactor those sites and re-enable the rules before turning on the React Compiler.
**Added:** 2026-09-22 via Expo SDK 57 upgrade

### Move to ESLint 10 and TypeScript 7
**Priority:** P3
**What:** Both are held back at the latest 9.x and 6.0.x. eslint-config-expo 58 bundles eslint-plugin-react 7.37.5, which crashes on ESLint 10 (`contextOrFilename.getFilename is not a function`). TypeScript 7 ships no JavaScript API, which typescript-eslint, ts-jest and ts-node (used to load `jest.config.ts`) need. Upgrade when eslint-config-expo and those tools support them.
**Re-checked 2026-11-06:** ESLint 10.14 still crashes the same way (eslint-config-expo 58.0.4 is still the latest). TypeScript 7.0.2 now passes `tsc` and Jest: Jest 30 loads `jest.config.ts` with Node's built-in type stripping, so ts-node is not used, and ts-jest is not used as a transform either (both are unused dev dependencies). typescript-eslint 8.72 still requires TypeScript < 6.1 and crashes on 7.0, and Expo SDK 58 recommends TypeScript ~6.0.3.
**Re-checked 2026-11-14:** No change. eslint-config-expo 58.0.4 and eslint-plugin-react 7.37.5 are still the latest releases, and eslint-plugin-react accepts ESLint up to 9 only. typescript-eslint 8.72.2 still requires TypeScript < 6.1.
**Re-checked 2026-11-19:** No change. ESLint 10.15.0 is out, but eslint-config-expo 58.0.4 and eslint-plugin-react 7.37.5 are still the latest releases. typescript-eslint 8.73.0 still requires TypeScript < 6.1.
**Added:** 2026-10-23 via Expo SDK 58 upgrade

### Clear the remaining npm audit advisories
**Priority:** P3
**What:** `npm audit` reports 31 moderate and low advisories from three packages: glob <= 14.0.1 (fixed in 14.0.2), minimatch < 11.0.1 (fixed in 11.0.1) and deepmerge 4.2.0-4.3.1 (no fix). Jest 30.5, the Expo CLI and `@expo/fingerprint`, and typescript-eslint use them at build and test time only, and they request glob ^10/^13 and minimatch ^9/^10. Overriding them to the new majors would change the API under those tools. Update when Jest, Expo and typescript-eslint move to the fixed majors.
**Re-checked 2026-11-14:** 28 advisories remain. Expo CLI 58.1.20 no longer uses glob. Jest 30.5.2, `@expo/fingerprint` 0.21.10 and typescript-eslint 8.72 still request glob ^10/^13 and minimatch ^9/^10.
**Re-checked 2026-11-19:** 27 advisories remain, all moderate. npm no longer reports deepmerge. typescript-eslint 8.73.0 (2026-11-16) requests minimatch ^11.0.1, and `npm audit fix` then leaves 22. It is held until its minimatch 11.0.9 dependency is three days old. Jest 30.5.2 and `@expo/fingerprint` still request the old majors.
**Added:** 2026-11-06 via dependency sweep

### Derive import-validation enum whitelists from canonical arrays
**Priority:** P3
**What:** `VALID_AUDIO_TONES` / `VALID_EXERCISE_TYPES` / `VALID_SESSION_STATUSES` in `lib/importValidation.ts` manually re-enumerate union types; adding a new enum member without updating the Set silently strips valid values on import. Derive type and runtime list from one `as const` array.
**Added:** 2026-06-10 via /ship maintainability review

### Set up ESLint
**Priority:** P3
**What:** `npm run lint` calls eslint but no eslint dependency or config exists in the repo — the script has never worked.
**Added:** 2026-06-10 via /ship

## Completed

### Repair the Playwright e2e suite (stale Signal-migration locators)
**Completed:** v0.3.1.0 (2026-06-10) — 12 failing tests root-caused to Signal-migration locator drift; all test-only fixes, no app bugs found. Locators deduped into e2e/helpers.ts; review pass also fixed four pre-existing vacuous assertions. Suite now 72/72 across chromium/firefox/webkit (three dead per-theme tests collapsed into one that exercises the theme picker, per the open "Workout theme" TODO).

### Reduce Motion Accessibility Setting
**Completed:** feature/todo-batch (2026-04-02)

### Extend Narrative Arc to Light and Interval-Color Themes
**Completed:** feature/todo-batch (2026-04-02)

### Configurable Get-Ready Countdown
**Completed:** feature/todo-batch (2026-04-02)

### Session History Export + Import
**Completed:** feature/todo-batch (2026-04-02)
