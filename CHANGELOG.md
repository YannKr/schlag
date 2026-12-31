# Changelog

## [0.3.5.1] - 2027-01-01

### Fixed
- **Web: the first beep plays when the sound device is slow to start.** The app opened the device at the moment the first beep was due. A device that needs more than half a second, which can include Bluetooth headphones, lost that beep. The app now opens it when GET READY starts.

## [0.3.5.0] - 2027-01-01

### Changed
- **Web: the voice countdown plays recorded clips.** "3", "2", "1", "Halfway" and "Next: ..." no longer use the browser's system speech, which makes a noise in Firefox and ignores tab mute and the beep volume. The clips play through the same output as the beeps, on time, also in a background tab and offline. Each word starts just after its beep.
- Web: interval names from the built-in templates are spoken. Any other name is announced as "Next up". An interval shorter than 5 seconds is not announced, because the countdown would talk over it.
- Web: the voice picker is gone from Settings, and the beep volume also sets the voice volume. The mobile app still uses the system voice.
- `npm run deploy` publishes the new script first and the page that uses it second (`scripts/deploy-web.mjs`). In one step, an early visitor could make Cloudflare cache a wrong file under the script's address, which took the site down for a few minutes during this release.

### Added
- `scripts/make-voice-clips.mjs` makes the clips with Kokoro-82M (Apache-2.0 weights) through OpenRouter.

## [0.3.4.2] - 2027-01-01

### Fixed
- **Firefox: beeps are no longer cut off with a click.** The limiter added in 0.3.4.0 delays the sound by 6 ms, and Firefox drops what is left in that delay when a tone ends. Every beep stopped in the middle of its wave, and the rest played before the next beep. A soft clip with no delay replaces the limiter. The volume is the same.
- **Firefox: no system speech during a workout.** The system voice makes a noise around spoken cues there. The beeps and the display still give every cue. Recorded clips will replace it.

### Changed
- The audio output tests also run in Firefox, make no sound, and fail when a tone is cut off.

## [0.3.4.1] - 2026-12-25

### Fixed
- **Starting a workout no longer erases your workout history.** Every save writes the whole list, but the history was loaded only by the History tab. A workout started before opening that tab replaced all stored sessions with the new one. Sessions lost this way cannot be recovered unless you exported them.
- **Saving a sequence no longer erases your library.** The same fault: the library was loaded only by the library screen, so using a template or saving from the builder right after a reload on that page replaced every stored sequence.
- **A workout opened by its address, or reloaded, starts.** It used to show "Sequence not found", because the library was not loaded.
- Export history in Settings includes all sessions, also when History has not been opened.

### Changed
- The app loads the settings, the library and the history before the first screen shows, and every action that saves loads its data first if nothing has.

### Added
- Tests that run every saving action on a store that was not loaded, and browser tests of the four cases above (`e2e/data-loss.spec.ts`).

## [0.3.4.0] - 2026-12-04

### Changed
- **One plan decides every beep.** A new cue plan (`lib/timer/cuePlan.ts`) gives each tone of a workout an absolute time, with one tone for each moment. It replaces three separate filters in the timer loop that removed beeps after the timer had made them. A countdown beep that would land on the start of its own interval (an interval of 3 seconds or less) is now left out.
- **Web: beeps are scheduled on the audio clock.** The app schedules the tones of the next five minutes ahead of time and keeps them in step with pause, resume, skip and stop. In the test build each beep starts within 10 ms of its planned time. Before, a beep started on the animation frame that noticed it was due.
- **Web: beeps play in a background tab.** A background tab gets no animation frames, so the old loop stopped there and the workout went silent. The scheduled tones do not need animation frames, and a one-second timer keeps the plan moving. Tested with animation frames turned off, not in a real background tab.
- **Web: all tones go through one output bus with a limiter.** Tones that overlap (for example two quick skips) can no longer clip. One beep now peaks about 3 dB under full scale, so beeps are slightly quieter than before at the same volume setting.
- **Web: Mute silences a tone that is already playing.** Before, the tone finished first.

### Fixed
- **Firefox: the first beep of a workout plays.** The audio context was still starting when the first beep was due, and the beep was dropped. The plan now waits for the context and then plays the beep.
- Skipping out of the last interval no longer leaves a completion flourish to play at the time the interval would have ended.

### Added
- End-to-end tests of the real audio output (`e2e/audio.spec.ts`, Chromium). They record what the app sends to the Web Audio destination during a workout and fail when a cue is missing, doubled, late by more than 10 ms or over full scale, when words are spoken with the voice countdown off, or when the cues need animation frames.

### Removed
- `AudioEngine.playIntervalStart`, `playCountdown`, `playIntervalEnd`, `playWorkoutComplete` and `playHalfway`. `AudioEngine.syncCues` plays the plan instead. The custom end-of-interval audio path that only `playIntervalEnd` could reach, and that nothing called, went with them.

## [0.3.3.4] - 2026-12-04

### Fixed
- **The beeps at an interval boundary no longer distort.** When one work interval followed another, the end double-beep and the start beep of the next interval played at the same time. Both are 440 Hz at full scale, so their sum reached 1.86 times full scale and the output clipped it (21% harmonic distortion, measured on the web build). It sounded like a broken speaker. The start beep is now left out when it would play within 250 ms of the end double-beep. The start beep still plays after a rest and when you continue by hand.
- **Firefox no longer makes a noise when a workout starts.** On the Start tap the app speaks one silent space to load the voice. Firefox gives that utterance to the system voice, which plays it as a short glitch even at zero volume, and muting the tab does not stop it. Firefox does not need this step, so the app skips it there. Other browsers keep it.

## [0.3.3.3] - 2026-11-19

### Changed
- Playwright is on 1.65.1. In the lockfile, postcss is on 8.5.33, react-fast-compare on 3.2.3 and noxcturnal on 0.1.14. The last sweep held these releases because they were less than three days old.
- Held back because the releases are less than three days old: Expo 58.0.26, expo-file-system 58.0.14, expo-router 58.0.32, expo-sqlite 58.0.18 and jest-expo 58.0.15 (all from 2026-11-17), and typescript-eslint 8.73.0, which needs minimatch 11.0.9 from 2026-11-16. Until the Expo releases are installed, `expo-doctor` reports 19 of 20 checks, because it asks for them.
- Still held back: React 19.3.1, react-native-gesture-handler 3.5, react-native-svg 15.16.1, react-native-reanimated 4.8 and react-native-worklets 0.14 (Expo SDK 58 pins earlier releases), ESLint 10 and TypeScript 7 (the Expo lint tooling cannot run them yet), and MediaPipe Tasks Vision 0.10.34 (1.2.3 still sends usage metrics with no opt-out).

### Security
- `npm audit` reports 27 moderate advisories and no high-severity advisories. They are in glob and minimatch, which only Jest, the Expo tooling and typescript-eslint use at build and test time. typescript-eslint 8.73.0 moves to a fixed minimatch release and will clear five of them (see TODOS.md).

## [0.3.3.2] - 2026-11-14

### Changed
- Expo and its packages are on the latest Expo SDK 58 patch releases: Expo 58.0.25, expo-router 58.0.31, expo-notifications 58.1.9, expo-sqlite 58.0.17 and eleven other Expo packages. expo-sqlite 58.0.17 fixes a native bug: after one statement failed with `database is locked`, every later transaction on that connection failed too.
- Still held back: Playwright 1.65.1 (one day old, and its two fixes do not apply to this project), React 19.3.1, react-native-gesture-handler 3.5, react-native-svg 15.16.1 and react-native-worklets 0.13.1 (Expo SDK 58 pins earlier releases), ESLint 10 and TypeScript 7 (the Expo lint tooling cannot run them yet), and MediaPipe Tasks Vision 0.10.34 (1.2.3 still sends usage metrics with no opt-out).

### Security
- `npm audit` reports 28 moderate and low advisories, one fewer than before this update, and no high-severity advisories. The Expo CLI no longer uses glob. The advisories that remain are in glob, minimatch and deepmerge, which only Jest, the Expo tooling and typescript-eslint use at build and test time (see TODOS.md).

## [0.3.3.1] - 2026-11-06

### Fixed
- **The nightly WebKit end-to-end tests pass again on GitHub's Ubuntu 26.04 runners.** GitHub is moving `ubuntu-latest` from Ubuntu 24.04 to 26.04, one run at a time. The Playwright browser cache key held only "Linux", the browser name and the lockfile hash, so a WebKit build downloaded on 24.04 was restored on 26.04. There it cannot start, because it needs ICU 74 (`libicudata.so.74`) and 26.04 ships ICU 78. The key now also holds the OS release, the CPU architecture and the Playwright version, so each runner image gets its own browser builds. Playwright has shipped a separate WebKit build for Ubuntu 26.04 since 1.61.

### Changed
- Every dependency is on the latest release that Expo SDK 58 allows: Expo 58.0.23 and the other Expo SDK 58 patch releases, React Native 0.88.1, react-native-safe-area-context 5.11.1, react-native-screens 4.30.1, Playwright 1.65.0 and zustand 5.1.0.
- CI runs on Node 26, which became the LTS release on 2026-10-28. Expo SDK 58 supports it.
- Still held back: React 19.3.1, react-native-gesture-handler 3.5, react-native-svg 15.16.1 and react-native-worklets 0.13.1 (Expo SDK 58 pins earlier releases), ESLint 10 and TypeScript 7 (the Expo lint tooling cannot run them yet), and MediaPipe Tasks Vision 0.10.34 (1.2.2 still sends usage metrics with no opt-out).

### Security
- `npm audit` no longer reports high-severity advisories. The node-forge and zod advisories came in through the Expo CLI and are fixed in Expo 58.0.23. 31 moderate and low advisories remain, in glob, minimatch and deepmerge. Only Jest, the Expo CLI and typescript-eslint use these packages, at build and test time, and none of them ships in the app. For glob and minimatch, the fixes are new major releases that those tools do not accept yet. deepmerge has no fixed release (see TODOS.md).

## [0.3.3.0] - 2026-10-23

### Changed
- **Upgraded to Expo SDK 58** (React Native 0.88, React 19.3) and moved every other dependency to its latest version. The exceptions are packages that Expo SDK 58 pins to an earlier release, ESLint 10 and TypeScript 7, which the Expo lint and test tooling cannot run yet, and MediaPipe (below).
- **MediaPipe Tasks Vision stays at 0.10.34 on purpose.** Version 1.1.0 added "stats logging to Web Tasks": it sends usage metrics to Google every 60 seconds and has no option to turn this off. Rep tracking gains nothing from 1.x. A new test keeps the site's Content-Security-Policy from ever allowing connections beyond the exact sources the app needs.
- The web app still ships as one JavaScript bundle. Expo SDK 58 splits each screen into its own file by default, which would leave screens you have not opened yet unavailable offline.
- Native beep files are written to disk before their players load. Expo SDK 58 made file writes asynchronous.
- CI runs on Node 24 (LTS).

## [0.3.2.0] - 2026-09-22

### Changed
- **Upgraded to Expo SDK 57** (React Native 0.86, React 19.2.3, TypeScript 6.0). Android builds target API level 36 (Android 16), which Google Play requires for new apps and updates from August 31, 2026.
- **Native beeps now play through expo-audio.** expo-av is unmaintained and was removed. Tones are generated once per launch into the app cache and pre-loaded, and the audio session still plays with the iOS ringer switch off and mixes with the user's music instead of pausing it.
- The Android app no longer requests the legacy external storage permissions. Importing and exporting files uses the system picker, which needs no storage permission.
- The Android adaptive icon now uses the dedicated foreground, background and monochrome (themed icon) assets. The app config was also moved off fields Expo removed, so `expo-doctor` passes all checks.

## [0.3.1.0] - 2026-06-10

### Fixed
- **The end-to-end test suite works again** — 12 of 26 tests had been failing since the Signal design migration because they looked for UI that no longer exists (e.g. a "Schlag" header text the empty library never renders). All locators now match the real screens, shared between specs via a new `e2e/helpers.ts` so the next copy tweak is a one-file fix. Suite: 72/72 passing across Chromium, Firefox, and WebKit.
- Several tests that could pass while the feature was broken were strengthened: the timer-precision test now fails on a frozen timer, the storage-quota test actually listens for errors before triggering them, stopping a workout is asserted end-to-end (confirm dialog → back at library), and the get-ready screen assertions can no longer be satisfied by the library screen mounted underneath.
- Three obsolete per-theme workout rendering tests (the workout screen no longer reads the theme setting) were collapsed into one honest test that exercises the still-shipping theme picker in Settings.

## [0.3.0.0] - 2026-06-10

### Added
- **Import your sequences and history — everywhere.** The Import buttons in Settings now work on every platform: a JSON file picker on web, and the system document picker on iOS/Android (sequences and workout history). Imports merge (new items added, existing ones never overwritten), enforce the 10 MB file limit before reading, and run every entry through a strict sanitizer — durations clamped to valid ranges, names/notes truncated to their limits, colors validated against the 12-color palette, unknown fields dropped. A corrupt or malicious file can no longer crash the timer or sneak garbage into your library.
- **Workout cues keep coming when you switch apps.** Backgrounding mid-workout now schedules OS notifications at every upcoming interval boundary ("Next: Squats" … "Workout complete 🎉"), so a locked phone still tells you when to switch. Returning to the app cancels them and the in-app audio takes over. If you muted the workout (M key), the notifications stay silent too.
- **The web app works offline.** A service worker caches the app shell and static assets, so schlag loads without a connection after the first visit (your data was always local). Deploys still arrive instantly when online — pages are fetched network-first.
- **Keyboard shortcuts now actually work** on the web workout screen — the shortcut system existed but was never wired up. Space (pause/resume), N/→ (skip), Escape (stop), E (expand/collapse the up-next timeline), M (mute everything, with an on-screen MUTED indicator), and ? (shortcut overlay).

### Changed
- **Schlag is free. Full stop.** All Pro/monetization scaffolding is gone: every template is available to everyone, and the Pro section, "Restore Purchase" placeholder, and pro-gating code were removed.
- "Keep screen awake" in Settings now actually controls the workout-screen wake lock (it was previously always on regardless of the toggle).

### Fixed
- **The timer now fast-forwards correctly after long backgrounding.** Previously the engine could only advance one interval no matter how long the app was away — reopening after two minutes of a Tabata showed you stuck near where you left. The engine now lands on the mathematically correct interval, round, and remaining time, in exact agreement with the scheduled notifications.
- Pressing Space during the get-ready countdown or after a workout finished no longer corrupts the session log with phantom pause entries.
- The workout screen no longer re-registers its keyboard listener 60 times per second (performance fix on the most timing-sensitive screen).
- A rapid background/foreground flip can no longer leave stale or duplicate notifications scheduled (operations are now serialized with a generation counter).
- Importing a file with a negative repeat count no longer flips the sequence into infinite mode.
- The service worker refuses to cache redirected or cross-origin responses (captive-portal poisoning protection) and prunes old cached assets across deploys.

### Security
- `@mediapipe/tasks-vision` is pinned to an exact version with a guard test that fails if the npm package and the hardcoded WASM CDN URL ever drift apart.
- `npm audit`: 0 vulnerabilities (cleared the `shell-quote` advisory).

## [0.2.1.1] - 2026-05-22

### Security
- **Cloudflare Pages security headers.** Added `public/_headers` with strict Content-Security-Policy (allow-listing only the CDN origins MediaPipe actually uses at runtime), HSTS with 2-year max-age and preload, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, a tight `Permissions-Policy` (camera=self; mic/geo/payment denied), and Cross-Origin-Opener/Resource-Policy. Defense in depth for any future XSS bug.
- **Subresource Integrity on third-party CSS.** The Expo HTML shell now loads DSEG7 from the static (non-minified) jsdelivr file with a sha384 `integrity` hash and `crossorigin="anonymous"`, so a jsdelivr compromise can't silently swap the stylesheet.
- **Eliminated all dependency vulnerabilities.** `npm audit` went from 22 advisories (1 critical, 4 high, 16 moderate, 1 low) to **0**. Path: ran `npm audit fix` for the real CVEs, then added a top-level `uuid: ^13.0.0` override to clear the remaining 11 phantom alerts (one upstream `uuid <11.1.1` bounds-check CVE that only affects `uuid.v3/v5/v6`+buf, propagated through the dep tree even though only `uuid.v4` is used).
- **Hardened JSON import validation.** `importSessions` now rejects entries with the wrong shape for `pauses` or `sequence_snapshot` (was: bare 4-field check, then spread the rest), and `getMostUsedSequence` no longer dereferences a snapshot that `pruneOldSessions` set to `null` after 90 days.
- **.wrangler/ added to .gitignore** so Wrangler's local build/auth cache can't be accidentally committed if it grows.

## [0.2.1.0] - 2026-05-03

### Added
- **Pick your own TTS voice.** Settings → Voice opens a list of every English voice on your device, sorted with Enhanced quality first. Tapping a voice previews "3, 2, 1" so you hear the change before saving. The chosen voice is used for countdown numbers and "Next: …" callouts.
- Cold-start TTS prewarm on native (iOS/Android) at app launch, and a re-prewarm whenever the selected voice changes. Trims 50–300 ms off the first countdown utterance of a workout.
- 27 new unit tests covering AudioEngine — platform routing, init idempotency, web AudioContext unlock, every fire-and-forget tone, voice toggles, and cleanup.

### Changed
- **Web countdowns now warm up faster.** The first time you tap "Start Workout" on the web, the TTS engine prewarms on that same gesture (which is the only moment a browser will let it run). Previously web silently no-oped the cold-start prewarm and you ate the full load-time hit on the first countdown.

## [0.2.0.0] - 2026-04-20

### Changed
- **Signal design system.** Full visual refresh across every screen: library, builder, workout, history, settings. New Swiss-editorial palette (warm paper `#FAFAF7`, ink `#141416`, vermillion accent `#EA2F14`) with a typography system built on Inter + JetBrains Mono (DSEG7 for seven-segment timer digits).
- **Interval palette.** 12 colorblind-retuned hues paired with non-color glyphs (circle, triangle, square, etc.) for redundant encoding — color-deficient users can still tell intervals apart at a glance.
- **Workout screen.** Redesigned countdown and progress UI. Cleaner hierarchy, bigger timer, less chrome.
- **Tabs.** New Signal-styled bottom tab bar with a thin top-rule active indicator.
- **Splash/icon.** Background updated to paper tone to match the new palette.

### Added
- New `Wordmark` and `Glyph` components for the identity system.
- Web HTML shell (`app/+html.tsx`) that preloads Inter, JetBrains Mono, and DSEG7 fonts and sets the paper background at the document level to prevent white flash on load.
- `react-native-svg` for glyph rendering.

### Fixed
- Bottom tab labels (Library/History/Settings) no longer clip below the viewport on Firefox. Root cause: `html`/`body`/`#root` had no explicit height, and the navigator's tab bar container was shorter than the tablist's natural height.

## [0.1.0.0] - 2026-04-11

### Added
- **Camera rep tracking (web).** Point your webcam at yourself during a workout and Schlag counts your reps automatically. Uses MediaPipe pose estimation to track joint angles at 15fps, with exercise-specific profiles for squat, deadlift, bench/push-up, curl, overhead press, and row. Phone propped up, camera on, reps counted. No cloud, no subscription, all on-device.
- **Exercise type picker in the sequence builder.** Each interval can now be mapped to an exercise type (squat, curl, etc.) so the camera knows which joints to track. "No tracking" option disables camera for warm-ups, rest, or unsupported exercises.
- **Camera settings.** Enable/disable camera and camera preview from Settings (web-only section). Camera is off by default.
- **Rep count display on workout screen.** Large green rep counter below the progress bar during work intervals with an exercise type set. Camera pip overlay in the top-right corner shows the live feed with tracking status.

### Technical
- Pure-function rep counting engine with 5-frame angle smoothing, 15-degree hysteresis, and confidence gating. Handles inverted exercises (overhead press) automatically.
- Web: MediaPipe PoseLandmarker via `@mediapipe/tasks-vision` with GPU-to-CPU fallback.
- Native: stub files in place. Camera rep tracking is web-only in phase 1.
- 19 new unit tests covering angle calculation, exercise profiles, and the rep counter state machine.
