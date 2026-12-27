import type { Spot } from '@harness/protocol';
import type { GameOptions } from './game.ts';

/** A stretch of training to try out: from where, with what, and by which method. */
export interface Stretch {
  skill: string;
  method: string;
  /** The level that it begins at. It has to gain five. */
  from: number;
  start?: Spot;
  food?: string;
  area?: string;
  options?: Omit<GameOptions, 'start'>;
}

const LUMBRIDGE: Spot = { x: 3222, z: 3218, level: 0 };
const VARROCK: Spot = { x: 3212, z: 3424, level: 0 };
const CATHERBY: Spot = { x: 2809, z: 3437, level: 0 };
const ARDOUGNE: Spot = { x: 2655, z: 3300, level: 0 };
export const STRETCH_START = LUMBRIDGE;

const FOOD = { Trout: 400 };
const armed = {
  items: ['Iron scimitar', 'Iron full helm', 'Iron platebody', 'Iron platelegs'],
  bank: FOOD,
  levels: { attack: 10, strength: 10, defence: 10, hitpoints: 15 },
};
const TOOLS = { 'Bronze axe': 1, 'Bronze pickaxe': 1, 'Small fishing net': 1, Tinderbox: 1 };

/** At least one method for each of the 19 skills. */
export const stretches: Stretch[] = [
  { skill: 'mining', method: 'Copper ore', from: 1, options: { bank: TOOLS } },
  { skill: 'woodcutting', method: 'Logs', from: 1, options: { bank: TOOLS } },
  {
    // Dark wizards kill beginners at Draynor.
    ...{ skill: 'fishing', method: 'Raw shrimps', from: 1, start: CATHERBY, area: '2836,3431' },
    options: { bank: TOOLS },
  },
  { skill: 'cooking', method: 'Shrimps', from: 1, options: { bank: { 'Raw shrimps': 200 } } },
  { skill: 'firemaking', method: 'Logs', from: 1, options: { bank: { ...TOOLS, Logs: 100 } } },
  {
    ...{ skill: 'smithing', method: 'Bronze bar', from: 1 },
    options: { bank: { 'Copper ore': 150, 'Tin ore': 150 } },
  },
  {
    ...{ skill: 'crafting', method: 'Leather gloves', from: 1 },
    options: { bank: { Leather: 100, Needle: 1, Thread: 100 } },
  },
  {
    skill: 'fletching',
    method: 'Arrow shaft',
    from: 1,
    options: { bank: { Logs: 200, Knife: 1 } },
  },
  {
    ...{ skill: 'herblore', method: 'Attack potion(3)', from: 3 },
    options: {
      bank: { 'Guam leaf': 100, 'Vial of water': 100, 'Eye of newt': 100 },
      quests: ['Druidic Ritual'],
    },
  },
  {
    ...{ skill: 'runecraft', method: 'Air rune', from: 1 },
    options: {
      ...{ bank: { 'Rune essence': 200, 'Air talisman': 1 }, quests: ['Rune Mysteries Quest'] },
    },
  },
  { skill: 'prayer', method: 'Big bones', from: 1, options: { bank: { 'Big bones': 60 } } },
  { skill: 'thieving', method: 'Man', from: 1, food: 'Trout', options: { bank: FOOD } },
  { skill: 'thieving', method: 'Tea stall', from: 5, start: VARROCK, options: {} },
  {
    // Its guards chase whoever is weak away.
    ...{ skill: 'thieving', method: "Baker's stall", from: 15, start: ARDOUGNE },
    options: { ...armed, levels: { attack: 40, strength: 40, defence: 40, hitpoints: 40 } },
  },
  { skill: 'thieving', method: 'Guard', from: 40, food: 'Trout', options: { bank: FOOD } },
  { skill: 'agility', method: 'Gnome Stronghold course', from: 1 },
  {
    ...{ skill: 'magic', method: 'Wind strike on Goblin', from: 1, food: 'Trout' },
    options: { ...armed, bank: { ...FOOD, 'Air rune': 1000, 'Mind rune': 1000 } },
  },
  {
    ...{ skill: 'magic', method: 'Low level alchemy on Bronze dagger', from: 21 },
    options: { bank: { 'Nature rune': 400, 'Fire rune': 1200, 'Bronze dagger': 400 } },
  },
  {
    ...{ skill: 'magic', method: 'Enchant Lvl-1 Jewelry on Sapphire necklace', from: 7 },
    options: { bank: { 'Water rune': 400, 'Cosmic rune': 400, 'Sapphire necklace': 400 } },
  },
  {
    ...{ skill: 'magic', method: 'Curse on Goblin', from: 19, food: 'Trout' },
    options: {
      ...{ ...armed, items: [] },
      bank: { ...FOOD, 'Water rune': 2000, 'Earth rune': 3000, 'Body rune': 1000 },
    },
  },
  {
    ...{ skill: 'magic', method: 'Bind on Goblin', from: 20, food: 'Trout' },
    options: {
      ...{ ...armed, items: [] },
      bank: { ...FOOD, 'Water rune': 3000, 'Earth rune': 3000, 'Nature rune': 2000 },
    },
  },
  {
    ...{ skill: 'magic', method: 'Superheat Item on Steel bar', from: 43 },
    options: {
      ...{ levels: { smithing: 30 } },
      bank: { 'Nature rune': 1500, 'Fire rune': 6000, 'Iron ore': 1500, Coal: 3000 },
    },
  },
  { skill: 'attack', method: 'Goblin', from: 10, food: 'Trout', options: armed },
  { skill: 'strength', method: 'Goblin', from: 10, food: 'Trout', options: armed },
  { skill: 'defence', method: 'Goblin', from: 10, food: 'Trout', options: armed },
  { skill: 'hitpoints', method: 'Goblin', from: 15, food: 'Trout', options: armed },
  {
    ...{ skill: 'ranged', method: 'Chicken', from: 1, food: 'Trout' },
    options: { ...armed, items: ['Shortbow', 'Bronze arrow'] },
  },
];
