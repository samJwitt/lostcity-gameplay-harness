import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { limitsProblem, defaultLimits } from '@harness/protocol';
import { changedFiles, Store } from '../src/index.ts';

describe('Store', () => {
  it('keeps the bank, the progress and the questions', () => {
    let now = 1000;
    const store = new Store(':memory:', () => now);
    expect(store.bank).toBeNull();
    store.saveBank({ Coins: 5 });
    store.saveBank({ Coins: 7 });
    expect(store.bank).toEqual({ items: { Coins: 7 }, at: 1000 });

    store.addProgress({ mining: 10 }, { started: ['A quest'], done: [] });
    now = 2000;
    store.addProgress({ mining: 30 }, { started: [], done: ['A quest'] });
    expect(store.progress(1500)).toEqual([
      { at: 2000, xp: { mining: 30 }, quests: { started: [], done: ['A quest'] } },
    ]);
    expect(store.progress()).toHaveLength(2);

    store.ask(99, 'Which way?');
    const [question] = store.questions();
    expect(store.answer(question!.id, 'North.')).toMatchObject({ answer: 'North.' });
    expect(store.answer(question!.id, 'South.')).toBeNull();
    const { id } = store.startObjective('see the world', 'owner');
    store.ask(id, 'Where?');
    store.dropQuestions('see the world');
    expect(store.questions().map((q) => q.text)).toEqual(['Which way?']);
    store.dropQuestions();
    expect(store.questions()).toEqual([]);
    expect(store.timeline().map((e) => e.title)).toEqual([
      'Question for you',
      'Your answer',
      'Question for you',
      'Goal',
    ]);
  });

  it('closes what the owner said about a goal once that is over', () => {
    const store = new Store(':memory:');
    store.addMessage('owner', 'The logs are in the bank.');
    expect(store.takeMessages('get 20 fletching')).toEqual(['The logs are in the bank.']);
    store.addMessage('qwen', 'I see.');
    store.addMessage('owner', 'Never sell anything.');
    expect(store.takeMessages(null)).toEqual(['Never sell anything.']);
    store.addMessage('owner', 'Hello?');
    store.closeMessages('get 20 fletching');
    expect(store.messages().map((m) => m.over)).toEqual([true, false, false, false]);

    const [first] = store.messages();
    expect(store.deleteMessage(first!.id)).toBe('The logs are in the bank.');
    expect(store.deleteMessage(first!.id)).toBeNull();
    expect(store.messages()).toHaveLength(3);
  });

  it('deletes lessons, but no dangers', () => {
    const store = new Store(':memory:', () => 1000);
    store.addFact({ kind: 'danger', about: 'Wolf', text: 'A wolf attacks', x: 1, z: 2 });
    store.addFact({ kind: 'lesson', about: 'Logs', text: 'They are here.', x: null, z: null });
    const [danger] = store.facts(0).filter((f) => f.kind === 'danger');
    const [lesson] = store.lessons(0);
    expect(store.lessons(0)).toMatchObject([{ about: 'Logs', text: 'They are here.', at: 1000 }]);
    expect(store.lessons(1001)).toEqual([]);
    for (const id of [1, 2]) store.deleteLesson(id);
    expect(lesson).toBeDefined();
    expect(store.facts(0)).toEqual([danger]);
  });

  it('takes the bank over from the version before', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'store-'));
    try {
      const file = path.join(dir, 'old.sqlite');
      new Store(file).close();
      const old = new DatabaseSync(file);
      old.exec(`DROP TABLE questions; DROP TABLE progress; DROP TABLE bank;
        DROP TABLE goals; DROP TABLE owner_steps; DROP TABLE messages; DROP TABLE fixes;
        ALTER TABLE objectives DROP COLUMN why; ALTER TABLE objectives DROP COLUMN steps;
        ALTER TABLE objectives DROP COLUMN minutes; ALTER TABLE skill_runs DROP COLUMN stock;
        INSERT INTO memory VALUES ('bank', '{"Logs":3}'); PRAGMA user_version = 2;`);
      old.close();
      const store = new Store(file);
      expect(store.bank).toEqual({ items: { Logs: 3 }, at: 0 });
      expect(store.recall('bank')).toBeNull();
      store.close();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

it('names the data files that differ, among those that are known', () => {
  const checksums = [0, 11, 12, 13, 14, 15, 16, 17, 18, 99];
  expect(changedFiles(checksums, { title: 11, config: 12, sounds: 18 })).toEqual([]);
  expect(changedFiles(checksums, { title: 11, config: 7, sounds: 0 })).toEqual([
    'config',
    'sounds',
  ]);
});

it('takes only limits that go together', () => {
  expect(limitsProblem(defaultLimits)).toBeNull();
  expect(limitsProblem({ ...defaultLimits, askAgainMinutes: 15 })).toContain('later');
  expect(limitsProblem({ ...defaultLimits, keepTraceDays: 0 })).toContain('whole numbers');
});
