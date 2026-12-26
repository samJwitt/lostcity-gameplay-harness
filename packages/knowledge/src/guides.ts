import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { guideSchema, type Guide } from '@harness/protocol';
import { parse } from 'yaml';

/** Read one guide. Says in its error what is wrong with it. */
export function parseGuide(text: string, file: string): Guide {
  const parsed = guideSchema.safeParse(parse(text));
  if (!parsed.success) {
    const { path: at, message } = parsed.error.issues[0]!;
    throw new Error(`${file}: ${at.join('.')}: ${message}`);
  }
  if (`${parsed.data.id}.yaml` !== path.basename(file)) {
    throw new Error(`${file}: is about ${parsed.data.id}, so its name should be too.`);
  }
  return parsed.data;
}

/** All guides in a folder. */
export const readGuides = (folder: string): Guide[] =>
  readdirSync(folder)
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .map((file) => parseGuide(readFileSync(path.join(folder, file), 'utf8'), file));
