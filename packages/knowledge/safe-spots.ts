/**
 * List the tiles from which a creature can be shot at that only fights side by side, and where it
 * cannot get at anybody. The first argument is the folder with the content, as for `check.ts`.
 *
 *   node packages/knowledge/safe-spots.ts <folder> <name> [x,z,level] [range]
 *
 * Without a tile, every place that the map has for it is looked at. For somebody whom a script puts
 * somewhere, give that tile. The range is 10 for spells, and that of the bow for arrows.
 */
import {
  attackRange,
  filesIn,
  maxRange,
  openContent,
  readWorld,
  safeSpots,
  sizeOf,
  wander,
} from './src/index.ts';

const SHOWN = 12;
const [folder, name, tile, range = '10'] = process.argv.slice(2);
if (!folder || !name) throw new Error('Name the folder with the content, and a creature.');
const world = readWorld(openContent(filesIn(folder)));
const isAsked = (c: { name: string; key: string }) =>
  c.name.toLowerCase() === name.toLowerCase() || c.key === name;
const found = [...world.npcs.values()].filter(isAsked);
const spawns = world.spawns.filter((s) => isAsked(s.creature));
const [x, z, level] = (tile ?? '').split(',').map(Number) as [number, number, number];
const homes = tile ? found.map((creature) => ({ creature, x, z, level })) : spawns;
if (homes.length === 0) console.log(`The map has no ${name}. Name the tile where it appears.`);
for (const home of homes) {
  const c = home.creature;
  const own = c.options.includes('Attack') ? '' : ', cannot be attacked';
  console.log(
    `${c.name} (${c.key}, level ${c.level}, ${sizeOf(c)} wide) at ${home.x},${home.z},${home.level}: ` +
      `walks ${wander(c)} tiles about, follows for ${maxRange(c)}, shoots from ${attackRange(c)} if at all${own}`,
  );
  const spots = safeSpots(
    { walls: world.open, screens: world.screens },
    home.level,
    c,
    home,
    Number(range),
  );
  const share = (n: number) => `${Math.round(n * 100)} %`;
  for (const s of spots.slice(0, SHOWN)) {
    console.log(
      `  ${s.x},${s.z},${home.level}: in range from ${share(s.hits)} of the tiles around its home, ` +
        `and from ${share(s.far)} of all that it follows to. From ${share(s.reached)} of those it gets there`,
    );
  }
  if (spots.length === 0) console.log('  No tile is out of its reach.');
}
