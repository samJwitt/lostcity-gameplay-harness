/**
 * Play the simulated game from the command line. It never connects to a game server.
 *
 *   pnpm sim journeys [count]        random journeys between named places
 *   pnpm sim travel <from> <to>      one journey, by names or x,z,level
 *   pnpm sim play "<goal>"           the real model plays towards a goal
 */
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { learnHunters, Operator, Player, runSkill, Store } from '@harness/core';
import {
  Atlas,
  buildKnowledge,
  contentUrl,
  fetchContent,
  filesIn,
  type Files,
} from '@harness/knowledge';
import { GufoProvider } from '@harness/model';
import type { FoundPlace, Spot, Traveller } from '@harness/protocol';
import pins from '../../game-version.json' with { type: 'json' };
import { Game, Land, STARTER, type GameOptions } from './src/index.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    /** A folder with the pinned Content repository. Otherwise it is fetched once. */
    content: { type: 'string' },
    coins: { type: 'string', default: '200' },
    /** Nothing attacks. */
    safe: { type: 'boolean', default: false },
    /** Genies, swarms and broken tools. */
    mishaps: { type: 'boolean', default: false },
    /** Run it again with the same number to get the same doors and luck. */
    seed: { type: 'string', default: String(Date.now() % 100_000) },
    times: { type: 'string', default: '5' },
    /** The longest that it may take. */
    seconds: { type: 'string', default: '55' },
    'xp-rate': { type: 'string', default: '10' },
    /** Print every action. */
    trace: { type: 'boolean', default: false },
  },
});
const [command, ...args] = positionals;
const end = Date.now() + Number(values.seconds) * 1000;
const LUMBRIDGE: Spot = { x: 3222, z: 3218, level: 0 };
const coins = Number(values.coins);
const who: Traveller = { combat: 3, levels: {}, items: { Coins: coins } };

const { files, folder } = await content();
const atlas = new Atlas(knowledge(files, folder));
learnHunters(atlas.hunters);
const land = new Land(files);

/** Mulberry32: the same numbers again for the same seed. */
function numbers(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function content(): Promise<{ files: Files; folder: string }> {
  if (values.content) return { files: filesIn(values.content), folder: values.content };
  const commit = pins.sources['LostCityRS/Content'];
  const folder = path.join(import.meta.dirname, '../../cache', `content-${commit}`);
  const complete = path.join(folder, 'complete');
  if (!statSync(complete, { throwIfNoEntry: false })) {
    console.log('Getting the game content from GitHub. This happens once.');
    for (const [name, data] of await fetchContent(contentUrl(commit))) {
      const to = path.resolve(folder, name);
      if (!to.startsWith(folder + path.sep)) throw new Error(`Strange file name: ${name}`);
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, data);
    }
    writeFileSync(complete, '');
  }
  return { files: filesIn(folder), folder };
}

/** Build the knowledge pack, unless there is one that is newer than its code. */
function knowledge(files: Files, folder: string): string {
  const cache = path.join(import.meta.dirname, '../../cache');
  mkdirSync(cache, { recursive: true });
  const file = path.join(cache, `${path.basename(folder)}.sqlite`);
  const code = path.join(import.meta.dirname, '../knowledge/src');
  const changed = Math.max(...readdirSync(code).map((f) => statSync(path.join(code, f)).mtimeMs));
  if ((statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < changed) {
    rmSync(file, { force: true });
    buildKnowledge(files, file, 'simulation');
  }
  return file;
}

const place = (text: string): FoundPlace => {
  const [x, z, level = 0] = text.split(',').map(Number);
  const found = x && z ? { name: text, x, z, level } : atlas.find(text, LUMBRIDGE, who);
  if (!found) throw new Error(`Unknown place "${text}".`);
  return found;
};

function open(options: GameOptions, signal = new AbortController().signal) {
  const game = new Game(land, { danger: !values.safe, mishaps: values.mishaps, coins, ...options });
  if (values.trace) {
    const act = game.act.bind(game);
    game.act = async (action) => {
      const result = await act(action);
      const { x, z, level } = game.me;
      console.log(game.tick, `${x},${z},${level}`, JSON.stringify(action), JSON.stringify(result));
      return result;
    };
  }
  return { game, player: new Player(game, signal, undefined, () => atlas) };
}

async function journey(from: Spot, to: FoundPlace, seed: number): Promise<boolean> {
  const { player } = open({ start: from, random: numbers(seed) });
  const goal = `${to.x},${to.z},${to.level}`;
  const { status, reason } = await runSkill(player, 'travel', { place: goal });
  if (status !== 'done') {
    const start = `${from.x},${from.z},${from.level}`;
    console.log(`${start} to ${to.name} ${goal}, seed ${seed}: ${status}. ${reason}`);
  }
  return status === 'done';
}

async function journeys(count: number, seed: number): Promise<void> {
  const random = numbers(seed);
  const all = atlas
    .places()
    .filter((p) => !p.outside && atlas.route(LUMBRIDGE, p, who) && atlas.route(p, LUMBRIDGE, who));
  const pick = () => all[Math.floor(random() * all.length)]!;
  let [done, arrived] = [0, 0];
  while (done < count && Date.now() < end) {
    const [from, to] = [pick(), pick()];
    if ((atlas.route(from, to, who)?.steps.length ?? 0) < 20) continue;
    // Some places are next to where one can stand.
    const start = atlas.route(LUMBRIDGE, from, who)!.steps.at(-1) ?? from;
    if (await journey({ x: start.x, z: start.z, level: start.level }, to, seed + done)) arrived++;
    done++;
  }
  console.log(
    `${arrived} of ${done} journeys arrived, between ${all.length} places, seed ${seed}.`,
  );
}

async function play(goal: string, seed: number): Promise<void> {
  const url = process.env['MODEL_BASE_URL'];
  if (!url) throw new Error('Set MODEL_BASE_URL in .env.');
  const model = new GufoProvider({ baseUrl: url });
  const store = new Store(':memory:');
  const operator = new Operator({ model: () => model, store });
  operator.setGoal(goal);
  const abort = new AbortController();
  const { game, player } = open(
    {
      ...{ start: LUMBRIDGE, items: STARTER, random: numbers(seed), tickMs: 20 },
      xpRate: Number(values['xp-rate']),
    },
    abort.signal,
  );
  const watch = setInterval(() => {
    if (Date.now() > end || !operator.state.objective) abort.abort();
  }, 200);
  await operator.play(player, abort.signal).catch((error: unknown) => {
    if (!abort.signal.aborted) throw error;
  });
  clearInterval(watch);
  for (const e of store.timeline(200).reverse()) {
    console.log([e.title, e.text, e.status, e.result].filter(Boolean).join(' | '));
  }
  const levels = Object.entries(game.look().stats).map(([name, { level }]) => `${name} ${level}`);
  const ended = operator.state.objective ? 'Out of time' : 'Goal reached';
  console.log(`${ended} after ${game.tick} ticks. Deaths: ${game.deaths}. ${levels.join(', ')}`);
}

const seed = Number(values.seed);
if (command === 'journeys') await journeys(Number(args[0] ?? 40), seed);
else if (command === 'travel' && args.length === 2) {
  const [from, to] = args.map(place) as [FoundPlace, FoundPlace];
  let arrived = 0;
  const times = Number(values.times);
  for (let i = 0; i < times; i++) if (await journey(from, to, seed + i)) arrived++;
  console.log(`${arrived} of ${times} arrived.`);
} else if (command === 'play' && args[0]) await play(args[0], seed);
else {
  console.log('pnpm sim journeys [count] | travel <from> <to> | play "<goal>"');
  process.exitCode = 1;
}
atlas.close();
