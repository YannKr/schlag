/**
 * Zustand store for workout session history (v2).
 *
 * Tracks completed and stopped workout sessions, providing analytics
 * helpers for streaks, weekly/monthly summaries, and work:rest ratios.
 * Every mutation automatically persists the full session list to MMKV.
 */

import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import type { Sequence } from '@/types/sequence';
import type { WorkoutSession, PauseEntry } from '@/types/session';
import { getSessions, saveSessions } from '@/lib/storage';
import { sanitizeSession } from '@/lib/importValidation';

// ---------------------------------------------------------------------------
// Store interface
// ---------------------------------------------------------------------------

export interface SessionStore {
  sessions: WorkoutSession[];
  isLoaded: boolean;

  // Lifecycle
  loadFromStorage: () => void;
  pruneOldSessions: () => void;

  // Start a new session (called when workout begins). Returns session ID.
  startSession: (sequence: Sequence) => string;

  // Update a running session (called periodically during workout).
  updateSession: (sessionId: string, updates: Partial<WorkoutSession>) => void;

  // Complete a session.
  completeSession: (
    sessionId: string,
    data: {
      intervals_completed: number;
      rounds_completed: number;
      total_active_seconds: number;
      total_rest_seconds: number;
    },
  ) => void;

  // Stop a session early.
  stopSession: (
    sessionId: string,
    data: {
      stopped_at_interval: number;
      stopped_at_round: number;
      intervals_completed: number;
      rounds_completed: number;
      total_active_seconds: number;
      total_rest_seconds: number;
    },
  ) => void;

  // Record a pause event.
  addPause: (sessionId: string) => void;

  // Record a resume event.
  recordResume: (sessionId: string) => void;

  // Soft delete (recoverable for 30 days).
  deleteSession: (sessionId: string) => void;

  // Import sessions from JSON. Merges: adds new (by ID), never overwrites existing.
  importSessions: (data: WorkoutSession[]) => { added: number; skipped: number };

  // Get sessions (excluding soft-deleted).
  getActiveSessions: () => WorkoutSession[];

  // Get sessions for a specific date range.
  getSessionsForDateRange: (start: Date, end: Date) => WorkoutSession[];

  // Get sessions grouped by date (YYYY-MM-DD key).
  getSessionsGroupedByDate: () => Map<string, WorkoutSession[]>;

  // Analytics helpers
  getCurrentStreak: () => number;
  getWeekSummary: () => {
    sessions: number;
    activeSeconds: number;
    restSeconds: number;
  };
  getMonthSummary: () => {
    sessions: number;
    activeSeconds: number;
    restSeconds: number;
  };
  getWorkRestRatio: () => number;
  getMostUsedSequence: () => { name: string; count: number } | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Persist the full session array to MMKV and return it (for chaining). */
function persist(sessions: WorkoutSession[]): WorkoutSession[] {
  saveSessions(sessions);
  return sessions;
}

/**
 * Read storage if nothing has yet. Every save writes the whole list, so a
 * change made to a list that was never loaded would replace what is stored.
 * Call this first in every action that saves.
 */
function ensureLoaded(get: () => SessionStore): void {
  if (!get().isLoaded) get().loadFromStorage();
}

/** Deep-clone an object by round-tripping through JSON. */
function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

/** Return current ISO-8601 timestamp. */
function now(): string {
  return new Date().toISOString();
}

/**
 * Extract YYYY-MM-DD using local date components (not UTC).
 *
 * Exported so every screen that groups sessions by day uses this one
 * definition. `toISOString().substring(0, 10)` looks equivalent but shifts
 * the key by a day for anyone east of UTC.
 */
export function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Get the start of today (local time) as a Date. */
function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Get the start of a given day offset from today. */
function startOfDayOffset(daysAgo: number): Date {
  const d = startOfToday();
  d.setDate(d.getDate() - daysAgo);
  return d;
}

/** Get the start of the current week (Monday). */
function startOfWeek(): Date {
  const d = startOfToday();
  const day = d.getDay();
  // getDay() returns 0 for Sunday; shift so Monday = 0.
  const diff = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - diff);
  return d;
}

/** Get the start of the current calendar month. */
function startOfMonth(): Date {
  const d = startOfToday();
  d.setDate(1);
  return d;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useSessionStore = create<SessionStore>((set, get) => ({
  sessions: [],
  isLoaded: false,

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  loadFromStorage: () => {
    const sessions = getSessions();
    set({ sessions, isLoaded: true });
    // Auto-prune on load to keep storage bounded.
    get().pruneOldSessions();
  },

  pruneOldSessions: () => {
    const SOFT_DELETE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;  // 30 days
    const SNAPSHOT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;     // 90 days
    const cutoff = Date.now();

    set((state) => {
      let changed = false;
      const sessions = state.sessions
        .filter((s) => {
          if (!s.deleted_at) return true;
          const expired = cutoff - new Date(s.deleted_at).getTime() >= SOFT_DELETE_RETENTION_MS;
          if (expired) changed = true;
          return !expired;
        })
        .map((s) => {
          if (s.sequence_snapshot && cutoff - new Date(s.created_at).getTime() >= SNAPSHOT_RETENTION_MS) {
            changed = true;
            return { ...s, sequence_snapshot: null };
          }
          return s;
        });

      // Only write to storage if something actually changed.
      if (changed) {
        return { sessions: persist(sessions) };
      }
      return {};
    });
  },

  // -------------------------------------------------------------------------
  // Session CRUD
  // -------------------------------------------------------------------------

  startSession: (sequence) => {
    ensureLoaded(get);
    const id = uuidv4();
    const timestamp = now();

    const session: WorkoutSession = {
      id,
      sequence_id: sequence.id,
      sequence_snapshot: deepClone(sequence),
      started_at: timestamp,
      ended_at: null,
      status: 'in_progress',
      stopped_at_interval: null,
      stopped_at_round: null,
      intervals_completed: 0,
      rounds_completed: 0,
      total_active_seconds: 0,
      total_rest_seconds: 0,
      pauses: [],
      created_at: timestamp,
      updated_at: timestamp,
      deleted_at: null,
    };

    set((state) => ({
      sessions: persist([session, ...state.sessions]),
    }));

    return id;
  },

  updateSession: (sessionId, updates) => {
    ensureLoaded(get);
    set((state) => {
      const sessions = state.sessions.map((s) =>
        s.id === sessionId
          ? { ...s, ...updates, updated_at: now() }
          : s,
      );
      return { sessions: persist(sessions) };
    });
  },

  completeSession: (sessionId, data) => {
    ensureLoaded(get);
    set((state) => {
      const sessions = state.sessions.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              ...data,
              status: 'completed' as const,
              ended_at: now(),
              updated_at: now(),
            }
          : s,
      );
      return { sessions: persist(sessions) };
    });
  },

  stopSession: (sessionId, data) => {
    ensureLoaded(get);
    set((state) => {
      const sessions = state.sessions.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              ...data,
              status: 'stopped' as const,
              ended_at: now(),
              updated_at: now(),
            }
          : s,
      );
      return { sessions: persist(sessions) };
    });
  },

  // -------------------------------------------------------------------------
  // Pause / Resume
  // -------------------------------------------------------------------------

  addPause: (sessionId) => {
    ensureLoaded(get);
    set((state) => {
      const sessions = state.sessions.map((s) => {
        if (s.id !== sessionId) return s;

        const pause: PauseEntry = {
          paused_at: now(),
          resumed_at: null,
        };

        return {
          ...s,
          pauses: [...s.pauses, pause],
          updated_at: now(),
        };
      });
      return { sessions: persist(sessions) };
    });
  },

  recordResume: (sessionId) => {
    ensureLoaded(get);
    set((state) => {
      const sessions = state.sessions.map((s) => {
        if (s.id !== sessionId) return s;

        const pauses = [...s.pauses];
        // Find the last pause that hasn't been resumed yet.
        for (let i = pauses.length - 1; i >= 0; i--) {
          if (pauses[i].resumed_at === null) {
            pauses[i] = { ...pauses[i], resumed_at: now() };
            break;
          }
        }

        return { ...s, pauses, updated_at: now() };
      });
      return { sessions: persist(sessions) };
    });
  },

  // -------------------------------------------------------------------------
  // Import
  // -------------------------------------------------------------------------

  importSessions: (data) => {
    ensureLoaded(get);
    const state = get();
    const existingIds = new Set(state.sessions.map((s) => s.id));

    let added = 0;
    let skipped = 0;
    const newSessions: WorkoutSession[] = [];

    for (const incoming of data) {
      // Sanitize the untrusted entry (whitelisted keys, clamped fields) --
      // skip unsalvageable garbage silently. Defensive because the JSON comes
      // from an untrusted file on disk: a malformed sequence_snapshot (null,
      // wrong shape) would crash analytics later.
      const sanitized = sanitizeSession(incoming);
      if (!sanitized) {
        skipped++;
        continue;
      }

      // If the ID already exists locally, assign a fresh UUID (merge, never overwrite).
      const session: WorkoutSession = {
        ...sanitized,
        id: existingIds.has(sanitized.id) ? uuidv4() : sanitized.id,
        updated_at: now(),
      };

      newSessions.push(session);
      existingIds.add(session.id);
      added++;
    }

    if (newSessions.length > 0) {
      set((state) => ({
        sessions: persist([...state.sessions, ...newSessions]),
      }));
    }

    return { added, skipped };
  },

  // -------------------------------------------------------------------------
  // Soft delete
  // -------------------------------------------------------------------------

  deleteSession: (sessionId) => {
    ensureLoaded(get);
    set((state) => {
      const sessions = state.sessions.map((s) =>
        s.id === sessionId
          ? { ...s, deleted_at: now(), updated_at: now() }
          : s,
      );
      return { sessions: persist(sessions) };
    });
  },

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  getActiveSessions: () => {
    return get().sessions.filter((s) => s.deleted_at === null);
  },

  getSessionsForDateRange: (start, end) => {
    return get()
      .sessions.filter((s) => {
        if (s.deleted_at !== null) return false;
        const d = new Date(s.started_at);
        return d >= start && d <= end;
      })
      .sort(
        (a, b) =>
          new Date(b.started_at).getTime() - new Date(a.started_at).getTime(),
      );
  },

  getSessionsGroupedByDate: () => {
    const active = get().getActiveSessions();
    const sorted = [...active].sort(
      (a, b) =>
        new Date(b.started_at).getTime() - new Date(a.started_at).getTime(),
    );

    const grouped = new Map<string, WorkoutSession[]>();
    for (const session of sorted) {
      const key = toDateKey(new Date(session.started_at));
      const existing = grouped.get(key);
      if (existing) {
        existing.push(session);
      } else {
        grouped.set(key, [session]);
      }
    }

    return grouped;
  },

  // -------------------------------------------------------------------------
  // Analytics
  // -------------------------------------------------------------------------

  getCurrentStreak: () => {
    const active = get().getActiveSessions();
    if (active.length === 0) return 0;

    // Build a set of unique dates (local) that have completed sessions.
    const completedDates = new Set<string>();
    for (const s of active) {
      if (s.status === 'completed' || s.status === 'stopped') {
        completedDates.add(toDateKey(new Date(s.started_at)));
      }
    }

    if (completedDates.size === 0) return 0;

    let streak = 0;
    const today = startOfToday();
    const todayKey = toDateKey(today);

    // Check if today has a session; if not, start from yesterday.
    let cursor = new Date(today);
    if (!completedDates.has(todayKey)) {
      cursor.setDate(cursor.getDate() - 1);
    }

    // Walk backwards counting consecutive days.
    while (completedDates.has(toDateKey(cursor))) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }

    return streak;
  },

  getWeekSummary: () => {
    const weekStart = startOfWeek();
    const weekEnd = new Date();
    const sessions = get().getSessionsForDateRange(weekStart, weekEnd);

    return {
      sessions: sessions.length,
      activeSeconds: sessions.reduce(
        (sum, s) => sum + s.total_active_seconds,
        0,
      ),
      restSeconds: sessions.reduce(
        (sum, s) => sum + s.total_rest_seconds,
        0,
      ),
    };
  },

  getMonthSummary: () => {
    const monthStart = startOfMonth();
    const monthEnd = new Date();
    const sessions = get().getSessionsForDateRange(monthStart, monthEnd);

    return {
      sessions: sessions.length,
      activeSeconds: sessions.reduce(
        (sum, s) => sum + s.total_active_seconds,
        0,
      ),
      restSeconds: sessions.reduce(
        (sum, s) => sum + s.total_rest_seconds,
        0,
      ),
    };
  },

  getWorkRestRatio: () => {
    const { activeSeconds, restSeconds } = get().getWeekSummary();
    if (restSeconds === 0) return activeSeconds > 0 ? Infinity : 0;
    return Math.round((activeSeconds / restSeconds) * 10) / 10;
  },

  getMostUsedSequence: () => {
    const monthStart = startOfMonth();
    const monthEnd = new Date();
    const sessions = get().getSessionsForDateRange(monthStart, monthEnd);

    if (sessions.length === 0) return null;

    // Count by sequence name (from snapshot, so we capture the name at workout time).
    // Snapshot is nulled out by pruneOldSessions after 90 days — skip those.
    const counts = new Map<string, number>();
    for (const s of sessions) {
      if (s.sequence_snapshot === null) continue;
      const name = s.sequence_snapshot.name;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }

    let best: { name: string; count: number } | null = null;
    for (const [name, count] of counts) {
      if (!best || count > best.count) {
        best = { name, count };
      }
    }

    return best;
  },
}));
