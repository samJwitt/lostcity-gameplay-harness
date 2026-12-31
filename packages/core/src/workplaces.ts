import { aboveGround, inWilderness, isUnderground, withoutNumber } from '@harness/protocol';
import type {
  Attacker,
  FoundPlace,
  Lair,
  Leaving,
  Resource,
  Snapshot,
  Spot,
  Theft,
  Workplace,
  World,
} from '@harness/protocol';
import {
  blowsWith,
  describeBlows,
  describeMeans,
  guardOf,
  usualFoe,
  WEAPON,
  wornAt,
} from './arms.ts';
import { comesWith, distance, isFood, named, nearestPlace, resources } from './facts.ts';
import { describePrayers } from './prayers.ts';
import { direction, health, isStrong, isWeak } from './threats.ts';
import { bankNear, traveller } from './whereabouts.ts';

/** What is further than this from the middle of the work place is left alone. */
export const AREA = 30;
/** Return trips to the bank to expect. The way there is only walked once. */
const BANK_TRIPS = 6;
/** Waiting for the only tree to grow back takes about as long as this many steps. */
const WAITING = 300;
const NO_BANK = 1000;
/** Being attacked by something as strong as the character is as bad as this many steps. */
const DANGER = 100;
const MOST_DANGER = 400;
/** Somebody who is near this much of the time attacks about as often as they can. */
const ALWAYS = 0.1;
/** Whoever is near less than this only comes by now and then. */
const SELDOM = 0.03;
/** A place is only worth a warning if there is one that is this much better. */
const MUCH = 200;
const AT_BANK = 10;

const level = (s: Snapshot, r: Resource) => s.stats[r.skill]?.level ?? 1;
export const canGather = (s: Snapshot, r: Resource) => level(s, r) >= r.level;

/** How bad it is to be where these attack, in steps. */
export function danger(s: Snapshot, attackers: Attacker[]): number {
  const strongest = Math.max(0, ...attackers.map((a) => a.level * Math.min(1, a.often / ALWAYS)));
  // Whoever is hurt has less to set against them.
  const strength = Math.max(1, s.me.combatLevel) * (isWeak(s) ? Math.max(0.1, health(s)) : 1);
  return Math.min(MOST_DANGER, (DANGER * strongest) / strength);
}

/** What it takes to work somewhere, in steps. */
function cost(s: Snapshot, w: Omit<Workplace, 'item'>, banks: boolean): number {
  return (
    w.way +
    (banks ? BANK_TRIPS * (w.bank?.steps ?? NO_BANK) : 0) +
    WAITING / w.count +
    danger(s, w.attackers)
  );
}

const ranked = (s: Snapshot, all: Workplace[], banks: boolean) =>
  all
    .map((w) => ({ w, cost: cost(s, w, banks) }))
    .sort((a, b) => a.cost - b.cost)
    .map(({ w }) => w);

/** Who is to be reckoned with at a place, and not only comes by now and then. */
const regulars = (w: Workplace) => w.attackers.filter((a) => a.often >= SELDOM);

/** All places for a resource that can be got to, the best first. */
export const workplacesFor = (world: World, s: Snapshot, r: Resource, banks = true): Workplace[] =>
  ranked(
    s,
    world.workplaces(s.me, traveller(s)).filter((w) => w.item === r.item),
    banks,
  );

/** All places to steal from somebody or something that can be got to, the best first. */
export const marksFor = (world: World, s: Snapshot, t: Theft, banks = false): Workplace[] =>
  ranked(
    s,
    world.marks(s.me, traveller(s)).filter((w) => w.item === t.name && !inWilderness(w)),
    banks,
  );

/** What a spot is called, by the nearest thing with a name. */
export function callSpot(world: World, at: Spot): string {
  if (isUnderground(at)) return `underground, ${callSpot(world, aboveGround(at))}`;
  const ours = at.level === 0 ? nearestPlace(at) : null;
  if (ours && distance(ours, at) <= 15) return ours.name;
  const theirs = world.near(at);
  const [near] = [ours, theirs]
    .filter((p) => p !== null)
    .sort((a, b) => distance(a, at) - distance(b, at));
  return near ? `${distance(near, at)} tiles ${direction(near, at)} of ${near.name}` : 'far off';
}

/** One place in a few words. The numbers in front can be given as an area. */
export function describeWorkplace(world: World, w: Workplace): string {
  const spot = `${w.x},${w.z}${w.level > 0 ? `,${w.level}` : ''}`;
  const bank = w.bank ? `${w.bank.steps} steps from ${w.bank.name}` : 'no bank without a toll';
  const names = (all: Attacker[]) => all.map((a) => `${a.name} lvl${a.level}`).join(', ');
  const often = names(regulars(w));
  const seldom = names(w.attackers.filter((a) => a.often < SELDOM));
  const who = `${often ? `; ATTACKED BY ${often}` : ''}${seldom ? `; ${seldom} comes by seldom` : ''}`;
  return `${spot} (${callSpot(world, w)}; ${w.count} there; ${w.way} steps away; ${bank}${who})`;
}

const list = (world: World, all: Workplace[], most: number) =>
  all
    .slice(0, most)
    .map((w) => describeWorkplace(world, w))
    .join(' · ');

/** Where to gather one thing, for whoever asks about it. */
export function whereToGather(world: World, s: Snapshot, r: Resource): string {
  const places = list(world, workplacesFor(world, s, r), 3);
  return `${r.item} (${r.skill} level ${r.level}, ${r.xp} xp, needs only ${r.needs.join(' and ')}): ${places || 'no way to any place is known'}`;
}

const MOST_KINDS = 4;

/** Trips for food are fewer than those with ore. */
const FOOD_TRIPS = 2;
/** A hit of more than this share of all hitpoints is too much to train on. */
const HARD_HIT = 0.25;
const MOST_LAIRS = 5;
/** So many more are named for what they leave. */
const MOST_LOOTED = 3;

/** Where the others who live there attack too, it is worse. */
const lairCost = (s: Snapshot, l: Lair) =>
  l.way +
  FOOD_TRIPS * (l.bank?.steps ?? NO_BANK) +
  WAITING / l.count +
  danger(
    s,
    l.attackers.filter((a) => a.name !== l.name),
  );

/** Where to fight somebody, the best places first. Those that are too strong come last. */
export const lairsOf = (world: World, s: Snapshot, npc: string, wild = false): Lair[] =>
  world
    .lairs(s.me, traveller(s))
    .filter((l) => named(npc)(l) && (wild || !inWilderness(l)))
    .map((l) => ({ l, cost: lairCost(s, l) + (isStrong(s, { level: l.fights }) ? 5000 : 0) }))
    .sort((a, b) => a.cost - b.cost)
    .map(({ l }) => l);

/** What is left less often than this is only named: it is no reason to go there. */
const RARE = 0.1;
/** What is worth less than this many coins is not worth the words. */
const CHEAP = 10;

/** What an item is worth in coins, herbs by what they may turn out to be. */
export function worthOf(world: World, item: string): number {
  const own = world.recipes.filter((r) => r.how.own && r.materials[0]?.item === item);
  const found = own.reduce((sum, r) => sum + (r.share ?? 0) * (world.value(r.product) ?? 0), 0);
  return Math.max(found, world.value(item) ?? 0);
}

/** Whether an item may be left at this lair: some are only left above the ground, or under it. */
export const mayLeave = ({ leaves }: Pick<Lair, 'leaves'>, item: string): boolean =>
  leaves?.some((d) => d.item === withoutNumber(item)) ?? true;

/** What one kill brings on average, in coins, if all that is left is picked up. */
const dropsWorth = (world: World, { leaves = [] }: Lair): number =>
  leaves.reduce((sum, { item, count, share }) => sum + share * count * worthOf(world, item), 0);

/** All that somebody leaves behind, as only what the model has read of can be picked up. */
export function describeLeaving(world: World, { leaves = [] }: Pick<Lair, 'leaves'>): string {
  const list = (some: Leaving[]) =>
    some
      .map(({ item, count, share }) => {
        const value = world.value(item) ?? 0;
        const often = Math.round(1 / share);
        const notes = [
          often > 1 && share >= RARE ? `1 in ${often}` : '',
          value >= CHEAP && item !== 'Coins' ? `worth ${value} coins` : '',
          world.bones[item] ? `${world.bones[item]} prayer xp if buried` : '',
        ].filter(Boolean);
        return `${item}${count > 1 ? `×${count}` : ''}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`;
      })
      .join(', ');
  const often = list(leaves.filter((d) => d.share >= RARE));
  const seldom = list(leaves.filter((d) => d.share < RARE));
  return [often && `leaves ${often}`, seldom && `seldom ${seldom}`].filter(Boolean).join(', ');
}

export function describeLair(world: World, s: Snapshot, l: Lair): string {
  const { name, fights, hitpoints, hit, attackers, ...at } = l;
  const others = attackers.filter((a) => a.name !== name);
  const where = describeWorkplace(world, { ...at, attackers: others, item: name });
  const blows = describeBlows(world, s, name, fights);
  const drops = Math.round(dropsWorth(world, l));
  const left = describeLeaving(world, l);
  const worth = drops > 0 ? `; its drops are worth about ${drops} coins a kill` : '';
  return `${name} lvl${fights}, ${hitpoints} hitpoints, hits up to ${hit}${describeMeans(world, name, fights)}${blows && `, ${blows}`}${left && `, ${left}${worth}`}: ${where}`;
}

/** Between two kills this much time goes by, as hitpoints that could have been hit instead. */
const BETWEEN = 8;
/** A long fight, in steps, to set against the way there. */
const LONG = 1000;

/** How fast somebody gives experience, by the damage that what is held does to them. */
function gain(world: World, s: Snapshot, lair: Lair, most: number): number {
  const { name, hitpoints, fights, hit } = lair;
  const held = wornAt(s, WEAPON)?.name ?? null;
  const foe = guardOf(world, name, fights);
  const blows = foe && blowsWith(world, s, held, foe);
  const usual = blows && blowsWith(world, s, held, usualFoe(s));
  // Where nothing is known of them: they are harder to hit the higher their level.
  const missed =
    blows && usual && blows.worth > 0
      ? usual.worth / blows.worth
      : Math.max(1, fights / Math.max(1, s.me.combatLevel));
  const eaten = 1 + (5 * hit) / most;
  return hitpoints / (hitpoints + BETWEEN) / missed / eaten;
}

/** "Guard" for "Market Guard". */
const sortOf = ({ name }: Lair) => name.slice(name.lastIndexOf(' ') + 1);

/**
 * Whom the character could train on, by the experience that they give for the time and the way, and
 * then those of the others that leave the most for it.
 */
export function describeFights(
  world: World,
  s: Snapshot,
  most = { trained: MOST_LAIRS, looted: MOST_LOOTED },
): string[] {
  const health = s.stats['hitpoints']?.level ?? 10;
  const best = new Map<string, { l: Lair; worth: number }>();
  for (const l of world.lairs(s.me, traveller(s))) {
    if (inWilderness(l) || isStrong(s, { level: l.fights }) || l.hit > health * HARD_HIT) continue;
    const worth = gain(world, s, l, health) / (LONG + lairCost(s, l));
    const key = `${l.name} ${l.fights}`;
    if (worth > (best.get(key)?.worth ?? 0)) best.set(key, { l, worth });
  }
  const all = [...best.values()].sort((a, b) => b.worth - a.worth);
  // As many are killed in the same time as they give experience for each hitpoint.
  const looted = all
    .slice(most.trained)
    .map(({ l, worth }) => ({ l, worth: (worth / l.hitpoints) * dropsWorth(world, l) }))
    .filter(({ worth }) => worth > 0)
    .sort((a, b) => b.worth - a.worth)
    // Several sorts of a snail, say, leave much the same.
    .filter(({ l }, i, them) => them.findIndex((other) => sortOf(other.l) === sortOf(l)) === i);
  return [...all.slice(0, most.trained), ...looted.slice(0, most.looted)].map(
    ({ l }) => `- ${describeLair(world, s, l)}`,
  );
}

/** What the character can gather and where, and what it will be able to gather next. */
export function describeWork(world: World, s: Snapshot): string {
  const all = world.workplaces(s.me, traveller(s));
  const lines: string[] = [];
  const later: string[] = [];
  const fights = describeFights(world, s);
  const prayers = describePrayers(world, s);
  for (const skill of ['mining', 'woodcutting', 'fishing'] as const) {
    const kinds = resources.filter((r) => r.skill === skill && all.some((w) => w.item === r.item));
    const now = kinds.filter((r) => canGather(s, r)).sort((a, b) => b.xp - a.xp);
    // Fish that come up together are one line.
    const alone = now.filter(
      (r) => comesWith(r).find((q) => now.includes(q) && q.xp > r.xp) === undefined,
    );
    for (const r of alone.slice(0, MOST_KINDS)) {
      const places = ranked(
        s,
        all.filter((w) => w.item === r.item),
        true,
      );
      const needs = skill === 'fishing' ? `, needs only ${r.needs.join(' and ')}` : '';
      const others = comesWith(r).filter((q) => q !== r && now.includes(q));
      const also = others.map((q) => `, also gives ${q.item}, ${q.xp} xp`).join('');
      lines.push(`- ${r.item} (${skill}, ${r.xp} xp${needs}${also}): ${list(world, places, 2)}`);
    }
    const [next] = kinds.filter((r) => !canGather(s, r)).sort((a, b) => a.level - b.level);
    if (next) later.push(`${next.item} from ${skill} ${next.level} (${next.xp} xp)`);
  }
  return [
    'WORK, the best places first, by the way there, the bank, danger and how many there are:',
    ...lines,
    ...(later.length > 0 ? [`- LATER ${later.join(', ')}`] : []),
    ...(fights.length > 0
      ? [
          'FIGHT, whom to train on, the best first, by how fast they give xp, how hard they hit, the way and danger. The last ones are there for what they leave. Of those that train about as fast, the one with the better drops is the better choice, by their use and their worth. For loot name all of them that are of use or worth coins, what comes seldom too, and no junk. Each of their hitpoints gives 4 xp:',
          ...fights,
          ...(prayers ? [prayers] : []),
        ]
      : []),
  ].join('\n');
}

/** What a place is there for, if it is for mining or fishing. Trees are nearly everywhere. */
function purpose(all: Workplace[], at: Spot): { skill: string; items: string[] } | null {
  const near = all.filter((w) => w.level === at.level && distance(w, at) <= AREA / 2);
  for (const [skill, least] of [
    ['mining', 5],
    ['fishing', 2],
  ] as const) {
    const items = new Map<string, number>();
    for (const r of resources.filter((q) => q.skill === skill)) {
      const count = near.filter((w) => w.item === r.item).reduce((n, w) => n + w.count, 0);
      if (count > 0) items.set(r.item, count);
    }
    const counts = [...items.values()];
    // One fishing spot gives several kinds of fish.
    const total = skill === 'fishing' ? Math.max(0, ...counts) : counts.reduce((n, c) => n + c, 0);
    if (total >= least) return { skill, items: [...items.keys()] };
  }
  return null;
}

const nameOthers = (world: World, r: Resource, others: Workplace[]) =>
  others.length > 0
    ? ` Other places for ${r.item}: ${list(world, others, 3)}.`
    : ' No other place is known that can be got to.';

/** Where else to go for something that cannot be had here. */
export const elsewhere = (world: World, s: Snapshot, r: Resource, here: Spot): string =>
  nameOthers(
    world,
    r,
    workplacesFor(world, s, r).filter((w) => w.level !== here.level || distance(w, here) > AREA),
  );

/** How badly off the character is, for whoever has to decide where to go. */
export function condition(s: Snapshot): string {
  const hp = s.stats['hitpoints'];
  const food = s.inventory.some(isFood) ? '' : ', nothing to eat';
  return `${hp?.now} of ${hp?.level} hitpoints left${food}. They come back at about one a minute, also while working.`;
}

/** How far from where it attacked somebody will attack again: it walks about and sees far. */
export const HAUNT = 12;

/** Another skill than the one that was wanted is not worth a journey. */
const NEARBY = 400;

type Found = [Resource, Workplace];

/** The best place without anyone who attacks for each thing that can be gathered now. */
function quietest(world: World, s: Snapshot, drivenFrom: { x: number; z: number }[] = []): Found[] {
  const all = world
    .workplaces(s.me, traveller(s))
    .filter((w) => regulars(w).length === 0 && drivenFrom.every((at) => distance(at, w) > HAUNT));
  const best = new Map<Resource, Workplace>();
  for (const w of ranked(s, all, true)) {
    const r = resources.find((q) => q.item === w.item);
    if (r && canGather(s, r) && !best.has(r)) best.set(r, w);
  }
  return [...best];
}

const say = (world: World, all: Found[]) =>
  all.map(([r, w]) => `${r.item} (${r.xp} xp) at ${describeWorkplace(world, w)}`).join(' · ');

/** Of some skills, those that can be trained right now without a fight, and where. */
export function safeWork(world: World, s: Snapshot, skills: string[]): string | null {
  const all = quietest(world, s);
  const lines = skills.flatMap((skill) => {
    const here = all.filter(([r]) => r.skill === skill).slice(0, 2);
    return here.length > 0 ? `${skill}: ${say(world, here)}` : [];
  });
  return lines.length > 0 ? lines.join('. ') : null;
}

/**
 * Where to go on in safety. More of the same comes first: the same thing, then others of the
 * same skill, because that is what the model wanted. Other skills are there for a choice.
 * Where the character has just been driven away is not safe, whatever the map says.
 */
export function quietWork(
  world: World,
  s: Snapshot,
  wanted: Resource,
  drivenFrom: { x: number; z: number }[] = [],
): string {
  const best = quietest(world, s, drivenFrom);
  const isWanted = ([r]: Found) => (r.item === wanted.item ? 0 : 1);
  const same = best
    .filter(([r]) => r.skill === wanted.skill)
    .sort((a, b) => isWanted(a) - isWanted(b))
    .slice(0, 3);
  const others = best.filter(([r, w]) => r.skill !== wanted.skill && w.way <= NEARBY).slice(0, 2);
  const more = wanted.skill;
  return [
    same.length > 0
      ? ` To go on with ${more} where nobody attacks much: ${say(world, same)}.`
      : ` No place for ${more} is known where nobody attacks.`,
    others.length > 0 ? ` Other work in safety: ${say(world, others)}.` : '',
  ].join('');
}

/** Whether somebody is only met by chance at a place for a resource, by all that is known. */
export function isRare(
  world: World | null,
  s: Snapshot,
  r: Resource,
  at: { x: number; z: number },
  name: string,
) {
  const here = world
    ?.workplaces(s.me, traveller(s))
    .filter((w) => w.item === r.item && distance(w, at) <= AREA)
    .sort((a, b) => distance(a, at) - distance(b, at))[0];
  return here !== undefined && !regulars(here).some((a) => a.name === name);
}

/** Why somebody this weak had better not work at a place, or null. */
export function risk(
  world: World,
  s: Snapshot,
  r: Resource,
  w: Workplace | undefined,
): string | null {
  const all = w ? regulars(w) : [];
  if (!w || all.length === 0 || !isWeak(s)) return null;
  const who = all.map((a) => `${a.name}, level ${a.level},`).join(' and ');
  return `${who} will attack at ${w.item} ${w.x},${w.z}, and there are only ${condition(s)}${quietWork(world, s, r)}`;
}

/** Where to work around a place that was asked for, and what the model may not know about it. */
export function look(
  world: World,
  s: Snapshot,
  r: Resource,
  place: FoundPlace,
  banks: boolean,
): { at: Spot; site: Spot; doubt: string | null } {
  const all = world.workplaces(s.me, traveller(s));
  const isHere = (w: Spot) => w.level === place.level && distance(w, place) <= AREA;
  const places = ranked(
    s,
    all.filter((w) => w.item === r.item),
    banks,
  );
  const others = places.filter((w) => !isHere(w));
  const found = world.around('item', r.item, place, AREA, traveller(s));
  const other = others[0];
  const instead = nameOthers(world, r, others);
  if (!found || found.here === 0) {
    const doubt = `No ${r.item} can be had within ${AREA} tiles of ${place.name}.${instead}`;
    return { at: place, site: place, doubt };
  }

  const site = places.find(isHere);
  // A few here and there make no place to work, but they are something.
  const bank = bankNear(world, s, place);
  const here: Workplace = site ?? {
    ...{ item: r.item, x: place.x, z: place.z, level: place.level, count: found.here },
    ...{
      bank: { name: bank.name, steps: distance(aboveGround(bank), aboveGround(place)) },
      attackers: [],
    },
    way: distance(s.me, place),
  };
  // The middle of the place will do, if there is something near it.
  const at = !site || distance(site, place) <= AREA / 2 ? place : site;
  const [mine, theirs] = [cost(s, here, banks), other ? cost(s, other, banks) : Infinity];
  // Around a bank there is something of everything.
  const use = distance(bank, place) <= AT_BANK ? null : purpose(all, place);
  const odd = use !== null && use.skill !== r.skill && theirs < mine;
  const poor = theirs * 2 < mine && mine - theirs > MUCH;
  const weak = risk(world, s, r, site);
  if (!odd && !poor) return { at, site: here, doubt: weak };
  const known = odd ? ` ${place.name} is a place for ${use.skill}: ${use.items.join(', ')}.` : '';
  return {
    at,
    site: here,
    doubt: `${r.item} at ${place.name}: ${describeWorkplace(world, here)}.${known}${instead}${weak ? ` ${weak}` : ''}`,
  };
}
