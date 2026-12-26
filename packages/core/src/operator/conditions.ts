import { unnoted, type Snapshot } from '@harness/protocol';

/** Bag slots. */
const SLOTS = 28;

export interface Condition {
  /** An item, a skill, "hitpoints" or "free slots", in small letters. */
  what: string;
  /** Count it in the bank rather than in the bag. */
  inBank: boolean;
  sign: string;
  than: number;
}

const compare: Record<string, (a: number, b: number) => boolean> = {
  '>=': (a, b) => a >= b,
  '<=': (a, b) => a <= b,
  '>': (a, b) => a > b,
  '<': (a, b) => a < b,
  '=': (a, b) => a === b,
};

/** Reads a check such as "bank Coal >= 5". Null if it is not one. */
export function parseCondition(text: string): Condition | null {
  const found = /^(bank )?(.+?)\s*(>=|<=|=|>|<)\s*(\d+)$/i.exec(text.trim());
  if (!found) return null;
  const [, bank, what, sign, than] = found;
  return {
    what: what!.toLowerCase(),
    inBank: bank !== undefined,
    sign: sign!,
    than: Number(than),
  };
}

function amount({ what, inBank }: Condition, s: Snapshot, bank: Record<string, number> | null) {
  // Notes are as good as the item for a job that goes to the bank, unless only they are meant.
  const is = (name: string) => name === what || unnoted(name) === what;
  const count = (all: { name: string; count: number }[]) =>
    all.filter((i) => is(i.name.toLowerCase())).reduce((n, i) => n + i.count, 0);
  if (inBank) {
    return bank && count(Object.entries(bank).map(([name, n]) => ({ name, count: n })));
  }
  if (what === 'free slots') return SLOTS - s.inventory.length;
  if (what === 'hitpoints') return s.stats['hitpoints']?.now ?? 0;
  return s.stats[what]?.level ?? count([...s.inventory, ...s.worn]);
}

/** Why a job that was chosen ahead no longer applies, or null if it does. */
export function unmet(
  text: string | null,
  s: Snapshot,
  bank: Record<string, number> | null,
): string | null {
  const condition = text === null ? null : parseCondition(text);
  if (!condition) return null;
  const now = amount(condition, s, bank);
  if (now === null) return `It was only to be done if ${text}, and the bank has not been seen.`;
  if (compare[condition.sign]!(now, condition.than)) return null;
  return `It was only to be done if ${text}, and now there is ${now}.`;
}
