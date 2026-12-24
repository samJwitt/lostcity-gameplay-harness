import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { cleanName } from './new-account.ts';

/** What the owner has set in .env. These win over anything entered in the app. */
export interface Config {
  server: string | null;
  modelUrl: string | null;
  accountName: string | null;
}

export function readConfig(file: string): Config {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const values = parseEnv(text);
  const name = values['ACCOUNT_NAME']?.trim() || null;
  const clean = name && cleanName(name);
  if (name && !clean) {
    throw new Error('ACCOUNT_NAME in .env must have 1 to 12 letters, digits or spaces.');
  }
  return {
    server: values['GAME_SERVER_URL']?.trim() || null,
    modelUrl: values['MODEL_BASE_URL']?.trim().replace(/\/+$/, '') || null,
    accountName: clean || null,
  };
}
