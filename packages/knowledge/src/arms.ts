import { get, type Content } from './content.ts';

const SEARCH = 'proc,has_entrana_restricted_items';

/** The names of all weapons and armour that may not be brought to Entrana. */
export function readArms(content: Pick<Content, 'files' | 'configs'>): Set<string> {
  const source = content.files('rs2').find(({ text }) => text.includes(`[${SEARCH}]`))?.text ?? '';
  const body = source.slice(source.indexOf(`[${SEARCH}]`)).split(/\n\[/)[0]!;
  const kinds = new Set([...body.matchAll(/inv_totalcat\(inv,\s*(\w+)\)/g)].map((m) => m[1]!));
  return new Set(
    [...content.configs('obj').values()].flatMap((c) => {
      const [name, category] = [get(c, 'name'), get(c, 'category')];
      return name && category && kinds.has(category) ? [name] : [];
    }),
  );
}
