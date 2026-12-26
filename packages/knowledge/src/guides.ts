import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { guideSchema, type Guide } from '@harness/protocol';
import { parse } from 'yaml';

type Fields = Record<string, unknown>;

/** What both conditions ask for. */
const both = (a: Fields, b: Fields): Fields => {
  const all: Fields = { ...a };
  for (const [field, value] of Object.entries(b)) {
    const had = all[field];
    if (Array.isArray(had) && Array.isArray(value)) all[field] = [...new Set([...value, ...had])];
    else if (field === 'has' && had) all[field] = { ...(had as Fields), ...(value as Fields) };
    else all[field] = value;
  }
  return all;
};

/**
 * Steps that several quests have in common are in a file of their own. Where a guide says
 * `{ part: <name>, when: … }` they are put in, each with these conditions besides its own.
 */
function withParts(raw: unknown, part: (name: string) => string): unknown {
  const guide = raw as { steps?: unknown } | null;
  if (!Array.isArray(guide?.steps)) return raw;
  const steps = (guide.steps as Fields[]).flatMap((step) => {
    if (typeof step?.part !== 'string') return [step];
    const common = parse(part(step.part)) as Fields[];
    return common.map((s) => ({ ...s, when: both((s.when ?? {}) as Fields, step.when as Fields) }));
  });
  return { ...guide, steps };
}

/** Read one guide. Says in its error what is wrong with it. */
export function parseGuide(
  text: string,
  file: string,
  part = (name: string): string => {
    throw new Error(`${file}: there is no part ${name}.`);
  },
): Guide {
  const parsed = guideSchema.safeParse(withParts(parse(text), part));
  if (!parsed.success) {
    const { path: at, message } = parsed.error.issues[0]!;
    throw new Error(`${file}: ${at.join('.')}: ${message}`);
  }
  if (`${parsed.data.id}.yaml` !== path.basename(file)) {
    throw new Error(`${file}: is about ${parsed.data.id}, so its name should be too.`);
  }
  return parsed.data;
}

/** All guides in a folder. What several of them share is in its folder `parts`. */
export function readGuides(folder: string): Guide[] {
  const read = (file: string) => readFileSync(path.join(folder, file), 'utf8');
  return readdirSync(folder)
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .map((file) => parseGuide(read(file), file, (name) => read(`parts/${name}.yaml`)));
}
