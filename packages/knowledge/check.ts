/**
 * Build the knowledge pack and check it: every link has to join two places where someone can
 * stand, and the routes that matter have to exist. Reads the content from the folder given, or
 * else gets it from GitHub. The database goes to `results/`, which is not committed.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { namesakes, spotKey, type Traveller } from '@harness/protocol';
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
  get,
  Library,
  openContent,
  readGuides,
  readWorld,
} from './src/index.ts';
import { teleports } from '../core/src/skills/teleport.ts';
import { checkClues } from './clue-check.ts';
import { checkGuides } from './guide-check.ts';
import { parseCoord } from './src/script.ts';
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
const world = readWorld(content);
const { data, closed, spawns } = world;
/** What is only walked on by ways of its own, such as the boards of a bridge over water. */
const boards = new Set(
  data.links.filter((l) => spotKey(l.to) === spotKey(l.use)).map((l) => spotKey(l.to)),
);
/** Where ways lead through what grows back, and has to be cut down with something. */
const cut = data.links.filter((l) => l.oneOf && !l.opens);
const cutFrom = new Set(cut.map((l) => spotKey(l.from)));
const cutTo = new Set(cut.map((l) => spotKey(l.to)));
for (const { from, to, use } of data.links) {
  const what = `${use.name} "${use.option}" at ${spotKey(use)}`;
  for (const end of [from, to]) {
    // Some ways end on a tile that can only be walked off.
    const free =
      closed.canStand(end.level, end.x, end.z) ||
      // What hangs on a wall over a pit is used from inside it.
      (end === from && spotKey(end) === spotKey(use)) ||
      (boards.has(spotKey(end)) && data.links.some((l) => spotKey(l.from) === spotKey(end))) ||
      (end === to && end.level === use.level && closed.exits(end.level, end.x, end.z) !== 0) ||
      // In a thicket, one plant is cut down after the other.
      (cutTo.has(spotKey(end)) && cutFrom.has(spotKey(end)));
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
/** The longer ways, and what each of them takes. */
const gated: [string, Omit<Traveller, 'combat' | 'levels'>, RegExp][] = [
  ['Tree Gnome Stronghold', { items: {} }, /^$/],
  ['Entrana', { items: {} }, /^$/],
  ['Entrana', { items: { 'Bronze axe': 1 } }, /no weapons or armour/],
  ['Shilo Village', { items: { Coins: 200 } }, /Shilo Village/],
  ['Bedabin Camp', { items: {} }, /Shantay pass/],
];
for (const [name, has, lacks] of gated) {
  const who = { combat: 3, levels: {}, ...has };
  const place = atlas.find(name, lumbridge, who);
  const said =
    place && !atlas.route(lumbridge, place, who) ? atlas.missing(lumbridge, place, who) : '';
  if (!place) problems.push(`${name} was not found`);
  else if (!lacks.test(said ?? 'nothing known'))
    problems.push(`To ${name}: ${said || 'the way is open'}`);
}
/** How far from the Grand Tree the other ends of the trees and gliders are, in ticks. */
const all = { ...beginner, quests: ['The Grand Tree', 'Tree Gnome Village', 'Shilo Village'] };
const crews = ['Spirit tree', 'Gnome pilot', 'Hajedy', 'Vigroy', 'Monk of Entrana', 'Mosol Rei'];
for (const what of crews) {
  if (!data.links.some((l) => l.use.name === what)) problems.push(`Nothing leads on by ${what}`);
}
for (const at of [
  '2598,3477,0', // to the coal trucks
  '2709,3209,0', // from Moss Giant Island
  '3120,9964,0', // the bars under Edgeville
]) {
  const link = data.links.find((l) => spotKey(l.from) === at && l.levels['agility']);
  if (!link) problems.push(`No shortcut from ${at} is known`);
}
const deep = { x: 2788, z: 4454, level: 0 };
const done = { ...beginner, quests: atlas.quests.map((q) => q.name) };
if (!atlas.route(deep, lumbridge, done)) problems.push('Nobody gets out of the haunted mine');
const top = { x: 2465, z: 3501, level: 3 };
for (const name of ['Al Kharid', 'Tree Gnome Village']) {
  const place = atlas.find(name, top, all);
  const route = place && atlas.route(top, place, all);
  if (!route?.steps.some((s) => s.by?.answers.length)) problems.push(`Nobody flies to ${name}`);
}
const shops = atlas.shops(lumbridge, beginner);
for (const item of ['Bronze pickaxe', 'Bronze axe', 'Small fishing net']) {
  if (!shops.some((p) => p.sells.some((g) => g.item === item && g.count > 0))) {
    problems.push(`No shop that can be got to sells a ${item}`);
  }
}
if (!shops.some((p) => p.keepers.includes('Zaff'))) problems.push('Zaff sells nothing');
// Those in Rellekka do not sell to strangers.
const strange = atlas.shops({ x: 2643, z: 3676, level: 0 }, beginner).map((p) => p.keepers);
if (strange.flat().includes('Skulgrimen')) problems.push('Skulgrimen sells to anyone');
if (!shops.some((p) => p.general)) problems.push('There is no way to a general store');
/** Everything that the game lets players gather, by how many kinds there have to be at least. */
const skills = { mining: 10, woodcutting: 6, fishing: 12 };
for (const [skill, least] of Object.entries(skills)) {
  const count = atlas.resources.filter((r) => r.skill === skill).length;
  if (count < least) problems.push(`Only ${count} things for ${skill} are known`);
}
const sites = atlas.workplaces(lumbridge, beginner);
const veteran = { ...beginner, quests: atlas.quests.map((q) => q.name) };
const allSites = atlas.workplaces(lumbridge, veteran);
for (const r of atlas.resources) {
  // Some are only in lands that a quest opens.
  if (!allSites.some((w) => w.item === r.item)) {
    problems.push(`There is no place for ${r.item} that can be got to`);
  }
  const all = sites.filter((w) => w.item === r.item);
  if (all.length > 0 && all.every((w) => w.bank === null)) {
    problems.push(`No place for ${r.item} is near a bank`);
  }
}
/** What is had without a skill, by the item and in how many places it is at least. */
const finds: [string, string, number][] = [
  ['Grain', 'picked', 5],
  ['Flax', 'picked', 2],
  ['Bucket of milk', 'from an animal', 5],
  ['Wool', 'from an animal', 5],
  ['Pot of flour', 'milled', 2],
  ['Bread', 'lies there', 1],
];
for (const [item, how, least] of finds) {
  const spots = atlas.finds.filter((f) => f.item === item && f.how === how).flatMap((f) => f.spots);
  if (atlas.nearest(lumbridge, spots, beginner).length < least) {
    problems.push(`${item} is not ${how} in as many places as it was`);
  }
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
for (const [key, { id, name }] of namesakes) {
  const real = content.pack('obj').get(id);
  if (real !== key) problems.push(`Item ${id} is ${real}, not ${key} (${name})`);
}
const keys = [...content.configs('obj').values()].filter((c) => get(c, 'name') === 'Key');
for (const { name } of keys) problems.push(`${name} is only called "Key", like others`);
/** The teleports are written down by hand, for the rare times when there is no pack. */
const table = content.configs('dbrow');
for (const { spell, level, runes, to } of teleports) {
  const key = `magic_spell_teleport_${spell.split(' ')[0]!.toLowerCase()}`;
  const row = table.get(key)?.lines.filter(([k]) => k === 'data') ?? [];
  const values = (name: string) =>
    row
      .map(([, v]) => v.split(','))
      .find(([k]) => k === name)
      ?.slice(1) ?? [];
  const at = parseCoord(values('tele_coord')[0] ?? '0_0_0_0_0');
  const needs = values('runesrequired');
  const right = Object.entries(runes).every(([rune, n]) => {
    const i = needs.indexOf(rune.toLowerCase().replace(' ', ''));
    return i >= 0 && needs[i + 1] === String(n);
  });
  if (values('levelrequired')[0] !== String(level) || spotKey(at) !== spotKey(to) || !right) {
    problems.push(`${spell} is not as written down`);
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
/** What can be stolen, run, cast and buried, and whether a way leads there. */
const marks = atlas.marks(lumbridge, veteran);
const least = { pocket: 20, stall: 10, chest: 3 };
for (const [kind, n] of Object.entries(least)) {
  const count = atlas.thefts.filter((t) => t.kind === kind).length;
  if (count < n) problems.push(`Only ${count} thefts of the kind ${kind} are known`);
}
for (const name of ['Man', 'Farmer', 'Guard', "Baker's stall", 'Tea stall', 'Silk stall']) {
  if (!marks.some((m) => m.item === name)) problems.push(`No ${name} to steal from can be got to`);
}
for (const [name, obstacles] of [
  ['Gnome Stronghold course', 7],
  ['Barbarian Outpost course', 7],
  ['Wilderness course', 5],
] as const) {
  const course = atlas.courses.find((c) => c.name === name);
  if (course?.obstacles.length !== obstacles) {
    problems.push(`The ${name} has ${course?.obstacles.length ?? 'no'} obstacles`);
  }
  const start = course && (course.entry[0] ?? course.obstacles[0]!).from;
  if (start && atlas.route(lumbridge, start, veteran)?.short !== 0) {
    problems.push(`There is no way to the ${name}`);
  }
}
for (const name of ['High level alchemy', 'Low level alchemy', 'Superheat Item']) {
  if (!atlas.magic.some((m) => m.name === name)) problems.push(`The spell ${name} is not known`);
}
if (atlas.bones['Big bones'] !== 15) problems.push('Big bones do not give 15 xp');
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
/** What weapons can do, who may wear them, and what creatures are guarded against. */
const worn = atlas.wearables;
if (Object.keys(worn).length < 500) problems.push('Too few things can be worn');
for (const [name, { slot, ways, levels }] of Object.entries(worn)) {
  if (ways?.some((w) => !w.trains || !w.hits)) problems.push(`${name}: a button is not understood`);
  if (Object.values(levels).some(Number.isNaN)) problems.push(`${name}: a level is not understood`);
  if (slot === 3 && /sword|mace|dagger|bow$|spear/i.test(name) && !ways) {
    problems.push(`${name} has no buttons`);
  }
}
/** Staves, the runes that they stand for, and the buttons for casting by itself. */
for (const [name, runes] of [
  ['Staff of air', 'Air rune'],
  ['Fire battlestaff', 'Fire rune'],
  ['Mystic water staff', 'Water rune'],
  ['Lava battlestaff', 'Earth rune,Fire rune'],
  ['Magic staff', ''],
] as const) {
  const { isStaff, gives = [] } = worn[name] ?? {};
  if (!isStaff || gives.join() !== runes) problems.push(`${name} stands for ${gives.join()}`);
}
if (!atlas.autocast) problems.push('The buttons for casting by itself are not known');
const chosen = Object.values(atlas.spells).filter((spell) => spell.button !== undefined);
if (chosen.length !== 16) problems.push(`${chosen.length} spells can be cast by themselves`);
for (const [name, hits, rate] of [
  ['Rune scimitar', 'slash,slash,stab,slash', 4],
  ['Rune battleaxe', 'slash,slash,crush,slash', 6],
  ['Rune mace', 'crush,crush,stab,crush', 5],
  ['Rune dagger', 'stab,stab,slash,stab', 4],
] as const) {
  const has = worn[name]?.ways?.map((w) => w.hits).join();
  if (has !== hits || worn[name]?.rate !== rate) problems.push(`${name} fights by ${has}`);
}
for (const [name, quest] of [
  ['Dragon longsword', 'Lost City'],
  ['Rune platebody', 'Dragon Slayer'],
]) {
  if (worn[name!]?.quest !== quest) problems.push(`${name} takes ${worn[name!]?.quest}`);
}
if ((atlas.foes['Black Knight Titan']?.[120]?.guard.range ?? 0) < 500) {
  problems.push('Arrows get through to the Black Knight Titan');
}
if (atlas.foods['Lobster'] !== 12) problems.push('A lobster does not heal 12');
if (atlas.value('Rune pickaxe') !== 32_000) problems.push('A rune pickaxe is not worth 32,000');
for (const question of ['iron ore', 'Cook', 'air rune', 'furnace', "Bob's Brilliant Axes"]) {
  if (atlas.lookup(question, lumbridge, beginner).startsWith('Nothing')) {
    problems.push(`Nothing is known about ${question}`);
  }
}
const clues = Object.values(atlas.clues);
const guides = readGuides(`${root}guides`);
const checked = checkGuides(guides, { atlas, content, world, library: new Library(content) });
problems.push(...checked.problems, ...checkClues({ atlas, content, world }));
console.log(
  `${guides.length} guides for ${atlas.quests.length} quests, and ${clues.length} clues.`,
);
if (checked.alike.length > 0) {
  console.log(`Stages with the same journal: ${[...new Set(checked.alike)].join(', ')}`);
}
atlas.close();
for (const problem of problems) console.error(problem);
console.log(
  problems.length === 0 ? 'All links, routes and guides are good.' : `${problems.length} problems.`,
);
process.exitCode = problems.length === 0 ? 0 : 1;
