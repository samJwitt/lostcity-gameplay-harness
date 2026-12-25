import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { Config } from '@harness/core';
import { defaultLimits, limitsProblem, type Limits } from '@harness/protocol';
import { z } from 'zod';

const accountSchema = z.object({
  name: z.string(),
  /** Encrypted with a key that macOS keeps in the user's keychain. */
  password: z.string(),
  /** The app made up this account, rather than the owner. */
  generated: z.boolean(),
  /** It has logged in at least once, so the name is ours. */
  confirmed: z.boolean(),
});

const schema = z.object({
  server: z.string().default(''),
  modelUrl: z.string().default(''),
  /** Accounts by server address, then name. None is ever removed: the password exists only here. */
  accounts: z.record(z.string(), z.record(z.string(), accountSchema)).default({}),
  /** The account in use on each server, unless .env names one. */
  current: z.record(z.string(), z.string()).default({}),
  /** Only what the owner has changed, so that better values reach the others with an update. */
  limits: z.record(z.string(), z.number()).default({}),
  overlay: z.boolean().default(false),
});

export type StoredAccount = z.infer<typeof accountSchema>;

export class Settings {
  readonly #file: string;
  #data: z.infer<typeof schema>;

  readonly config: Config;

  constructor(dir: string, config: Config) {
    this.config = config;
    this.#file = path.join(dir, 'settings.json');
    let raw: unknown = {};
    try {
      raw = JSON.parse(readFileSync(this.#file, 'utf8'));
    } catch (error) {
      // A missing file is normal. A damaged one must not be silently replaced.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.#data = schema.parse(raw);
  }

  get server() {
    return this.config.server ?? this.#data.server;
  }

  get modelUrl() {
    return this.config.modelUrl ?? this.#data.modelUrl;
  }

  get limits(): Limits {
    const known = Object.entries(this.#data.limits).filter(([name]) => name in defaultLimits);
    const all = { ...defaultLimits, ...Object.fromEntries(known) };
    return limitsProblem(all) ? defaultLimits : all;
  }

  setLimits(limits: Limits): void {
    const names = Object.keys(defaultLimits) as (keyof Limits)[];
    const changed = names.filter((name) => limits[name] !== defaultLimits[name]);
    this.set({ limits: Object.fromEntries(changed.map((name) => [name, limits[name]])) });
  }

  get overlay() {
    return this.#data.overlay;
  }

  set(change: {
    server?: string;
    modelUrl?: string;
    limits?: Record<string, number>;
    overlay?: boolean;
  }): void {
    this.#data = { ...this.#data, ...change };
    this.#save();
  }

  account(server: string): StoredAccount | null {
    const name = this.config.accountName ?? this.#data.current[server];
    return (name && this.#data.accounts[server]?.[name]) || null;
  }

  password(account: StoredAccount): string {
    return safeStorage.decryptString(Buffer.from(account.password, 'base64'));
  }

  setAccount(server: string, name: string, password: string, generated: boolean): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('macOS cannot encrypt the password now, so it was not saved.');
    }
    this.#data.current[server] = name;
    (this.#data.accounts[server] ??= {})[name] = {
      name,
      password: safeStorage.encryptString(password).toString('base64'),
      generated,
      confirmed: false,
    };
    this.#save();
  }

  confirmAccount(server: string): void {
    const account = this.account(server);
    if (!account || account.confirmed) return;
    account.confirmed = true;
    this.#save();
  }

  #save(): void {
    mkdirSync(path.dirname(this.#file), { recursive: true });
    writeFileSync(`${this.#file}.new`, JSON.stringify(this.#data, null, 2), { mode: 0o600 });
    renameSync(`${this.#file}.new`, this.#file);
  }
}
