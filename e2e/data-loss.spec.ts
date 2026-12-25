import { test, expect, type Page } from '@playwright/test';

import { startWorkout } from './helpers';

/**
 * Saving must never drop what is already stored. Each test opens the app
 * fresh and saves from a screen that is not the one listing that data.
 */

// react-native-mmkv on web: "<instance id>\\<key>" in localStorage.
const SEQUENCES = 'schlag-storage\\schlag.sequences';
const SESSIONS = 'schlag-storage\\schlag.sessions';

const DAY_MS = 24 * 60 * 60 * 1000;

function sequence(id: string, name: string) {
  const at = new Date(Date.now() - 10 * DAY_MS).toISOString();
  return {
    id,
    name,
    description: '',
    repeat_count: 1,
    rest_between_sets_seconds: 0,
    auto_advance: true,
    intervals: [{ id: `${id}-1`, name: 'Work', duration_seconds: 60, color: '#E5484D', note: '' }],
    audio_config: {
      use_voice_countdown: false,
      use_builtin_beeps: false,
      announce_interval_names: false,
      halfway_alert: false,
    },
    created_at: at,
    updated_at: at,
    last_used_at: null,
  };
}

function pastSession(id: string, daysAgo: number) {
  const at = new Date(Date.now() - daysAgo * DAY_MS).toISOString();
  return {
    id,
    sequence_id: 'a',
    sequence_snapshot: sequence('a', 'Leg day'),
    started_at: at,
    ended_at: at,
    status: 'completed',
    stopped_at_interval: null,
    stopped_at_round: null,
    intervals_completed: 1,
    rounds_completed: 1,
    total_active_seconds: 60,
    total_rest_seconds: 0,
    pauses: [],
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };
}

/** Store data from an earlier visit, then open the app at `path`. */
async function openWithData(page: Page, path: string) {
  const data = {
    [SEQUENCES]: [sequence('a', 'Leg day'), sequence('b', 'Push day'), sequence('c', 'Pull day')],
    [SESSIONS]: [pastSession('one', 1), pastSession('two', 2)],
  };
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value));
    }
  }, data);
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}

const stored = (page: Page, key: string): Promise<{ id: string; name?: string }[]> =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), key);

test.describe('Stored data survives a save', () => {
  test('starting a workout before opening History keeps past sessions', async ({ page }) => {
    await openWithData(page, '/');
    await startWorkout(page, 'Leg day');

    await expect
      .poll(async () => (await stored(page, SESSIONS)).map((s) => s.id))
      .toEqual([expect.any(String), 'one', 'two']);
  });

  test('using a template after a reload on that page keeps the library', async ({ page }) => {
    await openWithData(page, '/templates');
    await page.getByRole('button', { name: /^use .* template$/i }).first().click();
    await page.waitForURL(/\/builder\//);

    const ids = (await stored(page, SEQUENCES)).map((s) => s.id);
    expect(ids).toHaveLength(4);
    expect(ids.slice(0, 3)).toEqual(['a', 'b', 'c']);
  });

  test('saving from the builder opened by its address keeps the library', async ({ page }) => {
    await openWithData(page, '/builder/new');
    await page.getByRole('textbox', { name: /sequence name/i }).fill('New one');
    await page.getByRole('button', { name: /save/i }).click();

    await expect
      .poll(async () => (await stored(page, SEQUENCES)).map((s) => s.name))
      .toEqual(['Leg day', 'Push day', 'Pull day', 'New one']);
  });

  test('a workout opened by its address runs and keeps both lists', async ({ page }) => {
    await openWithData(page, '/workout/b');

    await expect.poll(async () => (await stored(page, SESSIONS)).length).toBe(3);
    expect((await stored(page, SEQUENCES)).map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });
});
