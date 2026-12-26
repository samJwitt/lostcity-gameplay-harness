import type { Goods, Spot } from '@harness/protocol';
import { get, param, type Config, type Content } from './content.ts';
import type { Creature } from './creatures.ts';
import type { OpenedShop } from './script.ts';

/** A shop as the content has it. All shares are of what an item is worth. */
export interface ShopType {
  name: string;
  /** The characters that open it, by name. */
  keepers: string[];
  /** What to choose to have them open it, and what to answer them. */
  option: string;
  answers: string[];
  /** The quests that have to be done first. */
  quests: string[];
  /** Where these are. */
  spots: Spot[];
  /** What it always has, with the price at full stock. */
  sells: Goods[];
  /** A general store: it buys anything. Others only buy what they sell. */
  general: boolean;
  asks: number;
  pays: number;
  /** By how much the shares change with every item more or fewer than usual. */
  delta: number;
}

const inTitle = (title: string) => title.replace(/[.:]+$/, '');

/** The shop that a character runs. */
export function shopOf({ config, name, opens }: Creature): { title: string; stock: string } | null {
  const stock = opens?.own?.stock ?? param(config, 'owned_shop');
  if (!stock) return null;
  const title = opens?.own?.title ?? param(config, 'shop_title') ?? `${name}'s shop`;
  return { stock, title: inTitle(title) };
}

/** The price of something in a shop that has so many more of it than usual. */
export const shopPrice = (value: number, share: number, delta: number, more: number) =>
  Math.floor(value * Math.max(0.1, share - Math.min(1, Math.max(-5, more * delta))));

type Configs = ReadonlyMap<string, Config>;

/** What a shop has and asks for it. The shares are thousandths. */
function shopWith(
  { stocks, objs }: { stocks: Configs; objs: Configs },
  own: NonNullable<OpenedShop['own']>,
): Pick<ShopType, 'name' | 'sells' | 'general' | 'asks' | 'pays' | 'delta'> | null {
  const stock = stocks.get(own.stock);
  if (!stock) return null;
  const [asks, pays, delta] = [own.asks, own.pays, own.delta].map((n) => Number(n) / 1000);
  const sells = stock.lines
    .filter(([k]) => /^stock\d+$/.test(k))
    .map(([, v]) => v.split(','))
    .flatMap(([item = '', count, every]): Goods[] => {
      const obj = objs.get(item);
      const name = obj && get(obj, 'name');
      if (!name) return [];
      const price = Math.max(1, shopPrice(Number(get(obj, 'cost') ?? 1), asks!, 0, 0));
      return [{ item: name, price, count: Number(count), every: Number(every ?? 100) }];
    });
  const general = get(stock, 'allstock') === 'yes';
  return { name: inTitle(own.title), sells, general, asks: asks!, pays: pays!, delta: delta! };
}

/** A shop as a script opens it, whoever and wherever its keeper is. */
export function shopAsOpened(
  configs: { stocks: Configs; objs: Configs },
  own: NonNullable<OpenedShop['own']>,
): ShopType | null {
  const shop = shopWith(configs, own);
  return shop && { ...shop, keepers: [], option: '', answers: [], quests: [], spots: [] };
}

/** All shops that somebody can be asked to open. */
export function readShops(
  content: Content,
  spawns: readonly (Spot & { creature: Creature })[],
): ShopType[] {
  const configs = { stocks: content.configs('inv'), objs: content.configs('obj') };
  const all = new Map<string, ShopType>();
  for (const { creature, x, z, level } of spawns) {
    const { title, stock: key = '' } = shopOf(creature) ?? {};
    const { opens } = creature;
    if (!title || !configs.stocks.has(key) || !opens) continue;
    let shop = all.get(title);
    if (!shop) {
      const { own, option, answers, quests } = opens;
      const share = (value: string | undefined, name: string, usual: string) =>
        value ?? param(creature.config, name) ?? usual;
      const found = shopWith(configs, {
        ...{ stock: key, title },
        asks: share(own?.asks, 'shop_sell_multiplier', '100'),
        pays: share(own?.pays, 'shop_buy_multiplier', '60'),
        delta: share(own?.delta, 'shop_delta', '10'),
      });
      shop = { ...found!, keepers: [], spots: [], option, answers, quests };
      all.set(title, shop);
    }
    if (!shop.keepers.includes(creature.name)) shop.keepers.push(creature.name);
    shop.spots.push({ x, z, level });
  }
  return [...all.values()];
}
