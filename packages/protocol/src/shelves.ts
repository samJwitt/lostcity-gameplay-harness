/** The parts of a tidy bank, in their order. */
export const SHELVES = [
  'coins',
  'runes',
  'ammunition',
  'potions',
  'food',
  'melee',
  'ranged',
  'magic',
  'supplies',
  'quest',
  'clue',
  'clothes',
  'other',
  // What nobody needs, for as long as it has not been thrown away.
  'useless',
] as const;
export type Shelf = (typeof SHELVES)[number];

/** Where an item belongs in a tidy bank. */
export interface Shelved {
  shelf: Shelf;
  /** Its number in the order of all items there are. */
  place: number;
}
