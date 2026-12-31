/**
 * Unit tests for AudioEngine — orchestrates tones and speech.
 *
 * All collaborators (ToneGenerator, ToneGeneratorWeb, SpeechEngine) are
 * mocked; we assert on call shape, not actual audio output. Platform.OS
 * is exposed via a getter so individual tests can flip between native and
 * web branches.
 */

// ---------------------------------------------------------------------------
// Mocks (must be declared before imports)
// ---------------------------------------------------------------------------

let mockPlatformOS: 'ios' | 'android' | 'web' = 'ios';

jest.mock('react-native', () => ({
  Platform: {
    get OS() {
      return mockPlatformOS;
    },
  },
}));

const mockToneInit = jest.fn<Promise<void>, []>();
const mockTonePlay = jest.fn<Promise<void>, [string, number?]>();
const mockToneCleanup = jest.fn<Promise<void>, []>();

jest.mock('@/lib/audio/toneGenerator', () => ({
  ToneGenerator: jest.fn().mockImplementation(() => ({
    initialize: mockToneInit,
    playTone: mockTonePlay,
    cleanup: mockToneCleanup,
  })),
}));

const mockWebInit = jest.fn<Promise<void>, []>();
const mockWebPlay = jest.fn<Promise<void>, [string, number?]>();
const mockWebCleanup = jest.fn<Promise<void>, []>();
const mockWebUnlock = jest.fn<void, []>();
const mockWebSync = jest.fn<boolean, [unknown[], number, number]>();
const mockWebSetVolume = jest.fn<void, [number]>();

jest.mock('@/lib/audio/toneGenerator.web', () => {
  // Real class so AudioEngine's `instanceof ToneGeneratorWeb` check works.
  class FakeToneGeneratorWeb {
    initialize = mockWebInit;
    playTone = mockWebPlay;
    cleanup = mockWebCleanup;
    unlockAudioContext = mockWebUnlock;
    syncSchedule = mockWebSync;
    setVolume = mockWebSetVolume;
  }
  return { ToneGeneratorWeb: FakeToneGeneratorWeb };
});

const mockSpeakCountdown = jest.fn();
const mockSpeakNext = jest.fn();
const mockSpeakHalfway = jest.fn();
const mockSpeechStop = jest.fn();
const mockPrewarm = jest.fn();

jest.mock('@/lib/audio/speechEngine', () => {
  // Function-based "class" so we can attach a static method (`prewarm`) and
  // still support `new` instantiation. The factory runs at module load,
  // BEFORE this file's top-level mock consts are initialized — so prewarm is
  // wired through a closure that reads `mockPrewarm` lazily at call time.
  const FakeSpeechEngine = function () {
    return {
      speakCountdown: (...args: unknown[]) => mockSpeakCountdown(...args),
      speakNextInterval: (...args: unknown[]) => mockSpeakNext(...args),
      speakHalfway: (...args: unknown[]) => mockSpeakHalfway(...args),
      stop: (...args: unknown[]) => mockSpeechStop(...args),
    };
  } as unknown as {
    new (): unknown;
    prewarm: (...args: unknown[]) => unknown;
  };
  FakeSpeechEngine.prewarm = (...args: unknown[]) => mockPrewarm(...args);
  return { SpeechEngine: FakeSpeechEngine };
});

let mockSelectedVoiceId: string | null | undefined = null;
let mockBeepVolume: unknown = 1;
jest.mock('@/stores/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      settings: {
        selectedVoiceId: mockSelectedVoiceId,
        beepVolume: mockBeepVolume,
      },
    }),
  },
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { AudioEngine } from '@/lib/audio/audioEngine';

beforeEach(() => {
  jest.clearAllMocks();
  mockPlatformOS = 'ios';
  mockSelectedVoiceId = null;
  mockBeepVolume = 1;
  mockToneInit.mockResolvedValue(undefined);
  mockTonePlay.mockResolvedValue(undefined);
  mockToneCleanup.mockResolvedValue(undefined);
  mockWebInit.mockResolvedValue(undefined);
  mockWebPlay.mockResolvedValue(undefined);
  mockWebCleanup.mockResolvedValue(undefined);
  mockWebSync.mockReturnValue(true);
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** The mocked current time. */
const NOW = 1_000_000;

/** A planned cue `offsetMs` from now. */
function cue(id: string, offsetMs: number, tone = 'intervalStart') {
  return { id, atMs: NOW + offsetMs, tone } as import('@/lib/timer/cuePlan').PlannedCue;
}

// Flush a pending microtask so fire-and-forget `.catch` chains run before
// the test body returns.
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

// ---------------------------------------------------------------------------

describe('AudioEngine constructor', () => {
  it('routes to the native tone generator on iOS', async () => {
    mockPlatformOS = 'ios';
    const engine = new AudioEngine();
    await engine.initialize();
    expect(mockToneInit).toHaveBeenCalledTimes(1);
    expect(mockWebInit).not.toHaveBeenCalled();
  });

  it('routes to the web tone generator on web', async () => {
    mockPlatformOS = 'web';
    const engine = new AudioEngine();
    await engine.initialize();
    expect(mockWebInit).toHaveBeenCalledTimes(1);
    expect(mockToneInit).not.toHaveBeenCalled();
  });
});

describe('AudioEngine.initialize', () => {
  it('initializes the underlying tone generator on first call', async () => {
    const engine = new AudioEngine();
    await engine.initialize();
    expect(mockToneInit).toHaveBeenCalledTimes(1);
  });

  it('is idempotent — repeated calls do not re-initialize', async () => {
    const engine = new AudioEngine();
    await engine.initialize();
    await engine.initialize();
    expect(mockToneInit).toHaveBeenCalledTimes(1);
  });
});

describe('AudioEngine.unlockWebAudio', () => {
  it('unlocks AudioContext and prewarms TTS on web with the active voice', () => {
    mockPlatformOS = 'web';
    mockSelectedVoiceId = 'voice-X';
    const engine = new AudioEngine();
    engine.unlockWebAudio();

    expect(mockWebUnlock).toHaveBeenCalledTimes(1);
    expect(mockPrewarm).toHaveBeenCalledWith('voice-X');
  });

  it('reads the active voice fresh on every call', () => {
    mockPlatformOS = 'web';
    mockSelectedVoiceId = 'voice-A';
    const engine = new AudioEngine();
    engine.unlockWebAudio();
    expect(mockPrewarm).toHaveBeenLastCalledWith('voice-A');

    mockSelectedVoiceId = 'voice-B';
    engine.unlockWebAudio();
    expect(mockPrewarm).toHaveBeenLastCalledWith('voice-B');
  });

  it('passes through null voice when no voice is selected', () => {
    mockPlatformOS = 'web';
    mockSelectedVoiceId = null;
    const engine = new AudioEngine();
    engine.unlockWebAudio();
    expect(mockPrewarm).toHaveBeenCalledWith(null);
  });

  it('skips the TTS prewarm on Firefox, where the silent utterance is audible', () => {
    mockPlatformOS = 'web';
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) Gecko/20100101 Firefox/150.0' },
      configurable: true,
    });
    try {
      const engine = new AudioEngine();
      engine.unlockWebAudio();

      expect(mockWebUnlock).toHaveBeenCalledTimes(1);
      expect(mockPrewarm).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it('speaks no workout cue on Firefox, where system speech makes a noise', () => {
    mockPlatformOS = 'web';
    const speak = [mockSpeakCountdown, mockSpeakHalfway, mockSpeakNext];
    speak.forEach((mock) => mock.mockClear());
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/150.0' },
      configurable: true,
    });
    try {
      const engine = new AudioEngine();
      engine.speakCountdown(3, true);
      engine.speakHalfway(true);
      engine.speakNextInterval('Squat', true);

      speak.forEach((mock) => expect(mock).not.toHaveBeenCalled());
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it('is a no-op on native platforms', () => {
    mockPlatformOS = 'ios';
    const engine = new AudioEngine();
    engine.unlockWebAudio();
    expect(mockWebUnlock).not.toHaveBeenCalled();
    expect(mockPrewarm).not.toHaveBeenCalled();
  });
});

describe('AudioEngine.syncCues on native', () => {
  it('plays a cue that is due', () => {
    const engine = new AudioEngine();
    engine.syncCues([cue('a', 0)]);
    expect(mockTonePlay).toHaveBeenCalledWith('intervalStart', 1);
  });

  it('pre-fires a cue up to 50 ms ahead, and no earlier', () => {
    const engine = new AudioEngine();
    engine.syncCues([cue('a', 50, 'countdown3'), cue('b', 51, 'countdown2')]);
    expect(mockTonePlay).toHaveBeenCalledTimes(1);
    expect(mockTonePlay).toHaveBeenCalledWith('countdown3', 1);
  });

  it('plays each cue once however often the plan repeats it', () => {
    const engine = new AudioEngine();
    engine.syncCues([cue('a', 0)]);
    engine.syncCues([cue('a', 0)]);
    engine.syncCues([]);
    engine.syncCues([cue('a', 0)]);
    expect(mockTonePlay).toHaveBeenCalledTimes(1);
  });

  it('does not replay a played cue whose time moved (pause and resume)', () => {
    const engine = new AudioEngine();
    engine.syncCues([cue('a', 0)]);
    engine.syncCues([cue('a', -200)]);
    expect(mockTonePlay).toHaveBeenCalledTimes(1);
  });

  it('still remembers recent cues after many have played', () => {
    const engine = new AudioEngine();
    for (let i = 0; i < 300; i++) engine.syncCues([cue(`c${i}`, 0)]);
    mockTonePlay.mockClear();
    engine.syncCues([cue('c299', 0)]);
    expect(mockTonePlay).not.toHaveBeenCalled();
  });

  it('passes the stored beep volume, read fresh on every call', () => {
    mockBeepVolume = 0.3;
    const engine = new AudioEngine();
    engine.syncCues([cue('a', 0)]);
    expect(mockTonePlay).toHaveBeenLastCalledWith('intervalStart', 0.3);

    mockBeepVolume = 0.8;
    engine.syncCues([cue('b', 0, 'workoutComplete')]);
    expect(mockTonePlay).toHaveBeenLastCalledWith('workoutComplete', 0.8);
  });

  it('clamps a volume outside 0..1', () => {
    const engine = new AudioEngine();
    mockBeepVolume = 7;
    engine.syncCues([cue('a', 0)]);
    expect(mockTonePlay).toHaveBeenLastCalledWith('intervalStart', 1);

    mockBeepVolume = -2;
    engine.syncCues([cue('b', 0)]);
    expect(mockTonePlay).toHaveBeenLastCalledWith('intervalStart', 0);
  });

  it('falls back to full scale when the stored volume is not a number', () => {
    const engine = new AudioEngine();
    mockBeepVolume = undefined;
    engine.syncCues([cue('a', 0)]);
    expect(mockTonePlay).toHaveBeenLastCalledWith('intervalStart', 1);

    mockBeepVolume = Number.NaN;
    engine.syncCues([cue('b', 0)]);
    expect(mockTonePlay).toHaveBeenLastCalledWith('intervalStart', 1);
  });

  it('swallows tone playback errors', async () => {
    mockTonePlay.mockRejectedValueOnce(new Error('boom'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const engine = new AudioEngine();
    expect(() => engine.syncCues([cue('a', 0)])).not.toThrow();
    await flushMicrotasks();
    expect(warn).toHaveBeenCalled();
  });

  it('reports the plan as handled', () => {
    expect(new AudioEngine().syncCues([cue('a', 5000)])).toBe(true);
  });
});

describe('AudioEngine.syncCues on web', () => {
  beforeEach(() => {
    mockPlatformOS = 'web';
  });

  it('hands the whole plan to the web scheduler with the time and volume', () => {
    mockBeepVolume = 0.4;
    const plan = [cue('a', 0), cue('b', 60_000, 'intervalEnd')];
    new AudioEngine().syncCues(plan);

    expect(mockWebSync).toHaveBeenCalledWith(plan, NOW, 0.4);
    expect(mockWebPlay).not.toHaveBeenCalled();
  });

  it('reports when the audio context is not ready', () => {
    mockWebSync.mockReturnValue(false);
    expect(new AudioEngine().syncCues([cue('a', 0)])).toBe(false);
  });

  it('schedules at zero volume while muted', () => {
    const engine = new AudioEngine();
    engine.setMuted(true);
    engine.syncCues([cue('a', 0)]);
    expect(mockWebSync).toHaveBeenLastCalledWith(expect.anything(), NOW, 0);
  });
});

describe('AudioEngine.playPauseClick', () => {
  it('plays the pauseClick tone', () => {
    const engine = new AudioEngine();
    engine.playPauseClick();
    expect(mockTonePlay).toHaveBeenCalledWith('pauseClick', 1);
  });
});

describe('AudioEngine.speakCountdown', () => {
  it('speaks the number when voice is enabled, and plays no tone', () => {
    const engine = new AudioEngine();
    engine.speakCountdown(2, true);
    expect(mockSpeakCountdown).toHaveBeenCalledWith(2);
    expect(mockTonePlay).not.toHaveBeenCalled();
  });

  it('says nothing when voice is disabled', () => {
    const engine = new AudioEngine();
    engine.speakCountdown(3, false);
    expect(mockSpeakCountdown).not.toHaveBeenCalled();
  });
});

describe('AudioEngine.speakHalfway', () => {
  it('speaks "Halfway" when voice is enabled, and plays no tone', () => {
    const engine = new AudioEngine();
    engine.speakHalfway(true);
    expect(mockSpeakHalfway).toHaveBeenCalledTimes(1);
    expect(mockTonePlay).not.toHaveBeenCalled();
  });

  it('says nothing when voice is disabled', () => {
    const engine = new AudioEngine();
    engine.speakHalfway(false);
    expect(mockSpeakHalfway).not.toHaveBeenCalled();
  });
});

describe('AudioEngine.speakNextInterval', () => {
  it('speaks the next interval name when voiceEnabled is true', () => {
    const engine = new AudioEngine();
    engine.speakNextInterval('Squat', true);
    expect(mockSpeakNext).toHaveBeenCalledWith('Squat');
  });

  it('does nothing when voiceEnabled is false', () => {
    const engine = new AudioEngine();
    engine.speakNextInterval('Squat', false);
    expect(mockSpeakNext).not.toHaveBeenCalled();
  });
});

describe('AudioEngine.stopSpeech', () => {
  it('stops the underlying speech engine', () => {
    const engine = new AudioEngine();
    engine.stopSpeech();
    expect(mockSpeechStop).toHaveBeenCalledTimes(1);
  });
});

describe('AudioEngine mute', () => {
  it('starts unmuted', () => {
    const engine = new AudioEngine();
    expect(engine.isMuted()).toBe(false);
  });

  it('reflects setMuted in isMuted', () => {
    const engine = new AudioEngine();
    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
    engine.setMuted(false);
    expect(engine.isMuted()).toBe(false);
  });

  it('stops in-progress speech when muting', () => {
    const engine = new AudioEngine();
    engine.setMuted(true);
    expect(mockSpeechStop).toHaveBeenCalledTimes(1);
  });

  it('plays no tone while muted, and does not play it late after unmuting', () => {
    const engine = new AudioEngine();
    engine.setMuted(true);

    engine.syncCues([cue('a', 0)]);
    engine.playPauseClick();
    expect(mockTonePlay).not.toHaveBeenCalled();

    engine.setMuted(false);
    engine.syncCues([cue('a', 0)]);
    expect(mockTonePlay).not.toHaveBeenCalled();
  });

  it('suppresses voice cues while muted', () => {
    const engine = new AudioEngine();
    engine.setMuted(true);

    engine.speakCountdown(2, true);
    engine.speakHalfway(true);
    engine.speakNextInterval('Squat', true);

    expect(mockSpeakCountdown).not.toHaveBeenCalled();
    expect(mockSpeakHalfway).not.toHaveBeenCalled();
    expect(mockSpeakNext).not.toHaveBeenCalled();
  });

  it('silences the web output bus at once, and restores it on unmute', () => {
    mockPlatformOS = 'web';
    mockBeepVolume = 0.6;
    const engine = new AudioEngine();

    engine.setMuted(true);
    expect(mockWebSetVolume).toHaveBeenLastCalledWith(0);

    engine.setMuted(false);
    expect(mockWebSetVolume).toHaveBeenLastCalledWith(0.6);
  });

  it('restores all cues after unmuting', () => {
    const engine = new AudioEngine();
    engine.setMuted(true);
    engine.setMuted(false);

    engine.syncCues([cue('a', 0)]);
    engine.speakCountdown(1, true);
    engine.speakNextInterval('Squat', true);

    expect(mockTonePlay).toHaveBeenCalledWith('intervalStart', 1);
    expect(mockSpeakCountdown).toHaveBeenCalledWith(1);
    expect(mockSpeakNext).toHaveBeenCalledWith('Squat');
  });
});

describe('AudioEngine.cleanup', () => {
  it('stops speech and cleans up the tone generator', async () => {
    const engine = new AudioEngine();
    await engine.cleanup();
    expect(mockSpeechStop).toHaveBeenCalledTimes(1);
    expect(mockToneCleanup).toHaveBeenCalledTimes(1);
  });

  it('allows initialize to run again after cleanup', async () => {
    const engine = new AudioEngine();
    await engine.initialize();
    await engine.cleanup();
    await engine.initialize();
    expect(mockToneInit).toHaveBeenCalledTimes(2);
  });
});
