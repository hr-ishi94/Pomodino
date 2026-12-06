import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppData, BadHabit, RoutineBlock } from '../types';
import {
  INITIAL_APP_DATA,
  STORAGE_KEY,
  importAppDataJSON,
  loadAppData,
  normalizeAppData,
  updateStreakAfterBlockCompletion,
} from './storage';
import { LEGACY_BAD_HABITS_KEY, normalizeBadHabits } from './badHabits';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

const habit = (id: string, extra: Partial<BadHabit> = {}): BadHabit => ({
  id,
  aim: `aim ${id}`,
  motive: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastBadHabitAt: '2026-01-02T00:00:00.000Z',
  checked: [],
  ...extra,
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});

describe('normalizeAppData', () => {
  it('fills every default for empty data', () => {
    const data = normalizeAppData({});
    expect(data.version).toBe(6);
    expect(data.routineSets.length).toBeGreaterThan(0);
    expect(data.coins).toBe(0);
    expect(data.badHabits).toEqual([]);
    expect(data.redemptions).toEqual([]);
  });

  it('migrates v1 routineBlocks into a Weekday routine set', () => {
    const blocks: RoutineBlock[] = [{ id: 'b1', name: 'Read', startTime: '06:00', endTime: '07:00', category: 'learning' }];
    const data = normalizeAppData({ routineBlocks: blocks });
    expect(data.routineSets[0]).toMatchObject({ id: 'set-weekday', blocks });
  });

  it('keeps the profile photo (was dropped on every reload before v6)', () => {
    expect(normalizeAppData({ profileImage: 'data:image/jpeg;base64,AAA' }).profileImage).toBe('data:image/jpeg;base64,AAA');
  });

  it('uses the fallback bad habits only when the field is missing', () => {
    const legacy = [habit('old')];
    expect(normalizeAppData({}, legacy).badHabits).toEqual(legacy);
    expect(normalizeAppData({ badHabits: [] }, legacy).badHabits).toEqual([]);
  });
});

describe('normalizeBadHabits', () => {
  it('fills lastBadHabitAt and checked on old entries', () => {
    const raw = [{ id: 'x', aim: 'a', motive: '', createdAt: '2026-03-01T00:00:00.000Z' }];
    expect(normalizeBadHabits(raw)[0]).toMatchObject({ lastBadHabitAt: '2026-03-01T00:00:00.000Z', checked: [] });
  });

  it('returns [] for non-arrays', () => {
    expect(normalizeBadHabits({})).toEqual([]);
  });
});

describe('loadAppData', () => {
  it('migrates bad habits from the legacy key into the main store', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ coins: 120 }));
    localStorage.setItem(LEGACY_BAD_HABITS_KEY, JSON.stringify([habit('legacy')]));
    const data = loadAppData();
    expect(data.coins).toBe(120);
    expect(data.badHabits?.map((h) => h.id)).toEqual(['legacy']);
  });

  it('ignores the legacy key once the main store has badHabits', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ badHabits: [] }));
    localStorage.setItem(LEGACY_BAD_HABITS_KEY, JSON.stringify([habit('legacy')]));
    expect(loadAppData().badHabits).toEqual([]);
  });

  it('migrates legacy bad habits on a fresh install too', () => {
    localStorage.setItem(LEGACY_BAD_HABITS_KEY, JSON.stringify([habit('legacy')]));
    expect(loadAppData().badHabits?.map((h) => h.id)).toEqual(['legacy']);
  });
});

describe('importAppDataJSON', () => {
  const full: AppData = {
    ...INITIAL_APP_DATA,
    coins: 340,
    userName: 'Tester',
    profileImage: 'data:image/jpeg;base64,AAA',
    redemptions: [{ id: 'r1', rewardId: 'w1', cost: 100, redeemedAt: '2026-05-01T10:00:00.000Z' }],
    dreamAssessment: {
      id: 'd1',
      dreamTitle: 'Dream',
      researchStatus: 'starting',
      targetWeeks: 12,
      startDate: '2026-05-01',
      motivation: 'm',
      weeklyPlans: [],
    },
    badHabits: [habit('b1')],
  };

  it('round-trips every field of an export', () => {
    const res = importAppDataJSON(JSON.stringify(full));
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({
      coins: 340,
      userName: 'Tester',
      profileImage: full.profileImage,
      redemptions: full.redemptions,
      dreamAssessment: full.dreamAssessment,
      badHabits: full.badHabits,
      habitTrackers: full.habitTrackers,
    });
  });

  it('keeps current bad habits when importing a pre-v6 backup', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ badHabits: [habit('current')] }));
    const { badHabits: _drop, ...oldBackup } = full;
    void _drop;
    const res = importAppDataJSON(JSON.stringify(oldBackup));
    expect(res.data?.badHabits?.map((h) => h.id)).toEqual(['current']);
  });

  it('rejects invalid input', () => {
    expect(importAppDataJSON('not json').success).toBe(false);
    expect(importAppDataJSON('[]').success).toBe(false);
  });
});

describe('updateStreakAfterBlockCompletion', () => {
  const blocks: RoutineBlock[] = [
    { id: 'a', name: 'A', startTime: '06:00', endTime: '07:00', category: 'learning' },
    { id: 'b', name: 'B', startTime: '08:00', endTime: '09:00', category: 'gym' },
  ];
  const withLog = (status: Record<string, 'done' | 'skipped' | 'pending'>): AppData => ({
    ...INITIAL_APP_DATA,
    dailyLogs: {
      '2026-06-01': {
        date: '2026-06-01',
        priority: '',
        blockStatus: status,
        reviewWhatGotDone: '',
        reviewWhatSlipped: '',
        reviewWhy: null,
      },
    },
  });

  it('counts the day once every block is resolved and at least one is done', () => {
    const streak = updateStreakAfterBlockCompletion(withLog({ a: 'done', b: 'skipped' }), '2026-06-01', blocks);
    expect(streak).toMatchObject({ current: 1, best: 1, lastCompletedDate: '2026-06-01' });
  });

  it('does not count a day that is still pending or fully skipped', () => {
    expect(updateStreakAfterBlockCompletion(withLog({ a: 'done' }), '2026-06-01', blocks).current).toBe(0);
    expect(updateStreakAfterBlockCompletion(withLog({ a: 'skipped', b: 'skipped' }), '2026-06-01', blocks).current).toBe(0);
  });

  it('does not count the same day twice', () => {
    const data = withLog({ a: 'done', b: 'done' });
    const first = updateStreakAfterBlockCompletion(data, '2026-06-01', blocks);
    const second = updateStreakAfterBlockCompletion({ ...data, streak: first }, '2026-06-01', blocks);
    expect(second.current).toBe(1);
  });
});
