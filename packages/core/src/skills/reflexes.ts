import type { NpcSeen, Snapshot, Tile } from '@harness/protocol';
import { guardOf, WEAPON } from '../arms.ts';
import { distance, named } from '../facts.ts';
import { describeFood } from '../food.ts';
import {
  describeFoe,
  health,
  isPassable,
  isPest,
  isStrong,
  nearlyDead,
  nextBlows,
} from '../threats.ts';
import { retreat } from './fight.ts';
import { flee } from './flee.ts';
import { describePlace } from './gear.ts';
import { treatPoison } from './poison.ts';
import { findLamp, visitors } from '../random-events.ts';
import { randomEvents } from './random-events.ts';
import type { Guard } from '../player.ts';
import { stand } from './stand.ts';
import { rubLamp } from './use-lamp.ts';
import { closeWindow, couldRun, Interrupted, Stuck, turnRunOn, words, type Ctx } from './skill.ts';

const EAT_BELOW = 0.5;
/** Poison goes on hurting when there is nothing against it. */
const EAT_BELOW_POISONED = 0.7;
const FLEE_BELOW = 0.4;
/** Against those who hit hard, there has to be enough left for this many of their blows. */
const BLOWS = 2;
/** But nobody eats or runs with more than this left. */
const AT_MOST = 0.8;
/** After running away this often, the skill is not worth it. */
const MOST_FLIGHTS = 4;
/** 20 seconds. */
const STUCK_TICKS = 33;
const EAT_EVERY_TICKS = 3;
const CLOSE_EVERY_TICKS = 10;
const RUN_EVERY_TICKS = 20;
/** If a lamp could not be used, such as in a fight, that is tried again after so long. */
const LAMP_EVERY_TICKS = 100;
/** An attacker that this many tries have not hurt is left alone. */
const FIGHT_BACK_TRIES = 3;
/** Whoever has got this far from where there was no way out may try to run again. */
const CORNER = 8;
/** What the character was at may lead out, such as a key for the door, and has this long for it. */
const ONWARD_TICKS = 15;
/** Whoever has not been hurt for so long can be left alone. */
const LEFT_ALONE_TICKS = 8;
/** A visitor that has just come does not listen yet, so it is asked again after so long. */
const ASK_EVERY_TICKS = 5;
/** Whoever does not answer after so many tries never will. */
const MOST_ASKED = 8;
/** A visitor calls every ten ticks, and waits this long for the end of a talk or of other work. */
const VISITOR_WAITS = 10;
/** After so many talks that ended next to an attacker, that one has to go first. */
const MOST_BROKEN = 2;

/** Whether there are too few hitpoints left, by the share of them or by who attacks. */
function isLow(s: Snapshot, share: number): boolean {
  const now = s.stats['hitpoints']?.now ?? 0;
  return health(s) < share || (now <= BLOWS * nextBlows(s) && health(s) < AT_MOST);
}

const NO_ANSWER = 'It does not answer.';

/** The page has gone. The character may be busy with a long job, so do not wait for that. */
const turned = (before: Snapshot) => (now: Snapshot) =>
  JSON.stringify(now.dialogue) === JSON.stringify(before.dialogue) ? null : 'Closed.';

/**
 * What the character does by itself during any skill: eat, get away, close boxes and answer
 * friendly visitors, and deal with the other random events.
 */
export function reflexes(ctx: Ctx): Guard {
  const { player } = ctx;
  let ateAt = -Infinity;
  let closedAt = -Infinity;
  let ranAt = -Infinity;
  let hurtAt = -Infinity;
  let rubbedAt = -Infinity;
  const vainly = new Map<string, number>();
  /** Talks that ended with an attacker beside, since the last fight. A blow breaks them off. */
  let broken = 0;
  let wasTalking = false;
  let flights = 0;
  /** Those who go after the character, but do not get at it, such as from a ledge. */
  const harmless = new Set<string>();
  let same = 0;
  let before = '';
  /** Visitors: since when they are there, and when and how often they were spoken to. */
  const visits = new Map<string, { since: number; at: number; asked: number }>();
  // A question that was open already is known. To walk off or do something else leaves it.
  let known = player.now?.dialogue ? JSON.stringify(player.now.dialogue) : null;
  const event = randomEvents(ctx);

  return async (s, news) => {
    ctx.heard = [...ctx.heard, ...words(news)].slice(-12);

    if (await event(s, news)) {
      player.disturbed = true;
      return;
    }

    if (known !== null && JSON.stringify(s.dialogue) !== known) known = null;
    if (!ctx.ownDialogue && s.dialogue) {
      if (s.dialogue.canContinue) await player.do({ do: 'continue' }, turned(s));
      else if (s.dialogue.choices.length > 0 && known === null) {
        throw new Interrupted('The game asks a question. Answer it with choose.');
      }
    }

    if (!ctx.windows && s.window && s.tick - closedAt >= CLOSE_EVERY_TICKS) {
      closedAt = s.tick;
      await closeWindow(player);
    }

    if (await treatPoison(player, s, news)) {
      player.disturbed = true;
      return;
    }

    const food = ctx.loses ? undefined : s.inventory.find(player.isMeal);
    // On the way somewhere it is left behind anyway.
    const pest = s.npcs.find((n) => isPest(n) && !(ctx.prey && named(ctx.prey)(n)));
    if (pest && !(ctx.hurry && s.me.moving)) {
      await flee(player, ctx.goal);
      if (
        player.now!.npcs.some((n) => n.id === pest.id && isPest(n)) &&
        ++flights >= MOST_FLIGHTS
      ) {
        throw new Interrupted(`Could not get away from ${pest.name}.`);
      }
      player.disturbed = true;
      return;
    }
    if (news.some((e) => e.type === 'hp' && e.to < e.from)) {
      harmless.clear();
      hurtAt = s.tick;
    }
    const enemy = s.npcs
      .filter((n) => !harmless.has(n.id))
      .filter((n) => n.target === 'me' && n.level > 0 && distance(n, s.me) <= 10)
      .sort((a, b) => b.level - a.level)[0];
    if (enemy && news.some((e) => e.type === 'hp' && e.to < e.from)) {
      const { name, level, x, z } = enemy;
      ctx.met.set(name, { name, level, x, z, hits: (ctx.met.get(name)?.hits ?? 0) + 1 });
    }
    if (ctx.cornered && (!enemy || distance(ctx.cornered, s.me) > CORNER)) ctx.cornered = null;
    // A fight knows best how to go on with whom it was sent to fight.
    const isPrey = !!enemy && ctx.fighting && !!ctx.prey && named(ctx.prey)(enemy);
    if (enemy && ctx.cornered && !isPrey) {
      const isGoingOn = s.tick - ctx.cornered.since < ONWARD_TICKS;
      if (!isGoingOn && s.tick - hurtAt < LEFT_ALONE_TICKS) {
        tellNoWay(enemy, ctx.cornered);
        if (!(await stand(player))) {
          const { name, level } = enemy;
          throw new Interrupted(`${name}, level ${level}, attacks and cannot be hurt from here.`);
        }
        ctx.cornered.since = player.now!.tick;
        player.disturbed = true;
        return;
      }
    }
    // Between two blows it is safe, however few hitpoints are left.
    const isKeptOff = isPrey && ctx.flinches && s.tick - hurtAt >= LEFT_ALONE_TICKS;
    if (
      enemy &&
      !isKeptOff &&
      !ctx.loses &&
      !ctx.cornered &&
      mustFlee(s, enemy, food !== undefined)
    ) {
      const { name, level, x, z } = enemy;
      ctx.fled.set(name, { name, level, x, z, hits: (ctx.fled.get(name)?.hits ?? 0) + 1 });
      if (!(await flee(player, ctx.goal))) {
        const { me } = player.now!;
        ctx.cornered = { x: me.x, z: me.z, since: player.now!.tick };
        if (isPrey) tellNoWay(enemy, me);
        player.disturbed = true;
        return;
      }
      const hp = player.now!.stats['hitpoints']?.now ?? 0;
      // Whoever is right behind the character has only missed.
      const isAfar = player.now!.npcs.some(
        (n) => n.id === enemy.id && n.target === 'me' && distance(n, player.now!.me) > 2,
      );
      const isHarmless = isAfar && hp >= (s.stats['hitpoints']?.now ?? 0);
      if (isHarmless) harmless.add(enemy.id);
      const left = `with ${player.now!.stats['hitpoints']?.now} hitpoints left`;
      const from = `${enemy.name}, level ${enemy.level}`;
      if (ctx.fighting && !ctx.comesBack) {
        const food = player.world && describeFood(player.world, player.now!, player.bank);
        // All that there is to know for doing better next time.
        const guard = guardOf(player.world, name, level);
        const arms = guard && describePlace(player.world!, s, player.bank, WEAPON, { guard });
        const why = `${describeFoe(player.world, s, enemy)}${arms ? ` Better ${arms}.` : ''}${couldFlinch(enemy)}${food ? ` ${food}.` : ''}`;
        throw new Interrupted(`Ran away from ${from}, ${left}.${why}`);
      }
      if (!isHarmless && ++flights >= MOST_FLIGHTS) {
        throw new Interrupted(`Had to run away ${flights} times, last from ${from}, ${left}.`);
      }
      // Safe again, so the skill goes on.
      player.disturbed = true;
      return;
    }

    const eatBelow = player.poisoned === null ? EAT_BELOW : EAT_BELOW_POISONED;
    const isHungry = isLow(s, eatBelow) && s.tick - ateAt >= EAT_EVERY_TICKS && !s.window;
    if (ctx.refuge && isHungry) {
      await retreat(ctx, ctx.refuge);
      player.disturbed = true;
      return;
    }
    if (food && isHungry) {
      ateAt = s.tick;
      await player.send({ do: 'interact', target: food.id, option: 'Eat' });
      // A meal breaks off what was clicked, and next to an enemy nobody can wait for it.
      if (ctx.hurry && enemy) player.disturbed = true;
    }

    // On the move it is better to go on. Standing still, it would only go on biting.
    const [biter] = s.npcs
      .filter((n) => n.target === 'me' && n.level > 0 && n.health !== 0 && !isStrong(s, n))
      .filter((n) => n.steps !== null && n.options.includes('Attack'))
      .filter((n) => (vainly.get(n.id) ?? 0) < FIGHT_BACK_TRIES)
      .sort((a, b) => a.steps! - b.steps!);
    if (biter && biter.steps! <= 1 && wasTalking && !s.dialogue) broken++;
    wasTalking = s.dialogue !== null;
    const isBroken = broken >= MOST_BROKEN && !s.window;
    // A talk or a deed is over before a fight would be.
    const isPassed = biter && ctx.hurry && !isBroken && (ctx.ownDialogue || isPassable(s, biter));
    if (
      biter &&
      !isPassed &&
      !ctx.fighting &&
      (!ctx.windows || isBroken) &&
      !s.me.moving &&
      !s.dialogue
    ) {
      broken = 0;
      await fightBack(biter.id);
      player.disturbed = true;
    }

    if (s.me.moving && couldRun(s) && s.tick - ranAt >= RUN_EVERY_TICKS) {
      ranAt = s.tick;
      await turnRunOn(player);
      // The game forgets where the character was going when the button is pressed.
      player.disturbed = true;
    }

    const visitor = s.npcs.find(
      (n) =>
        visitors.has(n.name) &&
        n.target === 'me' &&
        n.options.includes('Talk-to') &&
        (visits.get(n.id)?.asked ?? 0) < MOST_ASKED,
    );
    if (visitor && isTimeFor(visitor, s, enemy !== undefined)) {
      const visit = visits.get(visitor.id)!;
      visit.at = s.tick;
      visit.asked++;
      // A click that the game has dropped changes nothing, and the job goes on meanwhile.
      const outcome = await player.do(
        { do: 'interact', target: visitor.id, option: 'Talk-to' },
        ({ tick, me, dialogue }) =>
          !dialogue && !me.moving && tick >= s.tick + ASK_EVERY_TICKS ? NO_ANSWER : null,
      );
      if (outcome.reason !== NO_ANSWER && player.now!.dialogue) visit.asked = MOST_ASKED;
      for (let i = 0; i < 10 && player.now!.dialogue; i++) {
        const { canContinue } = player.now!.dialogue;
        await player.do(
          canContinue ? { do: 'continue' } : { do: 'choose', option: 1 },
          turned(player.now!),
        );
      }
      player.disturbed = true;
    }

    // No bank takes it, and a long job would carry it about for hours.
    const isFree = !enemy && !visitor && !ctx.ownDialogue && !s.window && !s.dialogue;
    if (player.lampFor && isFree && findLamp(s) && s.tick - rubbedAt >= LAMP_EVERY_TICKS) {
      rubbedAt = s.tick;
      await rubLamp(ctx, player.lampFor);
      if (player.now!.window) await closeWindow(player);
      player.disturbed = true;
    }

    const now = JSON.stringify([
      s.me.x,
      s.me.z,
      s.me.animating,
      Object.values(s.stats).map((stat) => stat.xp),
      s.inventory,
      s.dialogue,
      s.window?.text,
      s.window?.items,
      s.tab,
    ]);
    same = now === before && !ctx.patient && !s.me.animating ? same + 1 : 0;
    before = now;
    if (same >= STUCK_TICKS) {
      same = 0;
      throw new Stuck('Nothing has changed for 20 seconds.');
    }
  };

  /**
   * Whether to answer a visitor now. Whoever is ignored does harm, even in the middle of a fight or
   * of work at a furnace. It gives what it has at the first word, so a blow may end the talk.
   */
  function isTimeFor({ id }: NpcSeen, s: Snapshot, isFought: boolean): boolean {
    const visit = visits.get(id) ?? { since: s.tick, at: -Infinity, asked: 0 };
    visits.set(id, visit);
    if (s.tick - visit.at < ASK_EVERY_TICKS || s.dialogue || s.window || s.asksAmount) return false;
    if (ctx.ownDialogue && s.tick - visit.since < VISITOR_WAITS) return false;
    return !isFought || !isLow(s, EAT_BELOW);
  }

  /** Whether whoever was too strong could be kept off, which the model may not think of. */
  function couldFlinch({ name, x, z, size }: NpcSeen): string {
    const { level } = player.now!.me;
    if (ctx.flinches || !player.world?.snags({ x, z, level, size }).length) return '';
    return ` There is a place for flinching near it: if it only hits side by side, and no other attacks too, fight with flinch true can beat ${name} there without food, for few or no hits, but takes three to five times as long.`;
  }

  function tellNoWay({ name, level }: NpcSeen, { x, z }: Tile): void {
    ctx.trapped.add(
      `THERE WAS NO WAY OUT from ${name}, level ${level}, at ${x},${z}: every way was shut or led back to there.`,
    );
  }

  /** Returns when it is over, or when there is a need to eat or run first. */
  async function fightBack(id: string): Promise<void> {
    const xp = () => Object.values(player.now!.stats).reduce((n, stat) => n + stat.xp, 0);
    const before = xp();
    await player.do({ do: 'interact', target: id, option: 'Attack' }, (now) => {
      const it = now.npcs.find((n) => n.id === id);
      if (!it || it.health === 0) return 'It is dead.';
      if (isLow(now, EAT_BELOW) && (nearlyDead(now) || now.inventory.some(player.isMeal)))
        return 'Hurt.';
      return now.npcs.some((n) => n.target === 'me' && isStrong(now, n)) ? 'Someone came.' : null;
    });
    if (xp() === before) vainly.set(id, (vainly.get(id) ?? 0) + 1);
  }

  function mustFlee(s: Snapshot, enemy: NpcSeen, food: boolean): boolean {
    if (ctx.steadfast) return false;
    if (ctx.hurry && !ctx.fighting && isPassable(s, enemy)) return false;
    // Whoever is behind bars, and has not hurt it from there, does no harm.
    const isShutIn = enemy.steps === null && !ctx.met.has(enemy.name);
    const strong = isStrong(s, enemy) && !isShutIn;
    // On the way somewhere, running on is as good as running away.
    if (strong && !ctx.fighting && !(ctx.hurry && health(s) >= EAT_BELOW)) return true;
    return isLow(s, FLEE_BELOW) && !food && (strong || ctx.fighting || nearlyDead(s));
  }
}
