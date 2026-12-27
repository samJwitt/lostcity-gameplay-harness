import { spotKey, type GameEvent, type NpcSeen, type Snapshot, type Spot } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { isAttacker } from '../threats.ts';
import { recover } from './fight.ts';
import { blocked, strikeBack, type Ctx, type SkillEnd } from './skill.ts';

/**
 * Flinching. Whoever is struck needs half the time of a blow before it strikes back, and by then
 * the character is out of its reach again. It must not be able to follow: it never leaves its tile,
 * or it is stuck behind something. If it is left alone for a while, the same works again.
 */

/** From one blow of the slowest weapon to the next, less the tick that it takes to get there. */
const WEAPON_TICKS = 6;
/**
 * Whoever is still after the character only falls for it again once its own blow is so long
 * overdue. This is enough for all who strike at least every 7 ticks.
 */
const CALM_TICKS = 12;
/** The same for whoever may have struck since, on its way to where it got stuck. */
const AFTER_CONTACT_TICKS = 16;
/** A blow that takes so much longer than the way there is none. */
const BLOW_TICKS = 6;
/** Whoever hurts the character in so many of the last rounds is not kept off by this place. */
const MOST_HURT = 3;
const ROUNDS = 10;
/** Most blows miss whoever is far stronger. */
const MOST_VAIN = 60;
/** Rounds in which there was no blow at all. */
const MOST_IDLE = 4;
const MOST_WALKS = 4;

interface Flinching {
  /** Where to stand between the blows for a creature that is where this one is, the best first. */
  posts: (foe: NpcSeen) => Spot[];
  /** Something ends the fight, or something else has to be done first. */
  isOver: (s: Snapshot) => boolean;
  /** How it stands, for the owner. */
  tell: (foe: NpcSeen) => void;
}

const total = ({ stats }: Snapshot) => Object.values(stats).reduce((n, { xp }) => n + xp, 0);
const isAt = ({ me }: Snapshot, at: Spot) => me.level === at.level && distance(me, at) === 0;

/** Whether a creature is next to the character, not slantwise. */
function isBeside({ me }: Snapshot, { x, z, size = 1 }: NpcSeen): boolean {
  const [dx, dz] = [Math.max(x - me.x, me.x - x - size + 1, 0), Math.max(z - me.z, me.z - z - size + 1, 0)]; // prettier-ignore
  return dx + dz === 1;
}

async function goTo(player: Player, at: Spot): Promise<boolean> {
  for (let i = 0; i < MOST_WALKS && !isAt(player.now!, at); i++) {
    await player.do({ do: 'walk', x: at.x, z: at.z }, (s) => (isAt(s, at) ? 'There.' : null));
  }
  return isAt(player.now!, at);
}

/**
 * Fight somebody so until they are dead or gone. Returns what stands in the way of it, or else
 * null, and what was seen happen in the last round.
 */
export async function flinch(
  ctx: Ctx,
  prey: NpcSeen,
  { posts, isOver, tell }: Flinching,
): Promise<{ failed: SkillEnd | null; events: GameEvent[] }> {
  const { player } = ctx;
  const { id, name } = prey;
  const seen = (s: Snapshot) => s.npcs.find((n) => n.id === id && n.health !== 0);
  let events: GameEvent[] = [];
  const end = (why?: string) => ({ failed: why === undefined ? null : blocked(why), events });
  /** Places that did not keep it off. */
  const bad = new Set<string>();
  const choose = (foe: NpcSeen) => posts(foe).filter((p) => !bad.has(spotKey(p)));
  const none = `${name} hits the character in spite of flinching: nothing here holds it off, or it does not only fight side by side.`;
  let struckAt = -Infinity;
  /** When it may have struck last. */
  let contactAt = -Infinity;
  /** Where it was then, or has stood since. */
  let stood = '';
  let vain = 0;
  let idle = 0;
  /** For each of the last rounds, whether it hurt. */
  let hurt: boolean[] = [];
  const hits = () => ctx.met.get(name)?.hits ?? 0;
  let hitsBefore = hits();
  // To strike back would lead the character out again.
  await strikeBack(player, false);
  let [post] = choose(seen(player.now!) ?? prey);
  while (post) {
    if (!(await goTo(player, post))) {
      if (!seen(player.now!) || isOver(player.now!)) return end();
      bad.add(spotKey(post));
      [post] = choose(seen(player.now!)!);
      continue;
    }
    await recover(player);
    let isDue = false;
    while (!isDue) {
      const s = player.now!;
      const foe = seen(s);
      if (!foe || isOver(s)) return end();
      const isAfter = foe.target === 'me';
      // Whoever comes after the character is the one to hold off.
      if (!isAfter && s.npcs.some((n) => n.target === 'me' && n.name === name)) return end();
      tell(foe);
      const where = `${foe.x},${foe.z}`;
      if (where !== stood || hits() > hitsBefore) contactAt = s.tick;
      if (hits() > hitsBefore) {
        hurt[hurt.length - 1] = true;
        const all = s.npcs.filter(isAttacker).length;
        if (all > 1) {
          return end(`${all} attack at once here, and flinching holds off only one of them.`);
        }
      }
      hitsBefore = hits();
      const isStill = where === stood;
      stood = where;
      if (isAfter && isStill && isBeside(s, foe) && (foe.steps ?? Infinity) <= 1) break;
      isDue = isAfter
        ? s.tick - struckAt >= CALM_TICKS && s.tick - contactAt >= AFTER_CONTACT_TICKS
        : s.tick - struckAt >= WEAPON_TICKS;
      if (isDue) break;
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
    }
    if (!isDue || hurt.filter(Boolean).length >= MOST_HURT) {
      bad.add(spotKey(post));
      hurt = [];
      [post] = choose(seen(player.now!)!);
      continue;
    }

    const s = player.now!;
    const foe = seen(s)!;
    const learned = total(s);
    const latest = s.tick + (foe.steps ?? distance(foe, s.me)) + BLOW_TICKS;
    let isStruck = false;
    // To click away what the game says of a new level takes time, which there is only after it.
    const { ownDialogue } = ctx;
    ctx.ownDialogue = true;
    ({ events } = await player.do({ do: 'interact', target: id, option: 'Attack' }, (now) => {
      const it = seen(now);
      if (!it) return 'It is dead.';
      isStruck =
        total(now) > learned || it.health !== foe.health || (now.me.animating && isBeside(now, it));
      if (isStruck) return 'Struck.';
      return now.tick >= latest ? 'There was no blow.' : null;
    }));
    const now = player.now!;
    const struck = seen(now);
    if (!struck) {
      ctx.ownDialogue = ownDialogue;
      return end();
    }
    if (isStruck) {
      struckAt = now.tick;
      hurt = [...hurt, false].slice(-ROUNDS);
      idle = 0;
    } else idle++;
    // Where it was struck says what it will get stuck behind.
    if (`${struck.x},${struck.z}` !== stood) {
      const all = choose(struck);
      const same = all.find((p) => spotKey(p) === spotKey(post!));
      post = same ?? all[0] ?? post;
    }
    stood = `${struck.x},${struck.z}`;
    // Away first, and then see what came of it.
    await goTo(player, post);
    ctx.ownDialogue = ownDialogue;
    if (idle >= MOST_IDLE) return end();
    vain = total(player.now!) > learned ? 0 : vain + 1;
    if (vain >= MOST_VAIN) return end(`${vain} blows in a row did nothing to ${name}.`);
  }
  return end(none);
}
