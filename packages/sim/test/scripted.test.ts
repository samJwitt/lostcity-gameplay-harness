import { Library } from '@harness/knowledge';
import { describe, expect, it } from 'vitest';
import type { Land } from '../src/land.ts';
import { Scripted, type Actor, type World } from '../src/scripted.ts';

/** Only what these scripts ask for. */
function scripted(text: string, more: object = {}, facts: object = {}) {
  const file = { file: 'x.rs2', text: text.replace(/^ +/gm, '') };
  const library = new Library({ files: (kind: string) => (kind === 'rs2' ? [file] : []) } as never);
  const land = {
    ...{ library, windows: new Map(), vacant: new Set(), usual: () => '4' },
    isYesOrNo: () => false,
    creatures: new Map([['ogre', { config: { lines: [['strength', '40']] } }]]),
    quests: [{ variable: 'cake' }],
    types: new Map([['opendoor', { key: 'opendoor' }]]),
    nameOf: (item: string) => item,
    item: (name: string) => ({ stacks: name === 'coins' }),
    itemParam: (item: string) => (item === 'sword' ? 'weapon' : null),
    ...facts,
  } as unknown as Land;
  const world = {
    tick: () => now,
    isBetween: () => false,
    animate: () => {},
    build: () => {},
    slot: () => null,
    worn: (place: number) => (place === 3 ? 'sword' : null),
    ...more,
  } as unknown as World;
  return new Scripted(land, world, []);
}
let now = 1;

describe('a script of a character', () => {
  const text = `
    [ai_queue3,ogre]
    if (p_finduid(uid) = true) {
      ~chatnpc("Well done.");
      %cake = 2;
      return;
    }
    %missed = 1;
    [opnpc1,baker]
    ~chatnpc("Hello.");
    %cake = 1;`;

  it('takes hold of the player, who then has to read what it says', () => {
    const game = scripted(text);
    game.atOnce('ai_queue3,ogre', {});
    expect(game.wait).toMatchObject({ kind: 'page', text: 'Well done.' });
    expect(game.get('cake')).toBe(0);
    game.answer(1);
    expect([game.wait, game.get('cake')]).toEqual([null, 2]);
  });

  it('takes its time for what it does when it is hit, and may not mind at all', () => {
    const hit = `
      [ai_queue1,ogre] // do nothing
      [ai_queue2,ogre]
      %cake = last_int;
      npc_delay(1);
      %cake = 9;`;
    const game = scripted(hit);
    game.react('ai_queue2,ogre', { type: 'ogre' } as Actor, 4);
    expect(game.get('cake')).toBe(4);
    now += 2;
    game.live([]);
    now -= 2;
    expect(game.get('cake')).toBe(9);
    expect(game.isPatient('ogre')).toBe(true);
    expect(scripted('[ai_queue1,ogre] npc_say("Ouch");').isPatient('ogre')).toBe(false);
  });

  it('attacks in its own way, with fire as hard as its script says', () => {
    const taken: number[] = [];
    const hits: string[] = [];
    const more = {
      hurt: (n: number) => taken.push(n),
      hit: (_: unknown, how: string) => hits.push(how),
    };
    const game = scripted(
      `
      [ai_opplayer2,drake]
      if (%npc_action_delay > map_clock) return;
      %npc_action_delay = add(map_clock, 4);
      ~damage_self(7);
      ~npc_meleeattack;`,
      more,
    );
    const drake = { key: 1, type: 'drake' } as unknown as Actor;
    expect(game.fight(drake, 'ai_opplayer2,drake')).toBe(true);
    // It has to wait before the next one.
    expect(game.fight(drake, 'ai_opplayer2,drake')).toBe(false);
    expect([taken, hits]).toEqual([[7], ['blow']]);
  });

  it('waits between two spells, and hits as hard as the script says', () => {
    const hits: unknown[] = [];
    let tick = 1;
    const more = {
      tick: () => tick,
      hit: (_: unknown, how: string, most: number) => hits.push([tick, how, most]),
    };
    const game = scripted(
      `
      [ai_applayer2,mage]
      ~npc_cast_spell_with_forced_max_hit(fire_dart, 4, 8);`,
      more,
    );
    const mage = { key: 1, type: 'mage' } as unknown as Actor;
    for (; tick < 9; tick++) game.fight(mage, 'ai_applayer2,mage');
    expect(hits.length).toBeLessThan(4);
    expect(hits[0]).toEqual([1, 'magic', 8]);
  });

  it('does not end what he works on, though it ends a talk', () => {
    const game = scripted(`
      [ai_opplayer2,ogre]
      if_close;
      [oploc1,tree]
      p_oploc(2);
      [oploc2,tree]
      %cake = 1;
      [opnpc1,baker]
      ~chatnpc("Hello.");`);
    const about = { loc: { x: 1, z: 1, level: 0, type: { key: 'tree' } } } as never;
    game.start('oploc1,tree', about);
    game.atOnce('ai_opplayer2,ogre', {});
    expect(game.isGoingOn).toBe(true);
    game.start('opnpc1,baker', {});
    game.atOnce('ai_opplayer2,ogre', {});
    expect(game.wait).toBeNull();
  });

  it('does not take him out of a talk', () => {
    const game = scripted(text);
    game.start('opnpc1,baker', {});
    game.atOnce('ai_queue3,ogre', {});
    expect(game.wait).toMatchObject({ text: 'Hello.' });
    expect(game.get('missed')).toBe(1);
    game.answer(1);
    expect(game.get('cake')).toBe(1);
  });

  it('looks up places in lists as well', () => {
    const lookUp = (table: string, key: string) =>
      table === 'roots' ? { '0_50_50_1_2': '7' }[key] : '';
    const game = scripted(
      `
      [oploc1,root]
      %cake = enum(coord, int, roots, 0_50_50_1_2);`,
      { me: () => ({ x: 0, z: 0, level: 0 }) },
      { lookUp },
    );
    game.start('oploc1,root', {});
    expect(game.get('cake')).toBe(7);
  });
});

describe('a script about scenery', () => {
  it('shows that the character does something, which may be all that comes of it', () => {
    let shown = 0;
    const game = scripted(
      `
      [oploc1,lever]
      anim(null, 0);
      anim(human_leverdown, 0);`,
      { animate: () => shown++ },
    );
    game.start('oploc1,lever', {});
    expect(shown).toBe(1);
  });

  it('takes the yes of a setting that is either true or false for true', () => {
    const game = scripted(
      `
      [opnpc1,baker]
      if (oc_param(sword, is_sharp) = true) %cake = 1;
      if (oc_param(loaf, is_sharp) = true) %crumbs = 1;`,
      {},
      {
        isYesOrNo: (name: string) => name === 'is_sharp',
        itemParam: (item: string) => (item === 'sword' ? 'yes' : undefined),
        usual: () => 'null',
      },
    );
    game.start('opnpc1,baker', {});
    expect([game.get('cake'), game.get('crumbs')]).toEqual([1, 0]);
  });

  it('counts as the engine does', () => {
    const game = scripted(
      `
      [opnpc1,baker]
      %part = scale(2, 4, 10);
      %set = bitcount(13);
      %all = bitcount(-1);`,
    );
    game.start('opnpc1,baker', {});
    expect(['part', 'set', 'all'].map((name) => game.get(name))).toEqual([5, 3, 32]);
  });

  it('leaves for later what has to wait, and then does all of it', () => {
    let tick = 1;
    const text = `
      [opnpc1,baker]
      queue(bake, 0, 0);
      queue(eat, 0, 0);
      [queue,bake]
      %cake = 1;
      [queue,eat]
      %eaten = %cake;`;
    const game = scripted(text, { tick: () => tick });
    game.start('opnpc1,baker', {});
    expect(game.get('cake')).toBe(0);
    tick = 2;
    game.step();
    expect(game.get('eaten')).toBe(1);
  });

  it('goes on with what it has added', () => {
    const game = scripted(`
      [oplocu,door]
      loc_add(0_50_50_1_2, opendoor, 1, wall_straight, 5);
      if (loc_coord = 0_50_50_1_2) {
        %cake = 1;
      }`);
    game.start('oplocu,door', {});
    expect(game.get('cake')).toBe(1);
  });

  it('clicks on the same thing again a tick later, for as long as it takes', () => {
    let now = 1;
    const door = { type: { key: 'door', category: null } };
    const game = scripted(
      `
      [oploc1,door]
      if (map_clock < 4) {
        p_oploc(1);
        return;
      }
      %cake = 1;`,
      { tick: () => now },
    );
    game.start('oploc1,door', { loc: door } as never);
    const seen = [game.get('cake')];
    for (; now < 5; now++) game.step();
    expect([...seen, game.get('cake'), game.problems.size]).toEqual([0, 1, 0]);
  });

  it('hurts whoever falls', () => {
    const taken: number[] = [];
    const more = { hurt: (n: number) => taken.push(n) };
    scripted('[oploc1,log]\ndamage(uid, 1, 6);', more).start('oploc1,log', {});
    expect(taken).toEqual([6]);
  });

  it('asks for a number, and goes on with it', () => {
    const game = scripted(`
      [oplocu,table]
      p_countdialog;
      %cake = last_int;`);
    game.start('oplocu,table', {});
    expect(game.wait).toMatchObject({ kind: 'number' });
    game.answer(101);
    expect([game.wait, game.get('cake')]).toEqual([null, 101]);
  });

  it('works out shares, and how much does not fit into the bag', () => {
    const game = scripted(
      `
      [oplocu,crate]
      %cake = scale(200, 100, 7);
      %left = inv_itemspace2(inv, sword, 3, 28);
      %coins = inv_itemspace2(inv, coins, 100, 28);`,
      { free: () => 1, count: () => 0 },
    );
    game.start('oplocu,crate', {});
    expect(['cake', 'left', 'coins'].map((name) => game.get(name))).toEqual([14, 2, 0]);
  });

  it('puts on what is in a slot of the bag', () => {
    const worn: number[] = [];
    const more = { wear: (slot: number) => worn.push(slot) };
    scripted('[opheld2,toboggan]\n~equip(last_slot);', more).start('opheld2,toboggan', { last: 7 });
    expect(worn).toEqual([7]);
  });

  it('knows where somebody who goes rounds is heading for', () => {
    const game = scripted(
      `
      [ai_timer,guard]
      if (npc_destination = 0_50_50_1_2) {
        %cake = 1;
      }`,
      { headsFor: () => ({ x: 3201, z: 3202, level: 0 }) },
    );
    game.atOnce('ai_timer,guard', { npc: { key: 1, type: 'guard' } } as never);
    expect(game.get('cake')).toBe(1);
  });

  it('tells its script when it sees whom it is looking for', () => {
    const [bird, bait] = [
      { key: 1, type: 'bird', x: 3200, z: 3200, level: 0 },
      { key: 2, type: 'bait', x: 3203, z: 3200, level: 0 },
    ];
    const config = { lines: [['huntrange', '4']] };
    const game = scripted(
      `
      [ai_spawn,bird]
      npc_sethuntmode(for_bait);
      [ai_queue7,bird]
      %cake = add(%cake, 1);`,
      { actors: () => [bird, bait], isAngry: () => false, sees: () => bait.x < 3209 },
      {
        creatures: new Map([['bird', { key: 'bird', config }]]),
        hunts: new Map([
          [
            'for_bait',
            {
              lines: [
                ['type', 'npc'],
                ['check_npc', 'bait'],
                ['check_vis', 'lineofsight'],
                ['find_newmode', 'queue7'],
              ],
            },
          ],
        ]),
      },
    );
    const live = () => (game.live([bird] as never), game.get('cake'));
    bait.x = 3205;
    expect(live()).toBe(0);
    bait.x = 3203;
    expect(live()).toBe(1);
    bait.x = 3205;
    expect(live()).toBe(1);
  });

  it('finds a free tile that is neither too near nor too far, or none but its own', () => {
    let i = 0;
    let isBlocked = false;
    const game = scripted(
      `
      [oploc1,bush]
      %cake = distance(coord, map_findsquare(coord, 2, 3, ^map_findsquare_none));`,
      {
        me: () => ({ x: 3200, z: 3200, level: 0 }),
        random: () => (i = (i + 0.37) % 1),
        isBlocked: () => isBlocked,
      },
    );
    for (let n = 0; n < 9; n++) {
      game.start('oploc1,bush', {});
      expect([2, 3]).toContain(game.get('cake'));
    }
    isBlocked = true;
    game.start('oploc1,bush', {});
    expect(game.get('cake')).toBe(0);
  });

  it('finds a tile to walk to, or one in sight, as the script asks', () => {
    const asked: string[] = [];
    const no = (what: string) => () => (asked.push(what), false);
    const game = scripted(
      `
      [oploc1,bush]
      %cake = distance(coord, map_findsquare(coord, 1, 3, 0));
      [oploc2,bush]
      %cake = distance(coord, map_findsquare(coord, 1, 3, 1));`,
      {
        me: () => ({ x: 3200, z: 3200, level: 0 }),
        random: () => 0.9,
        isBlocked: () => false,
        leads: no('walk'),
        sees: no('sight'),
      },
    );
    game.start('oploc1,bush', {});
    expect([new Set(asked), game.get('cake')]).toEqual([new Set(['walk']), 0]);
    asked.length = 0;
    game.start('oploc2,bush', {});
    expect([new Set(asked), game.get('cake')]).toEqual([new Set(['sight']), 0]);
  });

  it('opens the bank from a chest that is one', () => {
    let opened = 0;
    const game = scripted('[oploc1,chest]\n@openbank;', { bank: () => void opened++ });
    game.start('oploc1,chest', {});
    expect(opened).toBe(1);
  });

  it('lets the player begin again from nearer', () => {
    const near: number[] = [];
    const game = scripted('[apnpc1,hermit]\np_aprange(4);\nreturn;', {
      goNearer: (within: number) => near.push(within),
    });
    game.start('apnpc1,hermit', {});
    expect([near, game.wait]).toEqual([[4], null]);
  });

  it('reckons a share as the game does, from the levels of the creature', () => {
    const game = scripted('[ai_queue3,ogre]\n%cake = scale(15, 100, npc_stat(strength));');
    game.atOnce('ai_queue3,ogre', { npc: { type: 'ogre' } as Actor });
    expect(game.get('cake')).toBe(6);
  });

  it.each([false, true])('talks to a man or to a woman (%s)', (isWoman) => {
    const said: string[] = [];
    const more = { isWoman, say: (text: string) => said.push(text) };
    const text = '[oploc1,bed]\nif (gender = 1) mes("Hello."); mes(text_gender("Sir", "Madam"));';
    scripted(text, more).start('oploc1,bed', {});
    expect(said).toEqual(isWoman ? ['Hello.', 'Madam'] : ['Sir']);
  });

  it('heals by a share of the whole', () => {
    const healed: number[] = [];
    const more = { heal: (n: number) => healed.push(n), level: () => 40 };
    scripted('[oploc1,bed]\nstat_heal(hitpoints, 2, 50);', more).start('oploc1,bed', {});
    expect(healed).toEqual([22]);
  });

  it('sees to the end of a creature that it has told to die', () => {
    const start = now;
    const buried: string[] = [];
    const ogre = () => ({ type: 'ogre', hp: 5 }) as Actor;
    const tell = (text: string, npc: Actor) => {
      const game = scripted(text, { remove: (b: Actor) => buried.push(b.type), actors: () => [] });
      game.start('opnpc1,ogre', { npc });
      now += 1;
      game.live([]);
      return npc.hp;
    };
    const order = '[opnpc1,ogre]\nnpc_queue(4, 0, 0);';
    // Without a script of its own, it is only dead.
    expect([tell(order, ogre()), buried]).toEqual([0, []]);
    expect([tell(`${order}\n[ai_queue4,ogre]\nnpc_del;`, ogre()), buried]).toEqual([5, ['ogre']]);
    now = start;
  });

  it('tells whoever has attacked a creature from whom it goes after', () => {
    const text = `
      [ai_opplayer2,ogre]
      %foe = %npc_aggressive_player;
      %prey = %npc_attacking_uid;
      %home = %npc_start_coord;`;
    const game = scripted(text, { isAngry: () => true });
    const home = { x: 1, z: 2, level: 0 };
    const npc = { type: 'ogre', hp: 5, most: 5, home, x: 3, z: 2, level: 0 } as Actor;
    game.atOnce('ai_opplayer2,ogre', { npc });
    expect(['foe', 'prey', 'home'].map((v) => game.get(v))).toEqual([0, 'player', home]);
    npc.own = new Map([['npc_aggressive_player', 'player']]);
    game.atOnce('ai_opplayer2,ogre', { npc });
    expect(game.get('foe')).toBe('player');
  });

  it('puts somebody only where one could walk straight to', () => {
    const me = { x: 10, z: 10, level: 0 };
    const more = {
      random: Math.random,
      me: () => me,
      isBlocked: () => false,
      sees: () => true,
      leads: (_: object, to: { x: number }) => to.x > 10,
    };
    const game = scripted(
      '[oploc1,bed]\n%cake = coordx(map_findsquare(coord, 1, 2, 0));\n%egg = coordx(map_findsquare(coord, 1, 2, 2));',
      more,
    );
    for (let i = 0; i < 20; i++) {
      game.start('oploc1,bed', {});
      expect(Number(game.get('cake'))).toBeGreaterThan(10);
    }
  });

  it('keeps a reward in a store of its own, and moves it from there into the bag', () => {
    const bag: string[] = [];
    const more = { give: (item: string, n: number) => bag.push(`${n} ${item}`) };
    const facts = { slotsOf: () => 3, stacksAll: (store: string) => store === 'prize' };
    const game = scripted(
      `
      [opheld1,box]
      inv_add(prize, sword, 1);
      inv_add(prize, sword, 1);
      inv_add(prize, coins, 50);
      inv_add(shelf, sword, 2);
      %size = inv_size(prize);
      %swords = inv_total(prize, sword);
      %arms = inv_totalcat(shelf, weapon);
      %pile = inv_getnum(prize, 0);
      def_int $slot = 0;
      while ($slot < inv_size(prize)) {
        if (inv_getobj(prize, $slot) ! null) {
          inv_movefromslot(prize, inv, $slot);
        }
        $slot = add($slot, 1);
      }
      %left = inv_freespace(prize);`,
      more,
      facts,
    );
    game.start('opheld1,box', {});
    expect(['size', 'swords', 'arms', 'pile', 'left'].map((v) => game.get(v))).toEqual([
      ...[3, 2, 2, 2, 3],
    ]);
    expect(bag).toEqual(['2 sword', '50 coins']);
  });

  it('counts what lies in the bank, by kind', () => {
    const banked = () => [
      { key: 'sword', count: 2 },
      { key: 'coins', count: 90 },
    ];
    const game = scripted('[oplocu,tomb]\n%cake = inv_totalcat(bank, weapon);', { banked });
    game.start('oplocu,tomb', {});
    expect(game.get('cake')).toBe(2);
  });

  it('counts what is worn, by kind', () => {
    const game = scripted(`
      [oplocu,tomb]
      %cake = inv_totalcat(worn, weapon);`);
    game.start('oplocu,tomb', {});
    expect(game.get('cake')).toBe(1);
  });
});

describe('a script that clicks on the same again', () => {
  it('is run once more in the next tick, unless the player turns to something else', () => {
    const text = `
      [opnpc1,spot]
      %cake = calc(%cake + 1);
      p_opnpc(1);`;
    const game = scripted(text);
    const npc = { type: 'spot' } as never;
    game.start('opnpc1,spot', { npc });
    expect(game.get('cake')).toBe(1);
    for (now = 2; now < 5; now++) game.step();
    expect(game.get('cake')).toBe(4);
    game.stop();
    game.step();
    expect(game.get('cake')).toBe(4);
  });
});
