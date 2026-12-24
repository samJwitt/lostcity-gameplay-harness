/**
 * Build the knowledge pack and check it: every link has to join two places where someone can
 * stand, and the routes that matter have to exist. Reads the content from the folder given, or
 * else gets it from GitHub. The database goes to `results/`, which is not committed.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { spotKey, type Traveller } from '@harness/protocol';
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

const root = new URL('../../', import.meta.url).pathname;
const pins = JSON.parse(readFileSync(`${root}game-version.json`, 'utf8')) as {
  sources: Record<string, string>;
};
const commit = pins.sources['LostCityRS/Content']!;
const [dir] = process.argv.slice(2);
const files = dir ? filesIn(dir) : filesFrom(await fetchContent(contentUrl(commit)));

const problems: string[] = [];
const { data, closed, spawns } = readWorld(openContent(files));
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
