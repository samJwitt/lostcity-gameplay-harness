import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanName,
  cleanRecords,
  Heartbeat,
  randomName,
  randomPassword,
  Screenshots,
  soakReport,
  type Beat,
} from '../src/index.ts';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'harness-records-'));
const start = new Date(2026, 11, 24, 12, 0, 0).getTime();

describe('Screenshots', () => {
  it('takes one a minute, only while the account is being played', async () => {
    let now = start;
    const dir = await temp();
    const shots = new Screenshots({
      bridge: { screenshot: async () => new Uint8Array([1, 2]) },
      dir,
      now: () => now,
    });
    const run = async (state: 'playing' | 'paused' | 'recovering', ready: boolean) => {
      let count = 0;
      for (let i = 0; i < 180; i++, now += 1000) if (await shots.tick(state, ready)) count++;
      return count;
    };
    expect(await run('playing', true)).toBe(3);
    expect(await run('paused', true)).toBe(0);
    expect(await run('recovering', true)).toBe(0);
    expect(await run('playing', false)).toBe(0);
    expect(await readdir(path.join(dir, '2026-12-24'))).toEqual([
      '12-00-00.webp',
      '12-01-00.webp',
      '12-02-00.webp',
    ]);
  });
});

describe('cleanRecords', () => {
  it('removes only days past the limit, for every server', async () => {
    const servers = await temp();
    for (const server of ['one', 'two']) {
      const shots = path.join(servers, server, 'screenshots');
      const recordings = path.join(servers, server, 'recordings');
      for (const day of ['2026-12-09', '2026-12-10', 'keep me']) {
        await mkdir(path.join(shots, day), { recursive: true });
      }
      await mkdir(recordings);
      for (const name of ['2026-12-16.jsonl', '2026-12-17.jsonl', 'notes.txt']) {
        await writeFile(path.join(recordings, name), 'x');
      }
      await writeFile(path.join(servers, server, 'harness.sqlite'), 'x');
    }
    await cleanRecords(servers, { keepScreenshotDays: 14, keepRecordingDays: 7 }, start);
    for (const server of ['one', 'two']) {
      const dir = path.join(servers, server);
      expect((await readdir(dir)).sort()).toEqual(['harness.sqlite', 'recordings', 'screenshots']);
      expect((await readdir(path.join(dir, 'screenshots'))).sort()).toEqual([
        '2026-12-10',
        'keep me',
      ]);
      expect((await readdir(path.join(dir, 'recordings'))).sort()).toEqual([
        '2026-12-17.jsonl',
        'notes.txt',
      ]);
    }
  });

  it('shortens the heartbeat to the last 60 days', async () => {
    const servers = await temp();
    const file = path.join(servers, 'one', 'heartbeat.jsonl');
    await mkdir(path.dirname(file));
    const beats = (days: number) =>
      Array.from({ length: days * 24 }, (_, i) => start - (days * 24 - i) * 3_600_000).map(
        (at) => `${JSON.stringify({ at, state: 'playing' })}\n`,
      );
    const limits = { keepScreenshotDays: 14, keepRecordingDays: 7 };
    const old = `${beats(130).join('')}{"at":1`;
    await writeFile(file, old);
    await cleanRecords(servers, limits, start);
    expect((await readFile(file, 'utf8')).split('\n')).toHaveLength(60 * 24 + 2);
    // Not worth writing it again for less than a day's worth of lines.
    await writeFile(file, beats(70).join(''));
    await cleanRecords(servers, limits, start);
    expect(await readFile(file, 'utf8')).toBe(beats(70).join(''));
  });

  it('has nothing to do before the first game', async () => {
    const limits = { keepScreenshotDays: 1, keepRecordingDays: 1 };
    await expect(cleanRecords('/no/such/folder', limits)).resolves.toBeUndefined();
  });
});

describe('Heartbeat', () => {
  it('writes the worst of each minute', async () => {
    let now = start;
    const file = path.join(await temp(), 'logs', 'heartbeat.jsonl');
    const heart = new Heartbeat(file, () => now);
    for (let i = 0; i < 125; i++, now += 1000) {
      await heart.tick({
        state: 'playing',
        ingame: i !== 70,
        loopHz: i === 30 ? 44.5 : 50,
        drawHz: i === 0 ? null : 49,
        windowHidden: true,
        screenLocked: i > 10,
        reconnects: 0,
        memoryMb: 300,
      });
    }
    const beats = (await readFile(file, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(beats).toMatchObject([
      { at: start, ingame: true, lowestLoopHz: 44.5, lowestDrawHz: 49, screenLocked: false },
      { at: start + 60_000, ingame: false, lowestLoopHz: 50, screenLocked: true },
    ]);
  });
});

describe('soakReport', () => {
  const beats = (count: number, change: (i: number) => Partial<Beat> = () => ({})): Beat[] =>
    Array.from({ length: count }, (_, i) => ({
      at: start + i * 60_000,
      state: 'playing',
      ingame: true,
      lowestLoopHz: 49,
      lowestDrawHz: 48,
      windowHidden: true,
      screenLocked: true,
      reconnects: 0,
      memoryMb: 300,
      ...change(i),
    }));

  it('passes eight good hours', () => {
    expect(soakReport(beats(480), 480)).toMatchObject({
      minutes: 480,
      lowestLoopHz: 49,
      passed: true,
    });
    expect(soakReport(beats(479), 480).passed).toBe(false);
  });

  it.each([
    ['a logout', { ingame: false }],
    ['an open window', { windowHidden: false }],
    ['an unlocked screen', { screenLocked: false }],
  ])('starts again after %s', (_, change) => {
    const report = soakReport(
      beats(900, (i) => (i === 450 ? change : {})),
      480,
    );
    expect(report).toMatchObject({ minutes: 450, passed: false });
  });

  it('starts again after a gap or a reconnect, and fails on a slow loop', () => {
    expect(
      soakReport(
        beats(900, (i) => (i > 450 ? { reconnects: 1 } : {})),
        480,
      ).passed,
    ).toBe(false);
    expect(
      soakReport(
        beats(900).filter((_, i) => i !== 450),
        480,
      ).passed,
    ).toBe(false);
    expect(
      soakReport(
        beats(500, (i) => (i === 9 ? { lowestLoopHz: 45 } : {})),
        480,
      ).passed,
    ).toBe(false);
  });
});

describe('new accounts', () => {
  it('makes names and passwords the game accepts', () => {
    for (let i = 0; i < 200; i++) {
      expect(cleanName(randomName())).not.toBeNull();
      expect(randomPassword()).toMatch(/^[a-z0-9]{20}$/);
    }
    expect(cleanName(' Iron_Will ')).toBe('iron will');
    for (const bad of ['', 'thirteen char', 'a-b', 'naïve']) expect(cleanName(bad)).toBeNull();
  });
});
