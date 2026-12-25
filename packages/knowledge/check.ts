/**
 * Build the knowledge pack and check it: every link has to join two places where someone can
 * stand, and the routes that matter have to exist. Reads the content from the folder given, or
 * else gets it from GitHub. The database goes to `results/`, which is not committed.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { spotKey, type Traveller } from '@harness/protocol';
import { places } from '../core/src/facts.ts';
import {
  cubeParts,
  kinds,
  MAZE_END,
  mimicry,
  mimicryKeys,
  PLANT_TICKS,
} from '../core/src/random-events.ts';
import {
  Atlas,
  buildKnowledge,
  contentUrl,
  fetchContent,
  filesFrom,
  filesIn,
  openContent,
  readWorld,
} from './src/index.ts';
import { get } from './src/content.ts';
import { mixes } from './src/recipes.ts';

const root = new URL('../../', import.meta.url).pathname;
const pins = JSON.parse(readFileSync(`${root}game-version.json`, 'utf8')) as {
  sources: Record<string, string>;
};
const commit = pins.sources['LostCityRS/Content']!;
const [dir] = process.argv.slice(2);
const files = dir ? filesIn(dir) : filesFrom(await fetchContent(contentUrl(commit)));

const problems: string[] = [];
const content = openContent(files);
const { data, closed, spawns } = readWorld(content);
for (const { from, to, use } of data.links) {
  const what = `${use.name} "${use.option}" at ${spotKey(use)}`;
  for (const end of [from, to]) {
    // A broken fence is climbed on to its own tile, which can only be walked off.
    const climbed = end === to && spotKey(end) === spotKey(use);
    const free = climbed
      ? closed.exits(end.level, end.x, end.z) !== 0
      : closed.canStand(end.level, end.x, end.z);
    if (!free) {
      problems.push(`${what}: nobody can stand at ${spotKey(end)}`);
    }
  }
  if (use.npc && !spawns.some((s) => s.creature.name === use.name && spotKey(s) === spotKey(use))) {
    problems.push(`${what}: is not there`);
  }
}

mkdirSync(`${root}results`, { recursive: true });
const out = `${root}results/knowledge.sqlite`;
const built = buildKnowledge(files, out, commit);
console.log(built);

const atlas = new Atlas(out);
const lumbridge = { x: 3222, z: 3218, level: 0 };
const beginner: Traveller = { combat: 3, levels: {}, items: { Coins: 60 } };
/** Banks and towns that a new character can get to, by what is on the way. */
const wanted = [
  'Varrock west bank', // the open road
  'Al Kharid', // the toll gate or the long way round
  'Falador', // doors and stiles
  'Karamja', // the ship from Port Sarim
  'East Ardougne north bank', // two ships
  'Dwarven Mine', // a trapdoor
  'Lumber Yard', // a broken fence that is climbed
];
for (const name of wanted) {
  const place = atlas.find(name, lumbridge, beginner);
  const there = place && atlas.route(lumbridge, place, beginner);
  const back = place && atlas.route(place, lumbridge, beginner);
  if (!place) problems.push(`${name} was not found`);
  else if (!there || !back) problems.push(`There is no way to ${name} and back`);
}
const shops = atlas.shops(lumbridge, beginner);
for (const item of ['Bronze pickaxe', 'Bronze axe', 'Small fishing net']) {
  if (!shops.some((p) => p.sells.some((g) => g.item === item && g.count > 0))) {
    problems.push(`No shop that can be got to sells a ${item}`);
  }
}
if (!shops.some((p) => p.general)) problems.push('There is no way to a general store');
/** Everything that the game lets players gather, by how many kinds there have to be at least. */
const skills = { mining: 10, woodcutting: 6, fishing: 12 };
for (const [skill, least] of Object.entries(skills)) {
  const count = atlas.resources.filter((r) => r.skill === skill).length;
  if (count < least) problems.push(`Only ${count} things for ${skill} are known`);
}
const sites = atlas.workplaces(lumbridge, beginner);
for (const r of atlas.resources) {
  const all = sites.filter((w) => w.item === r.item);
  if (all.length === 0) problems.push(`There is no place for ${r.item} that can be got to`);
  if (all.every((w) => w.bank === null)) problems.push(`No place for ${r.item} is near a bank`);
}
/** The hand-written names have to be where they say. */
const mines = places.filter((p) => p.name.endsWith(' mine'));
for (const p of mines) {
  const near = sites.filter((w) => Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 15);
  if (!near.some((w) => w.item.endsWith(' ore'))) problems.push(`There is no ore at ${p.name}`);
}
for (const p of places.filter((q) => q.bank)) {
  const at = { x: p.x, z: p.z, level: 0 };
  const bank = atlas.nearestBank(at, beginner);
  const steps = (bank && atlas.route(at, bank, beginner)?.steps.length) ?? Infinity;
  if (steps > 15) problems.push(`${p.name} is ${steps} steps from a bank`);
}
// The four places in the maze where the character may begin.
for (const [x, z] of [
  [11, 53],
  [53, 53],
  [53, 11],
  [11, 11],
] as const) {
  const from = { x: 45 * 64 + x, z: 71 * 64 + z, level: 0 };
  const route = atlas.route(from, MAZE_END, beginner);
  if (route?.short !== 0) problems.push(`There is no way through the maze from ${x},${z}`);
}
for (const [what, { pack, key, ids }] of Object.entries(kinds)) {
  const names = content.pack(pack);
  for (const id of ids) {
    const name = names.get(id) ?? '';
    if (!key.test(name)) problems.push(`${what}: ${pack} ${id} is ${name || 'nothing'}`);
  }
  const all = [...names.values()].filter((name) => key.test(name)).length;
  if (all !== ids.length) problems.push(`${what}: ${ids.length} known, but there are ${all}`);
}
const seed = content.configs('npc').get('macro_triffidseed');
const growing = seed && get(seed, 'timer');
if (growing !== String(PLANT_TICKS)) problems.push(`A strange plant grows for ${growing} ticks`);
for (const [i, id] of mimicry.entries()) {
  const name = content.pack('seq').get(id);
  if (name !== mimicryKeys[i]) problems.push(`Movement ${id} is ${name}, not ${mimicryKeys[i]}`);
}
for (const [shape, ids] of Object.entries(cubeParts)) {
  for (const [i, colour] of ['red', 'blue', 'yellow'].entries()) {
    const name = content.pack('obj').get(ids[i]!);
    const right = `macro_cube_${colour}${shape.toLowerCase()}`;
    if (name !== right) problems.push(`Item ${ids[i]} is ${name}, not ${right}`);
  }
}
/** What players make. */
const crafts = {
  ...{ cooking: 40, smithing: 100, crafting: 60, fletching: 35, herblore: 15 },
  ...{ firemaking: 6, runecraft: 8 },
};
for (const [skill, least] of Object.entries(crafts)) {
  const count = atlas.recipes.filter((r) => r.skill === skill).length;
  if (count < least) problems.push(`Only ${count} recipes for ${skill} are known`);
}
const objs = content.configs('obj');
for (const m of mixes) {
  for (const key of [m.product, ...m.from, ...(m.tools ?? []), ...(m.leaves ?? [])]) {
    if (!objs.has(key)) problems.push(`Mixed by hand: there is no ${key}`);
  }
}
const stations = atlas.stations(lumbridge, beginner);
const known = new Set(atlas.stationKinds.map((k) => k.kind));
for (const r of atlas.recipes) {
  const { buttons } = r.how;
  if (buttons && Object.keys(buttons).length === 0) problems.push(`No buttons for ${r.product}`);
  for (const kind of r.stations ?? []) {
    if (!known.has(kind)) problems.push(`${r.product}: nobody knows what a ${kind} looks like`);
  }
}
for (const kind of ['range', 'furnace', 'anvil', 'spinning wheel', "potter's wheel", 'water']) {
  if (!stations.some((s) => s.kind === kind && s.bank)) problems.push(`No ${kind} is near a bank`);
}
if (atlas.foods['Lobster'] !== 12) problems.push('A lobster does not heal 12');
if (atlas.value('Rune pickaxe') !== 32_000) problems.push('A rune pickaxe is not worth 32,000');
for (const question of ['iron ore', 'Cook', 'air rune', 'furnace', "Bob's Brilliant Axes"]) {
  if (atlas.lookup(question, lumbridge, beginner).startsWith('Nothing')) {
    problems.push(`Nothing is known about ${question}`);
  }
}
atlas.close();
for (const problem of problems) console.error(problem);
console.log(
  problems.length === 0 ? 'All links and routes are good.' : `${problems.length} problems.`,
);
process.exitCode = problems.length === 0 ? 0 : 1;
