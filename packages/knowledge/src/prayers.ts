import { get, parseConfigs, type Content } from './content.ts';
import { col } from './facts.ts';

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
}

/** All prayers, in the order of the tab. */
export function readPrayers(content: Content): Prayer[] {
  const tab = content.files('if').find(({ file }) => file.endsWith('/prayer.if'));
  const numbersOf = (kind: string) =>
    new Map([...content.pack(kind)].map(([id, name]) => [name, id] as const));
  const [components, variables] = [numbersOf('interface'), numbersOf('varp')];
  const rows = new Map(
    [...content.configs('dbrow').values()].map((row) => [col(row, 'prayer')?.slice(1) ?? '', row]),
  );
  return parseConfigs(tab?.text ?? '', 'prayer.if').flatMap((part) => {
    const row = rows.get(part.name);
    const key = /^pushvar,(\w+)/.exec(get(part, 'script1op1') ?? '')?.[1];
    const button = `prayer:${part.name}`;
    const [component, variable] = [components.get(button), variables.get(key ?? '')];
    if (!row || !key || component === undefined || variable === undefined) return [];
    const [name, level] = [col(row, 'name') ?? '', Number(col(row, 'level'))];
    return { name, level, button, component, key, variable };
  });
}
