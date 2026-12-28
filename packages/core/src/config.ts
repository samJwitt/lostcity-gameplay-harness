import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { cleanName } from './new-account.ts';

/** What the owner has set in .env. These win over anything entered in the app. */
export interface Config {
  server: string | null;
  modelUrl: string | null;
  accountName: string | null;
  /** Null for the first model that the server lists. */
  modelName: string | null;
  modelKey: string | null;
  /** The game server's own login key. Null for the one that the client comes with. */
  loginKey: LoginKey | null;
}

/** The public key that the game client encrypts logins with, as two decimal numbers. */
export interface LoginKey {
  modulus: string;
  exponent: string;
}

/** Null for no key. Throws if it is not one. */
export function readLoginKey(modulus: string, exponent: string): LoginKey | null {
  const key = { modulus: modulus.trim(), exponent: exponent.trim() };
  if (!key.modulus && !key.exponent) return null;
  if (!/^\d{60,700}$/.test(key.modulus) || !/^\d{1,700}$/.test(key.exponent)) {
    throw new Error('A login key is two whole numbers: the modulus and the exponent.');
  }
  return key;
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
    modelName: values['MODEL_NAME']?.trim() || null,
    modelKey: values['MODEL_API_KEY']?.trim() || null,
    loginKey: readLoginKey(values['LOGIN_RSAN'] ?? '', values['LOGIN_RSAE'] ?? ''),
  };
}
