import { unnoted } from '@harness/protocol';
import type { Button, GameEvent, Snapshot, Spot, Tab, Tile, World } from '@harness/protocol';
import { carried, type Player } from '../player.ts';
import { together } from '../recipes.ts';

export interface SkillEnd {
  status: 'done' | 'blocked' | 'interrupted' | 'stuck';
  reason: string;
  /** A step of a quest that only the owner can do. */
  waits?: { quest: string; step: string; text: string };
  /** The step of a quest's guide that is next, or null if there is none. */
  step?: string | null;
  /** A step of a guide that has failed so often that the model works it out by itself. */
  gaveUp?: { quest: string; step: string; guide: string };
}

export interface Met extends Tile {
  name: string;
  level: number;
  hits: number;
}

export interface Ctx {
  player: Player;
  /** How far along the skill is, from 0 to 1, or null if that cannot be known. */
  progress(share: number | null, doing: string): void;
  /** How far along the whole skill is, while it uses another skill that would report its own. */
  within: number | null;
  /** This skill handles dialogue itself, so boxes are not clicked away. */
  ownDialogue: boolean;
  /** This skill is a fight, so being attacked is no surprise. */
  fighting: boolean;
  /** Whom it is with. Some look like a nuisance to run from, as they show no level. */
  prey: string | null;
  /** Prayers that the model wants on in the fights of a quest, beside those of the guide. */
  prayers: string[];
  /** The guide lists Prayer potions, so its fights are worth drinking them. */
  potions: boolean;
  /** The game wants this fight to be lost, and nobody dies of it. */
  loses: boolean;
  /** The fight keeps out of the reach of the prey, so nobody runs from it as long as that works. */
  flinches: boolean;
  /** It stays or goes on whatever attacks, because running away leads nowhere. */
  steadfast: boolean;
  /** Where nothing hurts, to eat in peace, if there is no time for it where the character is. */
  refuge: Spot | null;
  /** This fight goes on after running away, because it gets more food. */
  comesBack: boolean;
  /**
   * Where running away has led nowhere, and since when. A fight goes on there. Anything else goes on
   * as well, as its own way may lead out, and the character fights back only if that does not.
   */
  cornered: (Tile & { since: number }) | null;
  /** What the model is told about that at the end. */
  trapped: Set<string>;
  /** What was thrown away because nobody needs it, and how many. The model is told at the end. */
  discarded: Map<string, number>;
  /** Going somewhere: go on past danger while there is health for it. */
  hurry: boolean;
  /** Where the character is going. */
  goal: Tile | null;
  /** Who has hurt the character, and where. */
  met: Map<string, Met>;
  /** Who the character had to run away from during this skill, where, and how often. */
  fled: Map<string, Met>;
  /** This skill works with windows, so they are not closed. */
  windows: boolean;
  /** Waiting on purpose: standing still does not count as being stuck. */
  patient: boolean;
  /** What the last boxes and messages said, newest last. */
  heard: string[];
}

export interface Skill<A> {
  /** Works with windows or may open one, so they are left alone while it runs. */
  windows?: true;
  /** Why this cannot work, before anything is done. */
  check?(s: Snapshot, args: A, world: World | null): string | null;
  run(ctx: Ctx, args: A): Promise<SkillEnd>;
}

export const done = (reason: string): SkillEnd => ({ status: 'done', reason });
export const blocked = (reason: string): SkillEnd => ({ status: 'blocked', reason });

/** Ends the current skill because something else needs attention. */
export class Interrupted extends Error {}
export class Stuck extends Error {}

/** Close an open window, such as the welcome window after logging in. */
export async function closeWindow(player: Player): Promise<void> {
  const { window } = await player.state();
  // The character design window has to be answered, not closed.
  if (!window || window.design) return;
  await player.do({ do: 'close' }, (s) => (s.window ? null : 'Closed.'));
}

/** The game variable that the walk and run buttons set. */
const RUN = 173;
/** The one of whether the character strikes back by itself. It is 0 if it does. */
const PASSIVE = 172;
const RUN_FROM_ENERGY = 30;

/** The game turns running off when the energy is used up, and leaves it off. */
export const couldRun = (s: Snapshot, least = RUN_FROM_ENERGY) =>
  !s.me.running && s.me.energy >= least && s.openTabs.includes('controls') && !s.window;

/** Press the button of a tab that sets a variable of the game. */
async function setControl(
  player: Player,
  variable: number,
  value: number,
  on: Tab = 'controls',
): Promise<void> {
  const { tab } = await player.state();
  await player.send({ do: 'tab', tab: on });
  await player.next();
  // The button of a prayer sets it to 1, or back to 0.
  const button = player.now!.side?.buttons.find(
    (b) =>
      b.sets?.variable === variable &&
      (b.kind === 'toggle' ? (b.on ?? false) !== (value !== 0) : b.sets.value === value),
  );
  if (button) await player.send({ do: 'press', component: button.component });
  if (tab) await player.send({ do: 'tab', tab });
  await player.next();
}

export const turnRunOn = (player: Player): Promise<void> => setControl(player, RUN, 1);

/** Whoever strikes back runs after the attacker by that, and so out of a hiding place. */
export async function strikeBack(player: Player, does: boolean): Promise<void> {
  const s = player.now!;
  if (player.strikesBack === does || !s.openTabs.includes('controls') || s.window) return;
  await setControl(player, PASSIVE, does ? 0 : 1);
  player.strikesBack = does;
}

const CONFIRM = /^confirm$/i;
/** With more buttons than this, a window is no question. */
const MOST_CHOICES = 25;

/** What can be picked in the open window, such as the skill that a lamp is to train. */
export function windowChoices(s: Snapshot): Button[] {
  const all = (s.window?.buttons ?? []).filter(
    (b) => b.kind === 'press' && b.text && !CONFIRM.test(b.text),
  );
  return s.window?.design || all.length > MOST_CHOICES ? [] : all;
}

export const listChoices = (s: Snapshot) =>
  windowChoices(s)
    .map((b, i) => `${i + 1}. ${b.text}`)
    .join(' ');

/** The button that makes a choice in the open window final, if it has one. */
export const confirmation = (s: Snapshot) => s.window?.buttons.find((b) => CONFIRM.test(b.text));

export const words = (news: GameEvent[]) =>
  news.flatMap((e) => (e.type === 'message' || e.type === 'dialogue_opened' ? [e.text] : []));

export const count = (s: Snapshot, name: string) =>
  s.inventory.filter((i) => i.name === name).reduce((n, i) => n + i.count, 0);

export const INVENTORY_SIZE = 28;
export const isFull = (s: Snapshot) => s.inventory.length >= INVENTORY_SIZE;

/**
 * Tell the model something that it may not have known, before it is carried out. If it asks for
 * the same again, it gets it. `text` is null if there is nothing to say.
 */
export function warnOnce(player: Player, about: string, text: string | null): SkillEnd | null {
  if (!text || player.told.has(about)) return null;
  player.told.add(about);
  return blocked(`NOT STARTED YET: ${text} Ask for the same again to do it all the same.`);
}

/** How much of something there is, in the bag, worn and in the bank, notes for it too. */
export const owned = ({ now, bank }: Player, item: string): number =>
  together(carried(now!), bank)[unnoted(item)] ?? 0;

/** What to say of a job that takes away what the rest of the objective needs, or null. */
export function spoils(player: Player, takes: Record<string, number>): string | null {
  const all = Object.entries(takes).flatMap(([item, n]) => {
    const needed = player.needs[item] ?? 0;
    const left = Math.max(0, owned(player, item) - n);
    return needed > left
      ? [`about ${needed} ${item}, and this would leave ${left} of ${owned(player, item)}`]
      : [];
  });
  return all.length > 0 ? `The rest of OBJECTIVE still takes ${all.join('; ')}.` : null;
}
