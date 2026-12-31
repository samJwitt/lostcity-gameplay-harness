import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spotKey, type Route, type Spot, type Traveller } from '@harness/protocol';
import {
  Atlas,
  buildKnowledge,
  isCurrent,
  Library,
  openContent,
  readQuests,
  readWorld,
} from '../src/index.ts';
import { snares } from '../src/build.ts';
import { chase, touches, type Body, type Tile } from '../src/chase.ts';
import { Collision } from '../src/collision.ts';
import { filesFrom, get, parseConfigs } from '../src/content.ts';
import { creatures, type Creature } from '../src/creatures.ts';
import { facts, leavings, shared } from '../src/facts.ts';
import { attackersAt } from '../src/gathering.ts';
import { canUse } from '../src/router.ts';
import { judge } from '../src/safe-spots.ts';
import { snags, wallsOf } from '../src/snags.ts';
import type { Scenery } from '../src/scenery.ts';
import { Scripts } from '../src/script.ts';
import { files } from './world.ts';

/** A tile of the first island. */
const at = (x: number, z: number, level = 0): Spot => ({ x: 3200 + x, z: 3200 + z, level });
const who: Traveller = { combat: 3, levels: {}, items: {} };
const rich = { ...who, items: { Coins: 30 } };
const used = (route: Route | null) =>
  route?.steps.flatMap((s) => (s.by ? [`${s.by.name} ${s.by.option}`] : []));

let dir: string;
let atlas: Atlas;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'knowledge-'));
  const file = path.join(dir, 'knowledge.sqlite');
  buildKnowledge(files, file, 'abc');
  atlas = new Atlas(file);
});
afterAll(() => {
  atlas.close();
  rmSync(dir, { recursive: true });
});

describe('the content', () => {
  it('goes by the last of settings that something has twice, as the game does', () => {
    const [bridge] = parseConfigs('[bridge]\nactive=no\nname=Bridge\nactive=yes', 'all.loc');
    expect(get(bridge!, 'active')).toBe('yes');
  });

  it('gives the doors that anyone can open, by the scripts', () => {
    const { data } = readWorld(openContent(files));
    expect(data.doors).toMatchObject([{ ...at(30, 40), name: 'Door', option: 'Open' }]);
  });

  it('lets through a door that asks for something only from one side', () => {
    const scripts = new Scripts({ files: () => [] });
    scripts.add(`[oploc1,guarded]
def_boolean $outside = calc(coordx(coord)) < coordx(loc_coord);
if ($outside = true & (inv_getobj(worn, 0) ! helmet | inv_getobj(worn, 4) ! mail)) {
  mes("Get lost.");
  return;
}
p_teleport(movecoord(coord, -2, 0, 0));`);
    const from = (x: number) =>
      scripts.outcome('oploc1,guarded', {
        ...{ name: 'guarded', next: null, at: at(x, 5), loc: at(10, 5), angle: 0, shape: 0 },
      });
    expect(from(11)).toMatchObject({ to: at(9, 5), complete: true });
    expect(from(9)).toMatchObject({ to: null, complete: false });
  });

  it('reads on past what only shows something, and knows what may fail or hurt', () => {
    const scripts = new Scripts({ files: () => [] });
    scripts.add(`[oploc1,ledge]
if (%tired > 3 | inv_total(worn, boots) = 0) {
  mes("You feel dizzy.");
  sound_synth(creak, 1, 0);
}
if (stat_random(agility, 10, 260) = false) {
  ~damage_self(5);
  return;
}
p_teleport(movecoord(coord, 2, 0, 0));`);
    const over = scripts.outcome('oploc1,ledge', {
      ...{ name: 'ledge', next: null, at: at(9, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    expect(over).toMatchObject({ to: at(11, 5), complete: true, risky: true, items: {} });
  });

  it('lets through a gate that opens from inside, whatever it asks of those outside', () => {
    const scripts = new Scripts({ files: () => [] });
    scripts.add(`[oploc1,gate]
def_boolean $inside = false;
if (coordz(coord) > coordz(loc_coord)) {
  $inside = true;
}
if ($inside = true | inv_total(worn, pendant) > 0) {
  p_teleport(movecoord(loc_coord, 0, 0, -1));
  return;
}
mes("Fear holds you back.");`);
    const from = (z: number) =>
      scripts.outcome('oploc1,gate', {
        ...{ name: 'gate', next: null, at: at(10, z), loc: at(10, 5), angle: 0, shape: 0 },
      });
    expect(from(6)).toMatchObject({ to: at(10, 4), complete: true, items: {} });
    expect(from(4)).toMatchObject({ to: null, complete: false });
  });

  it('works out where a jump ends, and that it needs free ground', () => {
    const scripts = new Scripts({ files: () => [] });
    scripts.add(`[oploc1,pit] @jump(divide(-5, 2));
[label,jump](int $dx)
def_coord $start = movecoord(loc_coord, multiply($dx, -1), 0, 0);
if (map_blocked($start) = true | distance(coord, $start) > 1) {
  return;
}
p_teleport(movecoord(loc_coord, $dx, 0, 0));`);
    const jump = (isBlocked: () => boolean) =>
      scripts.outcome('oploc1,pit', {
        ...{ name: 'pit', next: null, at: at(12, 6), loc: at(10, 5), angle: 0, shape: 0 },
        isBlocked,
      }).to;
    expect(jump(() => false)).toEqual(at(8, 5));
    expect(jump(() => true)).toBeNull();
  });

  it('knows on which side of a line somebody stands', () => {
    const scripts = new Scripts({ files: () => [] });
    scripts.add(`[oploc1,rocks]
if (inzone(0_50_50_4_4, 0_50_50_6_6, coord) = true) {
  p_teleport(movecoord(coord, 5, 0, 0));
}`);
    const from = (x: number) =>
      scripts.outcome('oploc1,rocks', {
        ...{ name: 'rocks', next: null, at: at(x, 5), loc: at(7, 5), angle: 0, shape: 0 },
      }).to;
    expect([from(6), from(8)]).toEqual([at(11, 5), null]);
  });

  it('knows the tiles on which a trap goes off, by how it lies', () => {
    const trap = (angle: number) =>
      ({ ...at(10, 5), shape: 10, angle, type: { key: 'regicide_trap_woodspring' } }) as Scenery;
    const tiles = (angle: number) => [...snares([trap(angle)])];
    expect(tiles(0)).toEqual([spotKey(at(11, 5)), spotKey(at(12, 5))]);
    expect(tiles(1)).toEqual([spotKey(at(10, 5)), spotKey(at(10, 6))]);
  });

  it('has all that the journal may say at a stage, but nothing that it says at several', () => {
    const content = openContent(files);
    const tale = readQuests(content, new Library(content)).find((q) => q.key === 'tale')!;
    expect(tale.stages.find((s) => s.at === 1)!.texts).toEqual([
      'The cook wants an egg. I should look for one in the woods.',
      'I have mended all of the fences.',
      'I have hidden the egg in a crate, and now it is on a ship.',
    ]);
  });

  it('knows a page that is shared by several stages, unless it says nothing about them', () => {
    // On one of two sides, two stages look the same, and there is something that any stage may say.
    const pages = `
if (%tale = 1) { $text = "First."; }
if (%tale = 2) { $text = "Second."; }
if (%tale = 3) { $text = "Third."; }
if (%tale_side = 1 & %tale >= 2) { $text = "On the other side."; }
if (%tale_side = 2 & %tale >= 1) { $text = "I have lost it."; }
~quest_journal("A Short Tale", $text);`;
    const other = {
      ...files,
      read: (folder: string, file: string) =>
        files.read(folder, file).replace('~quest_journal("A Short Tale", $text);', pages),
    };
    const content = openContent(other);
    const tale = readQuests(content, new Library(content)).find((q) => q.key === 'tale')!;
    const at = (stage: number) => tale.stages.find((s) => s.at === stage)!.texts;
    expect([at(1), at(2), at(3)]).toEqual([
      ['First.'],
      ['Second.', 'On the other side.'],
      ['Third.', 'On the other side.'],
    ]);
  });

  it('does not take a warning for a locked door', () => {
    const scripts = new Scripts(openContent(files));
    scripts.add(`[oploc1,hatch]
if (%tale < ^tale_complete) {
  ~chatnpc("Take care down there.");
  ~chatplayer("I will.");
  if_close;
}
p_teleport(movecoord(coord, -1, 0, 0));`);
    const outcome = scripts.outcome('oploc1,hatch', {
      ...{ name: 'hatch', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    expect(outcome).toMatchObject({ to: at(9, 5), quests: [] });
  });

  it('tells gates apart by the guard whose name they pass on', () => {
    const scripts = new Scripts(openContent(files));
    scripts.add(`[oploc1,gate] @pass_gate(old_guard);
[oploc1,grate] @pass_gate(new_guard);
[label,pass_gate](npc $guard)
if (($guard = new_guard & %gold < 2) | ($guard = old_guard & %tale < 4)) {
  return;
}
p_teleport(movecoord(coord, -1, 0, 0));`);
    const use = { name: 'gate', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 };
    expect(scripts.outcome('oploc1,gate', use)).toMatchObject({
      ...{ to: at(9, 5), quests: ['A Short Tale'], stages: { 'A Short Tale': 4 } },
    });
    expect(scripts.outcome('oploc1,grate', use).to).toBeNull();
  });

  it('knows the stages that are only counted, if the journal tells them apart', () => {
    const pages = `
if (%tale = 2) { $text = "Two of them trust me."; }
if (%tale > 2) { $text = "All of them trust me."; }
~quest_journal("A Short Tale", $text);
[opnpc1,elder]
%tale = add(%tale, 1);`;
    const other = {
      ...files,
      read: (folder: string, file: string) =>
        files
          .read(folder, file)
          .replace('~quest_journal("A Short Tale", $text);', pages)
          .replace(/\^tale_complete = \d+/, '^tale_complete = 5'),
    };
    const content = openContent(other);
    const tale = readQuests(content, new Library(content)).find((q) => q.key === 'tale')!;
    expect(tale.stages.map((s) => s.at)).toEqual([0, 1, 2, 5]);
  });

  it('tells what a way takes from what it only takes away, and which quest does instead', () => {
    const scripts = new Scripts(openContent(files));
    scripts.add(`[oploc1,tunnel]
~crumble;
p_teleport(movecoord(coord, -1, 0, 0));
[proc,crumble]
def_int $count = inv_total(inv, boots);
if ($count < 1) {
  return;
}
inv_del(inv, boots, $count);
[oploc1,stairs]
if (inv_total(inv, boots) < 1 & %tale < 4) {
  mes("It is too dark.");
  return;
}
p_teleport(movecoord(coord, -1, 0, 0));`);
    const use = { name: 'tunnel', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 };
    expect(scripts.outcome('oploc1,tunnel', use)).toMatchObject({ to: at(9, 5), items: {} });
    const { to, items, instead } = scripts.outcome('oploc1,stairs', use);
    expect(to).toEqual(at(9, 5));
    expect(Object.values(items)).toEqual([1]);
    expect(instead).toEqual({ quests: ['A Short Tale'], stages: { 'A Short Tale': 4 } });
  });

  it('knows which quest opens a door that asks how far it is', () => {
    const scripts = new Scripts(openContent(files));
    scripts.add(`[oploc1,shut]
switch_int(%tale) {
  case ^tale_complete : p_teleport(movecoord(coord, -1, 0, 0));
  case default : mes("The door is locked.");
}`);
    const outcome = scripts.outcome('oploc1,shut', {
      ...{ name: 'shut', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    expect(outcome).toMatchObject({ to: at(9, 5), quests: ['A Short Tale'] });
    // Some open before the quest is done.
    scripts.add(`[oploc1,early]
if (%tale >= 1) {
  p_teleport(movecoord(coord, -1, 0, 0));
}`);
    const early = scripts.outcome('oploc1,early', {
      ...{ name: 'early', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    expect(early).toMatchObject({ to: at(9, 5), stages: { 'A Short Tale': 1 } });
    // Some only look for something in the middle of a quest.
    scripts.add(`[oploc1,searched]
if (%tale >= 1 & %tale < ^tale_complete) {
  return;
}
p_teleport(movecoord(coord, -1, 0, 0));`);
    const searched = scripts.outcome('oploc1,searched', {
      ...{ name: 'searched', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    expect(searched).toMatchObject({ to: at(9, 5), quests: [] });
    // Some want a key only as long as they are locked.
    scripts.add(`[oploc1,unlocked]
if (%tale < 2) {
  if (inv_total(inv, key) = 0) {
    mes("It is locked.");
    return;
  }
  %tale = 2;
}
p_teleport(movecoord(coord, -1, 0, 0));`);
    const unlocked = scripts.outcome('oploc1,unlocked', {
      ...{ name: 'unlocked', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    expect(unlocked).toMatchObject({ to: at(9, 5), items: {}, stages: { 'A Short Tale': 2 } });
  });

  it('knows who throws things, for which there are rules, and who casts spells', () => {
    const text = `[ai_applayer2,thrower]
~throw_rock;

[proc,throw_rock]
def_int $most = ~npc_ranged_maxhit;

[ai_applayer2,wizard]
~npc_ranged_maxhit;
~npc_cast_spell(windstrike);`;
    const scripts = new Scripts({
      files: (kind) => (kind === 'rs2' ? [{ file: 'x.rs2', text }] : []),
    });
    expect(['thrower', 'wizard', 'rat'].map((name) => scripts.shoots(name, null))).toEqual([
      true,
      false,
      false,
    ]);
    expect(['thrower', 'wizard', 'rat'].map((name) => scripts.means(name, null))).toEqual([
      ['range'],
      ['range', 'magic'],
      ['melee'],
    ]);
  });

  it('follows a double door that looks for its other half', () => {
    const scripts = new Scripts({ files: () => [] });
    scripts.add(`[oploc1,double]
loc_findallzone(loc_coord);
while (.loc_findnext = true) {
  if (.loc_category = double_door_right) {
    mes("There it is.");
  }
}
p_teleport(movecoord(coord, -1, 0, 0));`);
    const outcome = scripts.outcome('oploc1,double', {
      ...{ name: 'double', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    expect(outcome).toMatchObject({ to: at(9, 5), complete: true });
  });

  it('knows at which stages of a quest a door is shut that is open else', () => {
    const scripts = new Scripts(openContent(files));
    scripts.add(`[oploc1,arena]
switch_int(%tale) {
  case 2, 3 : mes("Stay a little longer.");
  case default : p_teleport(movecoord(coord, -1, 0, 0));
}`);
    const outcome = scripts.outcome('oploc1,arena', {
      ...{ name: 'arena', next: null, at: at(10, 5), loc: at(10, 5), angle: 0, shape: 0 },
    });
    const { levels, items, shut } = outcome;
    expect(outcome).toMatchObject({ to: at(9, 5), quests: [], shut: { 'A Short Tale': [2, 3] } });
    const opens = (more: Partial<Traveller>) =>
      canUse({ levels, items, shut }, { ...who, ...more }, new Set());
    expect(opens({})).toBe(true);
    expect(opens({ stages: { 'A Short Tale': 2 } })).toBe(false);
    expect(opens({ quests: ['A Short Tale'], stages: { 'A Short Tale': 2 } })).toBe(true);
  });

  it('knows what fire takes, with and without the shield against it', () => {
    const text = `[ai_opplayer2,drake]
~drake_fire;

[proc,drake_fire]
def_int $maxhit = 70;
if (inv_total(worn, antidragonbreathshield) > 0) {
  $maxhit = sub($maxhit, 60);
}
~damage_self(randominc($maxhit));

[ai_opplayer2,rat]
~npc_meleeattack;`;
    const scripts = new Scripts({
      files: (kind) => (kind === 'rs2' ? [{ file: 'x.rs2', text }] : []),
    });
    expect(scripts.fire('drake', null)).toEqual({ bare: 70, shielded: 10 });
    expect(scripts.fire('rat', null)).toBeNull();
  });

  it('tells plain blows in a script of its own from spells', () => {
    const text = `[ai_opplayer2,_shade] ~shade_hit;
[proc,shade_hit]
def_int $most = ~npc_melee_maxhit;
[ai_opplayer2,king]
if (random(2) = 0) ~npc_meleeattack;
else ~player_projectile(npc_coord, coord, uid);
[proc,npc_meleeattack] def_int $most = ~npc_melee_maxhit;`;
    const scripts = new Scripts({
      files: (kind) => (kind === 'rs2' ? [{ file: 'x.rs2', text }] : []),
    });
    const all = [scripts.onlyHits('loar', 'shade'), scripts.onlyHits('king', null)];
    expect([...all, scripts.onlyHits('cow', null)]).toEqual([true, false, false]);
  });

  it('knows the strikes of those who never come near', () => {
    const text = `[ai_timer,spook]
~spook_crane;
~spook_throw;

[proc,spook_crane]
def_int $damage = 0;
if (random(3) = 0) $damage = randominc(10);
strongqueue(spook_damage, 2, $damage);

[proc,spook_throw]
def_int $max = 15;
def_int $damage = 0;
if (random(3) = 0) $damage = randominc($max);
strongqueue(spook_damage, 2, $damage);

[ai_timer,rat]
npc_say("Squeak!");`;
    const scripts = new Scripts({
      files: (kind) => (kind === 'rs2' ? [{ file: 'x.rs2', text }] : []),
    });
    expect(['spook', 'rat'].map((name) => scripts.strikes(name, null))).toEqual([15, null]);
  });

  it('knows what a creature that fights in a way of its own takes, if its scripts say it', () => {
    const text = `[ai_opplayer2,demon]
if (~demon_dagger = true) {
  return;
}
~npc_meleeattack;

[proc,demon_dagger]()(boolean)
queue(damage_player, 0, random(16));
return(true);

[ai_applayer2,demon]
~npc_cast_spell(^demon_fire, 5);

[proc,npc_cast_spell](int $spell, int $rate)
~playerhit_n_magic(12);

[ai_opplayer2,knight]
npc_say("Ha!");
~npc_default_attack;

[ai_opplayer2,ghost]
~drain_all;
~damage_self(20);`;
    const scripts = new Scripts({
      files: (kind) => (kind === 'rs2' ? [{ file: 'x.rs2', text }] : []),
    });
    const most = (name: string, fire: number) =>
      scripts.tricks(name, null, new Map([['demon_fire', fire]]));
    expect([most('demon', 18), most('demon', 9)]).toEqual([18, 15]);
    expect([most('knight', 18), most('ghost', 18)]).toEqual([0, null]);
    expect(scripts.tricks('demon', null, new Map())).toBeNull();
  });

  it('gives ladders, trapdoors and ships as links', () => {
    const { data } = readWorld(openContent(files));
    const kinds = new Set(data.links.map((l) => `${l.use.name} ${l.use.option}`));
    expect([...kinds].sort()).toEqual([
      'Broken fence Climb-over',
      'Cave Search',
      'Gate Open', // the toll gate, which is always there
      'Gnome pilot Talk-to',
      'Ladder Climb-down',
      'Ladder Climb-up',
      'Monk Talk-to',
      'Seaman Lorris Talk-to',
      'Trapdoor Climb-down',
      'Wall Open', // of the maze
      'Web Slash',
    ]);
    const up = data.links.find((l) => l.use.option === 'Climb-up' && l.from.z < 6400)!;
    expect(up.to).toEqual({ ...up.from, level: 1 });
  });

  it('gives what things are worth', () => {
    expect([atlas.value('Pretty gem'), atlas.value('Coins'), atlas.value('Moon')]).toEqual([
      ...[70, 1, null],
    ]);
  });

  it('has a place in the bank for each thing: coins, arms by style, then the rest', () => {
    const of = (name: string) => atlas.shelved(name);
    const names = [
      ...['Coins', 'Bronze arrow', 'Shrimps', 'Shortbow', 'Hammer', 'Raw shrimps', 'Burnt shrimp'],
    ];
    const places = names.map((name) => of(name)!.place);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(of('Shortbow')).toMatchObject({ shelf: 'ranged' });
    expect(of('Oak logs (noted)')).toEqual(of('Oak logs'));
    expect(of('Moon')).toBeNull();
  });

  it('takes for useless only what no script does anything with', () => {
    const isUseless = (name: string) => atlas.shelved(name)?.shelf === 'useless';
    expect(isUseless('Burnt shrimp')).toBe(true);
    // An animal is milked into it, it can be buried, it is worn, and it is made into something.
    for (const name of ['Bucket', 'Bones', 'Shortbow', 'Oak logs']) {
      expect(isUseless(name)).toBe(false);
    }
  });

  it('is only built again for other content', () => {
    const file = path.join(dir, 'knowledge.sqlite');
    expect(isCurrent(file, 'abc')).toBe(true);
    expect(isCurrent(file, 'def')).toBe(false);
    expect(isCurrent(path.join(dir, 'none.sqlite'), 'abc')).toBe(false);
  });
});

describe('routes', () => {
  it('go step by step, and through a door', () => {
    const route = atlas.route(at(28, 40), at(33, 40), who)!;
    expect(route.steps.map((s) => s.x - 3200)).toEqual([29, 30, 31, 32, 33]);
    expect(route.steps[1]!.by).toMatchObject({ ...at(30, 40), option: 'Open', moves: false });
    expect(route.short).toBe(0);
  });

  it('do not use a door that did not work', () => {
    const shut = new Set([spotKey(at(30, 40))]);
    expect(atlas.route(at(28, 40), at(33, 40), who, shut)).toBeNull();
  });

  it('go through the walls of the maze only the way that they open', () => {
    const maze = (x: number, z: number) => ({ x: 2880 + x, z: 4544 + z, level: 0 });
    const [west, east] = [maze(11, 11), maze(30, 32)];
    const through = (route: Route | null) =>
      route?.steps.flatMap((s) => (s.by ? [s.by.z - 4544] : []));
    expect(through(atlas.route(west, east, who))).toEqual([50]);
    expect(through(atlas.route(east, west, who))).toEqual([10]);
    // The last one leads into the shrine.
    expect(atlas.route(west, maze(31, 32), who)?.short).toBeGreaterThan(0);
  });

  it('climb a fence that others use too, on to its own tile', () => {
    const inside = at(40, 54);
    expect(used(atlas.route(at(5, 5), inside, who))).toEqual([
      'Door Open',
      'Broken fence Climb-over',
    ]);
    expect(used(atlas.route(inside, at(40, 48), who))).toEqual(['Broken fence Climb-over']);
    expect(atlas.find('Old yard', at(5, 5), who)).toEqual({ name: 'Old yard', ...inside });
  });

  it('are found for an animal that goes away from whoever is behind it', () => {
    const way = atlas.drive(at(10, 15), at(15, 20), at(9, 15))!;
    expect(way).toHaveLength(10);
    // It goes on as it was going, and round one corner.
    expect([way[0], way[4], way[5]]).toEqual([at(11, 15), at(15, 15), at(15, 16)]);
    // Nobody can get behind it by the water, and doors stay closed for it.
    expect(atlas.drive(at(1, 20), at(5, 20), at(2, 20))).toBeNull();
    expect(atlas.drive(at(27, 40), at(32, 40), at(26, 40))).toBeNull();
  });

  it('tell when a place can only be got near to', () => {
    const vault = atlas.places().find((p) => p.name === 'Vault')!;
    expect(vault.outside).toBe(true);
    expect(atlas.places().filter((p) => p.outside)).toEqual([vault]);
  });

  it('climb ladders and go down trapdoors', () => {
    expect(used(atlas.route(at(5, 5), at(8, 8, 1), who))).toEqual(['Ladder Climb-up']);
    const cellar = { x: 3225, z: 9625, level: 0 };
    expect(used(atlas.route(at(5, 5), cellar, who))).toEqual(['Trapdoor Climb-down']);
    expect(used(atlas.route(cellar, at(5, 5), who))).toEqual(['Ladder Climb-up']);
  });

  it('end beside what cannot be stood on', () => {
    expect(atlas.route(at(5, 5), at(12, 12), who)).toMatchObject({ short: 1 });
  });

  it('keep away from what would attack a weak character', () => {
    const near = (combat: number) =>
      atlas
        .route(at(25, 20), at(25, 42), { ...who, combat })!
        .steps.filter((s) => Math.abs(s.x - 3225) <= 3 && Math.abs(s.z - 3230) <= 3).length;
    expect(near(3)).toBe(0);
    expect(near(126)).toBeGreaterThan(0);
  });

  it('know what to answer where the way in asks', () => {
    const inside = { x: 3210, z: 9610, level: 0 };
    const [by] = atlas.route(at(8, 42), inside, who)!.steps.flatMap((s) => s.by ?? []);
    expect(by).toMatchObject({ name: 'Cave', answers: ['I will go in.'] });
  });

  it('take a ship for those who can pay for it', () => {
    const island = { x: 2950, z: 3145, level: 1 };
    const route = atlas.route(at(40, 40), island, rich);
    expect(route!.steps.find((s) => s.by)!.by).toMatchObject({
      npc: true,
      answers: ['Yes please.'],
      items: { Coins: 30 },
    });
    expect(atlas.route(at(40, 40), island, who)).toBeNull();
    expect(atlas.missing(at(40, 40), island, who)).toBe('30 Coins');
  });

  it('cut a web with whatever cuts it, and name what the bank has for that', () => {
    const [out, inside] = [at(40, 15), at(50, 10)];
    const cutter = { ...who, items: { Knife: 1 } };
    const [by] = atlas.route(out, inside, cutter)!.steps.flatMap((s) => s.by ?? []);
    expect(by).toMatchObject({ name: 'Web', option: 'Slash', with: 'Knife', moves: false });
    expect(atlas.route(out, inside, who)).toBeNull();
    // Whoever goes to the web itself comes before it, and cuts it there.
    const beside = atlas.route(out, at(46, 10), cutter)!;
    expect([beside.short, used(beside)]).toEqual([1, []]);
    const missing = (stored?: Record<string, number>) => atlas.missing(out, inside, who, stored);
    expect(missing({ Knife: 2 })).toBe('1 Knife (or another that does it)');
    expect(missing()).toMatch(/^1 .+ \(or another that does it\)$/);
  });

  it('use what a quest opens, once it is done', () => {
    const top = at(46, 57, 2);
    expect(atlas.route(at(40, 58), top, who)).toBeNull();
    expect(atlas.missing(at(40, 58), top, who)).toBe('the quest "A Short Tale" done');
    const done = { ...who, quests: ['A Short Tale'] };
    expect(used(atlas.route(at(40, 58), top, done))).toEqual(['Ladder Climb-up']);
  });

  it('use what a quest opens on the way, from the stage that it asks for', () => {
    const terms = {
      levels: {},
      items: {},
      quests: ['A Short Tale'],
      stages: { 'A Short Tale': 2 },
    };
    const opens = (more: Partial<Traveller>) => canUse(terms, { ...who, ...more }, new Set());
    expect(opens({})).toBe(false);
    expect(opens({ stages: { 'A Short Tale': 1 } })).toBe(false);
    expect(opens({ stages: { 'A Short Tale': 2 } })).toBe(true);
    expect(opens({ quests: ['A Short Tale'] })).toBe(true);
    // Whoever only asks for what is open still finds shut what a quest shuts.
    expect(opens({ stages: { 'A Short Tale': 2 }, onlyOpen: true })).toBe(false);
    const gate = { levels: {}, items: {}, shut: { 'A Short Tale': [2] } };
    const at2 = { ...who, stages: { 'A Short Tale': 2 }, onlyOpen: true as const };
    expect(canUse(gate, at2, new Set())).toBe(false);
  });

  it('do not use magic that would break what is carried', () => {
    const terms = { levels: {}, items: {}, breaks: ['Vase'] };
    const opens = (items: Record<string, number>) => canUse(terms, { ...who, items }, new Set());
    expect([opens({}), opens({ Vase: 0 }), opens({ Vase: 1 })]).toEqual([true, true, false]);
  });

  it('lead round those who stand in the way and never leave', () => {
    const settings = ['moverestrict=nomove', 'blockwalk=all', 'size=2'];
    const standing = (more: string[]) => {
      const read = (folder: string, file: string) => {
        const text = files.read(folder, file);
        return file === 'all.npc'
          ? text.replace('name=Seaman Lorris', ['name=Seaman Lorris', ...more].join('\n'))
          : text;
      };
      const { closed } = readWorld(openContent({ ...files, read }));
      return [at(60, 30), at(61, 31), at(62, 30)].map((t) => closed.canStand(0, t.x, t.z));
    };
    expect(standing([])).toEqual([true, true, true]);
    expect(standing(settings)).toEqual([false, false, true]);
  });

  it('fly with the gnomes by the button of the place', () => {
    const field = { x: 46 * 64 + 30, z: 49 * 64 + 30, level: 0 };
    const done = { ...who, quests: ['The Grand Tree'] };
    expect(atlas.route(at(5, 5), field, who)).toBeNull();
    const route = atlas.route(at(5, 5), field, done);
    expect(route!.steps.find((s) => s.by)!.by).toMatchObject({ npc: true, press: 827 });
  });

  it('take nobody to Entrana with arms', () => {
    const island = { x: 44 * 64 + 18, z: 52 * 64 + 3, level: 1 };
    const armed = { ...who, items: { 'Bronze dagger': 1, Knife: 1 } };
    expect(used(atlas.route(at(5, 40), island, who))).toEqual(['Monk Talk-to']);
    expect(atlas.route(at(5, 40), island, armed)).toBeNull();
    expect(atlas.missing(at(5, 40), island, armed)).toMatch(/so Bronze dagger would have to stay/);
  });
});

describe('places', () => {
  it('are found by name, also what stands there', () => {
    expect(atlas.find('hometown', at(5, 5), who)).toMatchObject({ name: 'Hometown', ...at(5, 5) });
    expect(atlas.find('ogre', at(5, 5), who)).toMatchObject({ name: 'Ogre', ...at(25, 30) });
    expect(atlas.find('the ogre near Hometown', at(5, 5), who)).toMatchObject({ name: 'Ogre' });
    expect(atlas.find('Atlantis', at(5, 5), who)).toBeNull();
    // Whole kingdoms are no places to go to.
    expect(atlas.find('kingdom', at(5, 5), who)).toBeNull();
    expect(atlas.near(at(8, 8))).toMatchObject({ name: 'Hometown' });
    expect(atlas.nearestBank(at(5, 5), who)).toMatchObject({ name: 'Hometown bank' });
  });

  it('have the bank that is on the way to where someone goes', () => {
    const file = path.join(dir, 'banks.sqlite');
    buildKnowledge(files, file, 'abc');
    const db = new DatabaseSync(file);
    db.exec(`INSERT INTO place VALUES ('Next bank', 3210, 3202, 0, 1, 0, 0)`);
    db.close();
    const banks = new Atlas(file);
    const [from, to] = [at(18, 2), at(30, 2)];
    expect(banks.nearestBank(from, who)).toMatchObject({ name: 'Next bank' });
    expect(banks.nearestBank(from, who, at(2, 2))).toMatchObject({ name: 'Next bank' });
    expect(banks.nearestBank(to, who, at(55, 55))).toMatchObject({ name: 'Hometown bank' });
    banks.close();
  });

  it('say how many of something are near, or where the nearest is', () => {
    // The rocks are at 40,8, and a gem that lies about somewhere is not gathered.
    const gems = (from: Spot) => atlas.around('item', 'Pretty gem', from, 10, who);
    expect(gems(at(38, 5))).toEqual({ here: 1, nearest: null });
    expect(gems(at(10, 5))).toMatchObject({ here: 0, nearest: { ...at(40, 8), name: 'Hometown' } });
    expect(gems(at(38, 5, 1))).toMatchObject({ here: 0 });
    expect(atlas.around('npc', 'ogres', at(20, 30), 10, who)).toMatchObject({ here: 1 });
    expect(atlas.around('npc', 'Dragon', at(5, 5), 10, who)).toBeNull();
    expect(atlas.around('item', 'Coins', at(5, 5), 10, who)).toBeNull();
  });

  it('say what can be gathered, and where', () => {
    expect(atlas.resources).toEqual([
      {
        ...{ item: 'Pretty gem', skill: 'mining', level: 1, xp: 5, option: 'Mine' },
        ...{ needs: ['pickaxe'], kinds: [10] },
      },
    ]);
    const [rock, ...others] = atlas.workplaces(at(5, 5), who);
    expect(others).toEqual([]);
    expect(rock).toMatchObject({ item: 'Pretty gem', ...at(40, 8), count: 1, attackers: [] });
    expect(rock!.bank).toMatchObject({ name: 'Hometown bank' });
    expect(rock!.way).toBeGreaterThan(30);
  });

  it('say what can be had without a skill, and what it takes', () => {
    const find = (item: string) => atlas.finds.find((f) => f.item === item);
    expect(find('Pretty gem')).toMatchObject({ how: 'lies there', spots: [at(5, 5)] });
    const grain = find('Grain');
    expect(grain).toMatchObject({ how: 'picked', every: 20, takes: [] });
    expect(grain!.each).toEqual([{ interact: 'Wheat', option: 'Pick', at: null }]);
    expect(grain!.spots.reduce((n, s) => n + s.count, 0)).toBe(2);
    expect(find('Bucket of milk')).toMatchObject({
      ...{ how: 'from an animal', takes: ['Bucket'], each: [{ use: 'Bucket', on: 'Cow' }] },
    });
    expect(find('Pot of flour')).toMatchObject({
      ...{ how: 'milled', takes: ['Grain', 'Pot'] },
      each: [
        { use: 'Grain', on: 'Hopper', at: at(6, 38) },
        { interact: 'Hopper controls', option: 'Operate', at: at(6, 36) },
      ],
      after: [{ use: 'Pot', on: 'Flour bin', at: at(8, 36) }],
    });
  });

  it('are put in order by the way there, and things have their names', () => {
    const spots = [at(50, 5), at(8, 5), { x: 1, z: 1, level: 0 }];
    const near = atlas.nearest(at(5, 5), spots, who);
    expect(near.map(({ x }) => x)).toEqual([3208, 3250]);
    expect(near[0]!.way).toBeLessThan(near[1]!.way);
    expect(atlas.called('oak log')).toBe('Oak logs');
    expect(atlas.called('SHRIMPS')).toBe('Shrimps');
    expect(atlas.called('dragon')).toBeNull();
    // Nothing is called just that.
    expect(atlas.called('prayer potion')).toBe('Prayer potion(2)');
  });

  it('say what can be made, and where', () => {
    const shrimps = atlas.recipes.find((r) => r.product === 'Shrimps');
    expect(shrimps).toMatchObject({
      ...{ skill: 'cooking', level: 1, xp: 30, stations: ['range', 'fire'] },
      materials: [{ item: 'Raw shrimps', count: 1 }],
    });
    const bow = atlas.recipes.find((r) => r.product === 'Oak shortbow');
    expect(bow).toMatchObject({ tools: ['Knife'], how: { buttons: { 1: 8874, x: 8871 } } });
    const all = atlas.stations(at(5, 5), who);
    expect(all.map((s) => s.kind).toSorted()).toEqual(['altar', 'anvil', 'range', 'water']);
    expect(all[0]!.bank?.steps).toBeLessThan(15);
    expect(atlas.foods).toEqual({ Shrimps: 3 });
  });

  it('say how often somebody comes near a place', () => {
    const work = [
      { ...at(28, 30), item: 'Pretty gem' },
      { ...at(29, 30), item: 'Pretty gem' },
    ];
    const ogre = {
      ...at(25, 30),
      name: 'Ogre',
      fights: 53,
      hit: 7,
      range: 3,
      always: false,
      wander: 2,
    };
    // It is near enough for the first on four of the five columns it
    // walks in, for the other on three.
    expect(attackersAt(work, [ogre])).toMatchObject([{ name: 'Ogre', level: 53, often: 0.7 }]);
    expect(attackersAt([{ ...at(31, 30) }], [ogre])).toMatchObject([{ often: 0.2 }]);
    expect(attackersAt([{ ...at(40, 30) }], [ogre])).toEqual([]);
    expect(attackersAt([{ ...at(28, 30, 1) }], [ogre])).toEqual([]);
  });

  it('say who attacks first', () => {
    expect(atlas.hunters).toEqual({ Ogre: { range: 3, hits: { 53: 5 } } });
  });

  it('say who attacks anyone, and who does although nobody can attack it', () => {
    const all = new Map([
      ['pack/npc.pack', '1=dog\n2=ghost\n3=guard'],
      [
        'scripts/all.npc',
        `
[dog]
name=Dog
op2=Attack
huntmode=fair
huntrange=5
[ghost]
name=Ghost
huntmode=fierce
huntrange=2
[guard]
name=Guard
huntmode=fierce
huntrange=2
`,
      ],
      [
        'scripts/all.hunt',
        `
[fierce]
type=player
find_newmode=opplayer2
check_nottoostrong=off
[fair]
type=player
find_newmode=opplayer2
check_nottoostrong=off
check_notcombat=%lastcombat
`,
      ],
    ]);
    const scripts = new Scripts({ files: () => [] });
    scripts.add('[ai_opplayer2,ghost]\nnpc_say("Boo!");');
    const hunts = [...creatures(openContent(filesFrom(all)), scripts).values()].map((c) => c.hunts);
    expect(hunts).toMatchObject([
      { range: 5, always: true, afar: false, joins: false },
      // It does not ask whether someone is being fought already.
      { range: 2, always: true, afar: false, joins: true },
      null,
    ]);
  });
});

describe('lookup', () => {
  it('answers shortly, with the nearest place', () => {
    expect(atlas.lookup('ogre', at(5, 5), who)).toMatch(/^Ogre \(npc\): Combat level 53.*Nearest:/);
    expect(atlas.lookup('where is a pretty gem', at(5, 5), who)).toMatch(
      /^Pretty gem \(item\): It shines\. Worth 70 coins.*right here/,
    );
    // From the cellar, the ogre is not underground but above.
    const cellar = { x: 3225, z: 9625, level: 0 };
    expect(atlas.lookup('ogre', cellar, who)).toMatch(/Nearest: above ground at 3225,3230,0, near/);
    expect(atlas.near(cellar)).toEqual(atlas.near(at(25, 25)));
    // Nobody is called that, but part of it is somebody's name.
    expect(atlas.lookup('hill ogre', at(5, 5), who)).toMatch(/^Ogre \(npc\)/);
    expect(atlas.lookup('unicorn', at(5, 5), who)).toBe('Nothing is known about "unicorn".');
    expect(atlas.lookup('"; DELETE', at(5, 5), who)).toMatch(/^Nothing/);
    expect(atlas.lookup('???', at(5, 5), who)).toMatch(/^Nothing/);
  });

  it('knows what somebody leaves behind who lives somewhere', () => {
    const content = openContent(files);
    const npcs = [...readWorld(content).npcs.values()];
    const left = leavings(content, npcs, new Library(content));
    // Its script says nothing of bones. The ogre has no script, and so it leaves them.
    expect(left.get('druid')).toEqual([
      { item: 'Herb', count: 1, share: 0.25 },
      { item: 'Clue scroll', count: 1, share: 1 / 64 },
    ]);
    expect(atlas.lairs(at(5, 5), who)).toMatchObject([
      { name: 'Ogre', leaves: [{ item: 'Bones', count: 1, share: 1 }] },
    ]);
    const [bones, horn] = ['Bones', 'Horn'].map((item) => ({ item, count: 1, share: 1 }));
    expect(shared([[bones!, horn!], [bones!]])).toEqual([bones, { ...horn, share: 0.5 }]);
  });

  it('knows a rare thing with a roll of its own from what is always left', () => {
    const script = `
[ai_queue3,ogre]
def_int $random = random(100);
obj_add(npc_coord, npc_param(death_drop), 1, ^lootdrop_duration);
if (random(500) = 0) {
  obj_add(npc_coord, gem, 1, ^lootdrop_duration);
  return;
}
if ($random < 20) {
  obj_add(npc_coord, knife, 1, ^lootdrop_duration);
} else if ($random < 50) {
  obj_add(npc_coord, logs, calc(random(3) + 1), ^lootdrop_duration);
}`;
    const content = openContent({
      list: (folder) => [...files.list(folder), ...(folder === 'scripts' ? ['ogre.rs2'] : [])],
      read: (folder, file) => (file === 'ogre.rs2' ? script : files.read(folder, file)),
    });
    const { npcs } = readWorld(content);
    const library = new Library(content);
    // Nobody leaves gems more often.
    const [gem] = facts(content, npcs, new Map(), library)
      .subjects()
      .filter((s) => s.name === 'Pretty gem');
    expect(gem!.text).toContain('Dropped by Ogre level 53 (1 in 500).');
    // Whoever gets the gem gets nothing else.
    const rest = 499 / 500;
    expect(leavings(content, npcs.values(), library).get('ogre')).toEqual([
      { item: 'Bones', count: 1, share: 1 },
      { item: 'Oak logs', count: 1, share: expect.closeTo(0.3 * rest) },
      { item: 'Knife', count: 1, share: expect.closeTo(0.2 * rest) },
      { item: 'Pretty gem', count: 1, share: 1 / 500 },
    ]);
  });

  describe('a table that several share', () => {
    const script = `
[ai_queue3,ogre] @ogre_rest;

[label,ogre_rest]
gosub(npc_death);
if (npc_findhero = ^false) {
  return;
}
def_int $random = randominc(99);
if ($random < 20 & map_members = ^true) {
  obj_add(npc_coord, knife, 1, ^lootdrop_duration);
} else if ($random < 50) {
  obj_add(npc_coord, logs, 1, ^lootdrop_duration);
} else {
  obj_add(npc_coord, ~jewels, ^lootdrop_duration);
}
if (%quest = 3) {
  obj_add(npc_coord, statue, 1, ^lootdrop_duration);
}

[proc,jewels]()(namedobj, int)
if (random(4) = 0) {
  if (coordz(coord) > 6400) {
    return (pickaxe, 1);
  }
  return (gem, 1);
}
`;
    const content = openContent({
      list: (folder) => [...files.list(folder), ...(folder === 'scripts' ? ['ogre.rs2'] : [])],
      read: (folder, file) => (file === 'ogre.rs2' ? script : files.read(folder, file)),
    });
    const { npcs } = readWorld(content);
    const library = new Library(content);
    const left = (where: 'above' | 'below') =>
      Object.fromEntries(
        leavings(content, npcs.values(), library, where)
          .get('ogre')!
          .map((d) => [d.item, d.share]),
      );

    it('counts with its share, and by where somebody is killed', () => {
      const usual = { Knife: 0.2, 'Oak logs': expect.closeTo(0.3) as number, Statue: 1 };
      expect(left('above')).toEqual({ ...usual, 'Pretty gem': 0.125 });
      expect(left('below')).toEqual({ ...usual, 'Bronze pickaxe': 0.125 });
    });

    it('is told of those who live where it gives a thing', () => {
      const told = (homes?: ReadonlyMap<string, ReadonlySet<'above' | 'below'>>) =>
        facts(content, npcs, new Map(), library, homes)
          .subjects()
          .find((s) => s.name === 'Pretty gem')!.text;
      expect(told()).toContain('Dropped by Ogre level 53 (1 in 8, above ground only).');
      expect(told(new Map([['ogre', new Set(['above'] as const)]]))).toContain('Ogre level 53');
    });
  });

  it('has one entry for all clue scrolls, and knows each by its number', () => {
    const all = atlas.lookup('clue scroll', at(5, 5), who);
    expect(all).toMatch(
      /^Clue scroll \(item\): A step of a treasure trail\..*Druid level 13 \(1 in 64\)/,
    );
    expect(all).not.toMatch(/Clue scroll \(\d/);
    expect(atlas.leftBy('Clue scroll')).toBe('Druid level 13 (1 in 64)');
    expect(atlas.called('clue scroll')).toBe('Clue scroll');
    expect(['Clue scroll', 'Clue scroll (27)'].map((n) => atlas.value(n))).toEqual([1, 2]);
    // The other one is never handed out.
    expect(Object.keys(atlas.clues)).toEqual(['Clue scroll (27)']);
    expect(atlas.clues['Clue scroll (27)']).toMatchObject({
      kind: 'talk',
      text: 'Ask the monk.',
    });
  });

  it('knows who leaves herbs behind, and what they may turn out to be', () => {
    expect(atlas.leftBy('Herb')).toBe('Druid level 13 (1 in 4)');
    expect(atlas.leftBy('Knife')).toBeNull();
    const herbs = atlas.recipes.filter((r) => r.how.own === 'Identify');
    expect(herbs.map((r) => [r.product, r.level, r.share])).toEqual([
      ['Guam leaf', 3, 0.25],
      ['Tarromin', 11, 0.75],
    ]);
  });
});

describe('walls', () => {
  const wall = (x: number, z: number, shape: number, angle = 0) =>
    ({
      ...{ level: 0, x, z, shape, angle },
      type: { blocks: true, active: true, closedSides: 0, width: 1, length: 1 },
    }) as unknown as Scenery;
  const land = (...all: Scenery[]) => {
    const walls = new Collision();
    walls.open(0, 0, 0);
    for (const it of all) walls.place(it);
    return walls;
  };

  it('stop looking, but what stands on the last tile is seen', () => {
    // A block at 5,5, and a wall on the west side of 9,5.
    const walls = land(wall(5, 5, 10), wall(9, 5, 0));
    const sees = (x: number, z: number, tx: number, tz: number) =>
      walls.sees(0, { x, z }, { x: tx, z: tz });
    expect([sees(3, 5, 7, 5), sees(3, 5, 5, 5), sees(3, 4, 7, 4)]).toEqual([false, true, true]);
    expect([sees(8, 5, 9, 5), sees(9, 5, 8, 5), sees(8, 6, 9, 6)]).toEqual([false, false, true]);
    // Nobody can walk onto what stands there.
    const leads = (tx: number) => walls.leads(0, { x: 3, z: 5 }, { x: tx, z: 5 });
    expect([leads(4), leads(5), leads(7)]).toEqual([true, false, false]);
  });

  it('leave the others as they are when one is taken away', () => {
    const [gate, fence, crate] = [wall(5, 5, 0), wall(5, 5, 0, 1), wall(4, 5, 10)];
    const walls = land(gate, fence, crate);
    walls.block(0, 5, 6);
    walls.lift(gate, [fence, crate]);
    const without = land(fence, crate);
    without.block(0, 5, 6);
    expect(walls.squares).toEqual(without.squares);
  });

  it('are used from all sides but from behind their tile', () => {
    const door = wall(5, 5, 0);
    const from = [...land(door).around(door)].map(({ x, z }) => `${x},${z}`).sort();
    expect(from).toEqual(['4,5', '5,4', '5,5', '5,6']);
  });

  const creature = { config: { lines: [] }, key: 'beast' } as unknown as Creature;
  const follow = (walls: Collision, body: Body, to: Tile) => {
    const way = [body];
    for (let i = 0; i < 9; i++) {
      const next = chase(walls, 0, way.at(-1)!, to);
      if (!next || touches(walls, 0, way.at(-1)!, to)) break;
      way.push(next);
    }
    return way.map(({ x, z }) => `${x},${z}`);
  };

  it('hold up creatures, which walk straight at somebody', () => {
    const rock = land(wall(5, 5, 10));
    expect(follow(rock, { x: 3, z: 5, size: 1 }, { x: 7, z: 5 })).toEqual(['3,5', '4,5']);
    expect(follow(land(), { x: 3, z: 3, size: 1 }, { x: 7, z: 5 }).at(-1)).toBe('6,5');
  });

  it('hold up large creatures where a small one gets through', () => {
    const gap = land(wall(5, 5, 10), wall(5, 3, 10));
    expect(follow(gap, { x: 2, z: 4, size: 1 }, { x: 8, z: 4 }).at(-1)).toBe('7,4');
    const [x, z] = follow(gap, { x: 2, z: 4, size: 2 }, { x: 8, z: 4 }).at(-1)!.split(',');
    expect([Number(x), Number(z)]).toEqual([3, 4]);
  });

  it('are no use slantwise, and no blow gets through them', () => {
    const at = { x: 5, z: 5 };
    expect(touches(land(), 0, { x: 4, z: 4, size: 1 }, at)).toBe(false);
    expect(touches(land(), 0, { x: 4, z: 5, size: 1 }, at)).toBe(true);
    expect(touches(land(wall(5, 5, 0)), 0, { x: 4, z: 5, size: 1 }, at)).toBe(false);
    expect(touches(land(), 0, { x: 3, z: 4, size: 2 }, at)).toBe(true);
  });

  it('make places from which a creature can be flinched', () => {
    const fence = land(wall(32, 31, 0, 1), wall(33, 31, 0, 1));
    const near = (walls: Collision, size = 1) => {
      const own = wallsOf((level, x, z) => walls.exits(level, x, z));
      return snags({ closed: own, open: own }, 0, { x: 32, z: 29, size });
    };
    expect(near(land())).toEqual([]);
    for (const size of [1, 2]) {
      const all = near(fence, size);
      expect(all.length).toBeGreaterThan(0);
      for (const at of all) {
        let body: Body = { x: 32, z: 29, size };
        for (let next: Body | null = body; next; next = chase(fence, 0, body, at)) body = next;
        expect(touches(fence, 0, body, at)).toBe(false);
      }
    }
    // Whoever may come through an open door is not held off by it.
    const [closed, open] = [fence, land()].map((walls) =>
      wallsOf((level, x, z) => walls.exits(level, x, z)),
    );
    expect(snags({ closed: closed!, open: open! }, 0, { x: 32, z: 29, size: 1 })).toEqual([]);
  });

  it('make a tile safe that a creature is stuck in front of, if they can be looked over', () => {
    // A long table, which nobody walks over but anybody can look over.
    const table = land(...Array.from({ length: 40 }, (_, i) => wall(30, 10 + i, 10)));
    const home = { x: 26, z: 30 };
    const behind = { x: 32, z: 30 };
    const low = { walls: table, screens: land() };
    expect(judge(low, 0, behind, creature, home, 10)).toMatchObject({ hits: 1, isOpen: false });
    expect(judge(low, 0, { x: 28, z: 30 }, creature, home, 10)).toMatchObject({ isOpen: true });
    expect(judge({ walls: table, screens: table }, 0, behind, creature, home, 10)?.hits).toBe(0);
    // Out of the range in which it goes after anybody.
    expect(judge(low, 0, { x: 40, z: 30 }, creature, home, 10)).toBeNull();
  });
});
