import { col, get, parseConfigs, type Config, type Content } from './content.ts';

export interface Prayer {
  /** As the game writes it when the level is too low. The tab only has pictures. */
  name: string;
  level: number;
  /** What the scripts call the button for it, such as `prayer:prayer_thickskin`, and its number. */
  button: string;
  component: number;
  /** The variable that is 1 while it is on: its name in the scripts, and its number. */
  key: string;
  variable: number;
  /** What it does, as the tab says: "Increases your defence by 5%". */
  does: string;
  /** How fast it uses up the points: one of them in 60 ticks for each 1, without holy things worn. */
  drain: number;
  /** The names of those that go off when it is turned on. */
  excludes: string[];
}

/** What the tab says about each prayer, by the level that it takes. No two take the same. */
function readTexts(parts: Config[]): Map<number, string> {
  const texts = parts.map((part) => get(part, 'text')).filter((text) => text !== undefined);
  return new Map(
    texts.flatMap((text, i) => {
      const level = /^Level (\d+)\b/.exec(text)?.[1];
      return level ? [[Number(level), (texts[i + 1] ?? '').replaceAll('\\n', ' ')] as const] : [];
    }),
  );
}

const NO_ROW: Config = { name: '', file: '', lines: [] };

/** All prayers, in the order of the tab. */
export function readPrayers(content: Content): Prayer[] {
  const tab = content.files('if').find(({ file }) => file.endsWith('/prayer.if'));
  const numbersOf = (kind: string) =>
    new Map([...content.pack(kind)].map(([id, name]) => [name, id] as const));
  const [components, variables] = [numbersOf('interface'), numbersOf('varp')];
  const rows = new Map(
    [...content.configs('dbrow').values()].map((row) => [col(row, 'prayer')?.slice(1) ?? '', row]),
  );
  const parts = parseConfigs(tab?.text ?? '', 'prayer.if');
  const texts = readTexts(parts);
  const drains = new Map(
    (content.configs('enum').get('prayer_drain_effects')?.lines ?? [])
      .filter(([key]) => key === 'val')
      .map(([, value]) => value.split(',') as [string, string]),
  );
  /** By what the scripts call it, such as `^prayer_thickskin`. */
  const nameOf = (called: string) => col(rows.get(called.slice(1)) ?? NO_ROW, 'name');
  return parts.flatMap((part) => {
    const row = rows.get(part.name);
    const key = /^pushvar,(\w+)/.exec(get(part, 'script1op1') ?? '')?.[1];
    const button = `prayer:${part.name}`;
    const [component, variable] = [components.get(button), variables.get(key ?? '')];
    if (!row || !key || component === undefined || variable === undefined) return [];
    const [name, level] = [col(row, 'name') ?? '', Number(col(row, 'level'))];
    const excludes = row.lines
      .filter(([k, v]) => k === 'data' && v.startsWith('prayer_deactivate,'))
      .flatMap(([, v]) => nameOf(v.slice(v.indexOf(',') + 1)) ?? []);
    return {
      ...{ name, level, button, component, key, variable, excludes },
      does: texts.get(level) ?? '',
      drain: Number(drains.get(col(row, 'prayer')!) ?? 0),
    };
  });
}
