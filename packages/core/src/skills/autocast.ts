import type { Autocast, Snapshot } from '@harness/protocol';
import type { Player } from '../player.ts';
import { holdsStaff } from '../spells.ts';

/** The game shows another tab, or lets a button glow, within so many ticks. */
const SHOWN_TICKS = 4;

const buttonOf = (s: Snapshot, component: number) =>
  s.side?.buttons.find((b) => b.component === component);

/** Press a button of the tab for fighting. False if what is waited for does not come about. */
async function press(player: Player, component: number, isDone: (s: Snapshot) => boolean) {
  if (!buttonOf(player.now!, component)) return false;
  if ((await player.send({ do: 'press', component })) !== null) return false;
  for (let i = 0; i < SHOWN_TICKS; i++) {
    await player.next();
    if (isDone(player.now!)) return true;
  }
  return false;
}

/** Open the tab for fighting. Null if there is no staff in the hand, or no such buttons. */
async function openTab(player: Player): Promise<Autocast | null> {
  const buttons = player.world?.autocast;
  const s = player.now!;
  if (!buttons || !holdsStaff(player.world, s) || !s.openTabs.includes('combat')) return null;
  await player.send({ do: 'tab', tab: 'combat' });
  await player.next();
  // Somebody may have left it in the middle of choosing a spell.
  const isBack = (now: Snapshot) => buttonOf(now, buttons.toggle) !== undefined;
  if (!isBack(player.now!)) await press(player, buttons.cancel, isBack);
  return isBack(player.now!) ? buttons : null;
}

/**
 * Have the game cast a spell by itself, one after the other, at whoever is attacked and to hit
 * back. That takes a staff in the hand, and the level and the runes for the spell. False if the
 * game does not do it, and then each spell has to be cast by hand.
 */
export async function castByItself(player: Player, spell: string): Promise<boolean> {
  const choice = player.world?.spells[spell]?.button;
  if (choice === undefined) return false;
  const buttons = await openTab(player);
  if (!buttons) return false;
  const { choose, cancel, toggle } = buttons;
  const isOn = (s: Snapshot) => buttonOf(s, toggle)?.on === true;
  const isChosen = (s: Snapshot) =>
    s.side?.text.some((line) => line.toLowerCase() === spell.toLowerCase()) ?? false;
  if (isOn(player.now!) && isChosen(player.now!)) return true;
  const isBack = (s: Snapshot) => buttonOf(s, toggle) !== undefined;
  if (!(await press(player, choose, (s) => buttonOf(s, choice) !== undefined))) return false;
  if (!(await press(player, choice, isBack))) {
    // The game has said what is missing for it.
    await press(player, cancel, isBack);
    return false;
  }
  return isOn(player.now!) || press(player, toggle, isOn);
}

/** Whoever is to be hit with a staff by hand must not be cast at. */
export async function stopCasting(player: Player): Promise<void> {
  const buttons = await openTab(player);
  if (!buttons || buttonOf(player.now!, buttons.toggle)?.on !== true) return;
  await press(player, buttons.toggle, (s) => buttonOf(s, buttons.toggle)?.on !== true);
}
