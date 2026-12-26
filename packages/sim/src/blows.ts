/** What the game's scripts work with: what is worn, by its key, and the skill levels. */
export interface Fighter {
  level(skill: string): number;
  /** Everything that is worn. */
  worn: string[];
  /** The skill that the chosen style trains, which it also helps. */
  style: string;
}

/** A setting of an item or a creature. */
type Setting = (name: string) => string | undefined;

const styles = ['stab', 'slash', 'crush'] as const;

const roll = (level: number, bonus: number) => level * (bonus + 64);

/** Two rolls against each other, as in pvm_hit_roll.rs2 and npc_combat_melee.rs2. */
const wins = (random: () => number, attack: number, defence: number) =>
  Math.floor(random() * (attack + 1)) > Math.floor(random() * (defence + 1));

/** The game's own rules for blows, without prayers. Weapons strike in the style they are best at. */
export class Blows {
  readonly #item: (key: string, name: string) => string | undefined;
  readonly #random: () => number;

  constructor(item: (key: string, name: string) => string | undefined, random: () => number) {
    this.#item = item;
    this.#random = random;
  }

  readonly #bonus = (f: Fighter, name: string) =>
    f.worn.reduce((sum, key) => sum + Number(this.#item(key, name) ?? 0), 0);

  /** The level that counts: styles add 3 to the skill that they train. */
  readonly #counts = (f: Fighter, skill: string) =>
    f.level(skill) + 8 + (f.style === skill ? 3 : 0);

  /** Whether a creature hits. Those with spells or arrows are taken to strike as well with them. */
  isHit(f: Fighter, creature: Setting): boolean {
    const style = styles[Number(creature('damagetype') ?? 2)] ?? 'crush';
    const best = Math.max(...['attack', 'ranged', 'magic'].map((n) => Number(creature(n) ?? 1)));
    return wins(
      this.#random,
      roll(best + 9, Number(creature('attackbonus') ?? 0)),
      roll(this.#counts(f, 'defence'), this.#bonus(f, `${style}defence`)),
    );
  }

  /** Whether the character hits a creature. */
  hits(f: Fighter, creature: Setting): boolean {
    const [attack, style] = styles
      .map((s) => [this.#bonus(f, `${s}attack`), s] as const)
      .reduce((a, b) => (b[0] > a[0] ? b : a));
    return wins(
      this.#random,
      roll(this.#counts(f, 'attack'), attack),
      roll(Number(creature('defence') ?? 1) + 9, Number(creature(`${style}defence`) ?? 0)),
    );
  }

  /** The most that one blow of the character takes. */
  most(f: Fighter): number {
    const strength = roll(this.#counts(f, 'strength'), this.#bonus(f, 'strengthbonus'));
    return Math.floor((strength + 320) / 640);
  }

  /** Ticks from one blow to the next. */
  rate(f: Fighter): number {
    const own = f.worn.map((key) => this.#item(key, 'attackrate')).find((n) => n !== undefined);
    return Number(own ?? 4);
  }
}
