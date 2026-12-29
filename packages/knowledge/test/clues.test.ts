import { describe, expect, it } from 'vitest';
import type { Spot } from '@harness/protocol';
import { cluesInPlay, readClues } from '../src/clues.ts';
import { filesFrom, openContent } from '../src/content.ts';
import { creatures } from '../src/creatures.ts';
import { Library } from '../src/runescript.ts';
import { sceneryTypes } from '../src/scenery.ts';
import { Scripts } from '../src/script.ts';

const clue = (key: string, ...lines: string[]) =>
  [`[trail_clue_${key}]`, 'name=Clue scroll', 'desc=A clue.', ...lines].join('\n');
const list = (tier: string, ...keys: string[]) =>
  [`[trail_${tier}_enum]`, ...keys.map((k, i) => `val=${i},trail_clue_${k}`)].join('\n');
const thing = (key: string, name: string, ...more: string[]) =>
  [`[${key}]`, `name=${name}`, ...more].join('\n');

const objs = [
  clue(
    'easy_1',
    'param=trail_desc,Dig by|the @red@old@bla@ well.',
    'param=trail_coord,0_50_50_5_5',
  ),
  clue('easy_2', 'param=trail_loc,yes', 'param=trail_coord,0_50_50_9_9'),
  clue('easy_3'),
  clue('medium_1'),
  clue('medium_2'),
  clue('medium_3', 'param=trail_sextant,yes', 'param=trail_coord,0_50_50_7_7'),
  clue('hard_1', 'param=trail_coord,0_50_58_1_1', 'param=trail_sextant,yes'),
  clue('hard_2'),
  thing('casket', 'Casket'),
  thing('watch', 'Watch'),
  thing('sum', 'Challenge scroll', 'param=trail_challenge_answer,42'),
  thing('pieces', 'Puzzle box', 'iop1=Open'),
  thing('box_key', 'Box key'),
  thing('map', 'Map'),
]
  .join('\n')
  .replace(/(param=trail_coord,0_50_(?:50_5_5|50_7_7|58_1_1))/g, '$1\nparam=trail_casket,casket')
  .replace(/(58_1_1\n.*\nparam=trail_sextant,yes)/, '$1\nparam=trail_guardian,sage');

/** A few clues that no game has, solved by scripts like those of the game. */
const content = openContent(
  filesFrom(
    new Map(
      Object.entries({
        'pack/obj.pack': [
          ...['easy_1', 'easy_2', 'easy_3', 'medium_1', 'medium_2', 'hard_1', 'hard_2'].map(
            (key, i) => `${i + 1}=trail_clue_${key}`,
          ),
          ...['casket', 'watch', 'sum', 'pieces', 'box_key', 'spade', 'map'].map(
            (k, i) => `${i + 8}=${k}`,
          ),
          '15=trail_clue_medium_3',
        ].join('\n'),
        'pack/npc.pack':
          '1=baker\n2=other_baker\n3=teacher\n4=rat\n5=sage\n6=riddler\n7=scholar\n8=sailor',
        'pack/varp.pack': '1=kept_off_blows\n2=kept_off_spells',
        'pack/interface.pack': '1=prayer:against_blows\n2=prayer:against_spells',
        'scripts/interface/prayer.if': [
          '[against_blows]\nscript1op1=pushvar,kept_off_blows',
          '[against_spells]\nscript1op1=pushvar,kept_off_spells',
        ].join('\n'),
        'scripts/all.dbrow': [
          '[blows]\ndata=prayer,^against_blows\ndata=name,Protect from Melee\ndata=level,43',
          '[spells]\ndata=prayer,^against_spells\ndata=name,Protect from Magic\ndata=level,37',
          '[bolt]\ndata=spell,^bolt\ndata=maxhit,20',
        ].join('\n'),
        'pack/loc.pack': '1=box_shut\n2=box_open\n3=safe',
        'scripts/minigames/game_trail/all.enum': [
          list('easy', 'easy_1', 'easy_2', 'easy_3'),
          list('medium', 'medium_1', 'medium_2', 'medium_3'),
          list('hard', 'hard_1', 'hard_2'),
        ].join('\n'),
        'scripts/minigames/game_trail/all.obj': objs,
        'scripts/all.obj': thing('spade', 'Spade', 'iop1=Dig'),
        'scripts/all.npc': [
          thing('baker', 'Baker', 'op1=Talk-to'),
          thing('other_baker', 'Baker', 'op1=Talk-to'),
          thing('teacher', 'Teacher', 'op1=Talk-to'),
          thing('riddler', 'Riddler', 'op1=Talk-to'),
          thing('scholar', 'Scholar', 'op1=Talk-to'),
          thing('sailor', 'Sailor', 'op1=Talk-to'),
          thing('rat', 'Rat', 'op2=Attack', 'vislevel=2'),
          thing('sage', 'Angry sage', 'op2=Attack', 'vislevel=70'),
        ].join('\n'),
        'scripts/all.loc': [
          thing('box_shut', 'Closed box', 'op1=Open'),
          thing('box_open', 'Open box', 'op1=Search'),
          thing('safe', 'Safe', 'op1=Open'),
        ].join('\n'),
        'scripts/all.constant':
          '^false = 0\n^stars_complete = 4\n^bolt = 7\n^against_blows = 1\n^against_spells = 2',
        'scripts/questlist.if': '[stars]\ntype=text\nbuttontype=normal\ntext=Lost Stars',
        'scripts/all.rs2': `
[opheld1,spade]
def_obj $clue = inv_getobj(inv, 0);
if (distance(coord, oc_param($clue, trail_coord)) > 1) return;
if (oc_param($clue, trail_sextant) = true) {
  if (inv_total(inv, watch) = 0 | inv_total(inv, map) = 0) return;
}
if (oc_param($clue, trail_guardian) ! null & testbit(%trail_status, 4) = ^false) {
  npc_add(coord, oc_param($clue, trail_guardian), 500);
  return;
}
inv_add(inv, oc_param($clue, trail_casket), 1);

[oploc1,box_shut] loc_change(box_open, 100);
[oploc1,box_open]
if (inv_total(inv, trail_clue_easy_2) > 0) ~progress_clue_easy(trail_clue_easy_2, "Well.");

[opnpc1,baker]
if (inv_total(inv, trail_clue_easy_3) > 0) ~progress_clue_easy(trail_clue_easy_3, "Well.");
[opnpc1,other_baker] ~chatnpc("Bread?");

[opnpc1,teacher]
if (inv_total(inv, trail_clue_medium_1) = 0) return;
if (inv_total(inv, sum) = 0) {
  inv_add(inv, sum, 1);
  return;
}
p_countdialog;
if (last_int = oc_param(sum, trail_challenge_answer)) {
  ~progress_clue_medium(trail_clue_medium_1, "Right.");
}

[proc,update_questlist]
~send_quest_progress_colour(questlist:stars, %stars, ^stars_complete);

[opnpc1,scholar]
if (%stars > 0 & %stars < ^stars_complete) {
  ~chatnpc("Not now.");
  return;
}
def_int $n = ~p_choice2("I am lost.", 1, "Tell me of trails.", 2);
if ($n = 1) return;
if (%trail_status = 0) {
  %trail_status = 32;
} else if (%trail_status = 64 & inv_total(inv, map) = 0) {
  if (~p_choice2("Nothing else.", 1, "I need a map.", 2) = 2) inv_add(inv, map, 1);
}
[opnpc1,sailor]
if (%trail_status >= 32 & inv_total(inv, watch) = 0) {
  %trail_status = 64;
  inv_add(inv, watch, 1);
}

[ai_opplayer2,sage]
if (%kept_off_blows = 1) {
  ~npc_cast_spell(^bolt, 4);
  return;
}
if (%kept_off_spells = 1 | random(3) > 0) {
  if (random(20) ! 0) queue(poison_player, 0, 30);
  ~npc_default_attack;
} else {
  ~npc_cast_spell(^bolt, 4);
}

[ai_queue3,rat]
if (inv_total(inv, trail_clue_medium_2) > 0) obj_add(npc_coord, box_key, 1, 200);
[oploc1,safe]
if (inv_total(inv, trail_clue_medium_2) > 0 & inv_total(inv, box_key) > 0) {
  ~progress_clue_medium(trail_clue_medium_2, "Well.");
}

[opnpc1,riddler]
if (inv_total(inv, trail_clue_hard_2) = 0) return;
if (inv_total(inv, pieces) = 0) {
  inv_add(inv, pieces, 1);
  return;
}
if (~trail_puzzle_complete = true) ~progress_clue_hard(trail_clue_hard_2, "Well.");
[proc,trail_puzzle_complete]()(boolean) return (false);
`,
      }),
    ),
  ),
);

const scripts = new Scripts(content);
const npcs = creatures(content, scripts);
const byId = sceneryTypes(content);
const types = new Map([...byId.values()].map((t) => [t.key, t]));
const spot = (x: number, z: number): Spot => ({ x: 3200 + x, z: 3200 + z, level: 0 });
const lives = (id: number, x: number, z: number) => ({ creature: npcs.get(id)!, ...spot(x, z) });
const stands = (id: number, x: number, z: number) => ({
  ...{ type: byId.get(id)!, shape: 10, angle: 0 },
  ...spot(x, z),
});
const world = {
  ...{ npcs, types },
  scenery: [stands(1, 9, 9), stands(1, 20, 9), stands(3, 30, 30)],
  spawns: [
    ...[lives(1, 40, 40), lives(2, 5, 40), lives(3, 50, 5), lives(6, 55, 55)],
    ...[lives(4, 28, 30), lives(4, 60, 60), lives(7, 10, 55), lives(8, 60, 10)],
  ],
};
const clues = new Map(readClues(content, new Library(content), world).map((c) => [c.key, c]));
const of = (key: string) => clues.get(`trail_clue_${key}`);

describe('clues', () => {
  it('are all known, by a name with the number of the scroll', () => {
    expect([...clues.keys()]).toEqual(cluesInPlay(content).map((c) => c.key));
    expect(of('medium_1')).toMatchObject({ item: 'Clue scroll (4)', tier: 'medium' });
  });

  it('say what the scroll says, without marks for colours and lines', () => {
    expect(of('easy_1')!.text).toBe('Dig by the old well.');
  });

  it('are dug up with a spade, and with instruments and after a fight if the script says so', () => {
    const dig = { interact: 'Spade', option: 'Dig' };
    expect(of('easy_1')).toMatchObject({
      ...{ kind: 'dig', at: spot(5, 5), isWild: false, guardian: null },
      steps: [{ needs: { Spade: 1 }, do: [{ go: true, at: spot(5, 5), within: 1 }, dig] }],
    });
    expect(of('hard_1')).toMatchObject({
      ...{ kind: 'coordinates', isWild: true, guardian: { name: 'Angry sage', level: 70 } },
      steps: [
        { id: 'guardian', do: [{ kill: 'Angry sage', level: 70, pray: ['Protect from Magic'] }] },
        ...[{ id: 'round_1' }, { id: 'round_2' }, { id: 'round_3' }],
        {
          ...{ id: 'dig', needs: { Spade: 1, Watch: 1, Map: 1 }, danger: true },
          wants: { 'Antipoison(3)': 1 },
        },
      ],
    });
  });

  it('say how a guardian strikes, and are prayed against what hits the hardest', () => {
    // Whoever keeps off his blows only gets more of the spells, which hit harder.
    expect(of('hard_1')!.guardian).toEqual({
      ...{ name: 'Angry sage', level: 70, strikes: ['magic', 'melee'], poisons: true },
    });
  });

  it('have those before the digging who hand out the instruments, each once it is their turn', () => {
    const choose = ['Tell me of trails.', 'I need a map.'];
    const scholar = { talk: 'Scholar', at: spot(10, 55), choose };
    expect(of('medium_3')).toMatchObject({
      kind: 'coordinates',
      steps: [
        // Nothing is given at first, so only whoever has none of it goes there.
        { do: [scholar], when: { lacks: ['Watch', 'Map'], before: ['round_1'] } },
        {
          ...{ do: [{ talk: 'Sailor', at: spot(60, 10) }], when: { lacks: ['Watch'] } },
          done: { has: { Watch: 1 } },
        },
        { do: [scholar], when: { lacks: ['Map'] }, done: { has: { Map: 1 } } },
        { id: 'dig', needs: { Spade: 1, Watch: 1, Map: 1 } },
      ],
    });
  });

  it('know the quest during which somebody says nothing of trails', () => {
    expect(of('medium_3')!.silent).toEqual({ Scholar: 'Lost Stars' });
    expect(of('easy_3')!.silent).toEqual({});
  });

  it('are found in what stands at one place, which is opened first', () => {
    const there = { at: spot(9, 9), exact: true };
    expect(of('easy_2')).toMatchObject({
      kind: 'search',
      steps: [
        {
          do: [
            { interact: 'Closed box', option: 'Open', maybe: true, ...there },
            { interact: 'Open box', option: 'Search', ...there },
          ],
        },
      ],
    });
  });

  it('are solved by one of those with the same name, and so it is said where they live', () => {
    expect(of('easy_3')).toMatchObject({
      ...{ kind: 'talk', at: spot(40, 40) },
      steps: [{ do: [{ talk: 'Baker', at: spot(40, 40) }] }],
    });
  });

  it('take an answer, or a puzzle that is solved', () => {
    const teacher = { talk: 'Teacher', at: spot(50, 5) };
    const had = { 'Challenge scroll': 1 };
    expect(of('medium_1')).toMatchObject({
      kind: 'challenge',
      steps: [
        { do: [teacher], when: { lacks: ['Challenge scroll'] }, done: { has: had } },
        { do: [teacher, { enter: 42 }], needs: had },
      ],
    });
    expect(of('hard_2')).toMatchObject({
      kind: 'puzzle',
      steps: [
        { done: { has: { 'Puzzle box': 1 } } },
        {
          do: [
            { interact: 'Puzzle box', option: 'Open' },
            { slide: 'Sliding piece' },
            { talk: 'Riddler' },
          ],
        },
      ],
    });
  });

  it('are behind a lock, with the key from whoever lives nearest', () => {
    expect(of('medium_2')).toMatchObject({
      ...{ kind: 'locked', at: spot(30, 30) },
      steps: [
        { do: [{ kill: 'Rat', loot: ['Box key'], at: spot(28, 30) }], danger: true },
        { do: [{ interact: 'Safe', option: 'Open' }], needs: { 'Box key': 1 } },
      ],
    });
  });

  it('are left out if nothing solves them, which the check then says', () => {
    const none = readClues(content, new Library(content), { ...world, spawns: [], scenery: [] });
    // Nobody hands out the instruments either, but somebody may have them.
    expect(none.map((c) => [c.kind, c.steps.length])).toEqual([
      ...[
        ['dig', 1],
        ['coordinates', 1],
        ['coordinates', 2],
      ],
    ]);
  });
});
