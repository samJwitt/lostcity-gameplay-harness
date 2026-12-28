import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { Config, LoginKey } from '@harness/core';
import type { OpenAiOptions } from '@harness/model';
import { defaultLimits, limitsProblem, type Limits } from '@harness/protocol';
import { z } from 'zod';

const accountSchema = z.object({
  name: z.string(),
  /** Encrypted with a key from the system's keychain or keyring, if it has one. See Settings. */
  password: z.string(),
  /** The app made up this account, rather than the owner. */
  generated: z.boolean(),
  /** It has logged in at least once, so the name is ours. */
  confirmed: z.boolean(),
});

const schema = z.object({
  server: z.string().default(''),
  modelUrl: z.string().default(''),
  modelName: z.string().default(''),
  /** Encrypted like the passwords. */
  modelKey: z.string().default(''),
  /** By server address, for those that have their own. */
  loginKeys: z
    .record(z.string(), z.object({ modulus: z.string(), exponent: z.string() }))
    .default({}),
  /** Accounts by server address, then name. None is ever removed: the password exists only here. */
  accounts: z.record(z.string(), z.record(z.string(), accountSchema)).default({}),
  /** The account in use on each server, unless .env names one. */
  current: z.record(z.string(), z.string()).default({}),
  /** Only what the owner has changed, so that better values reach the others with an update. */
  limits: z.record(z.string(), z.number()).default({}),
  overlay: z.boolean().default(false),
});

export type StoredAccount = z.infer<typeof accountSchema>;

/** For a Linux without a keyring, such as in Docker. Only when asked for, as this protects nothing. */
export function keepPasswordsWithoutKeyring(): void {
  if (process.platform !== 'linux') return;
  safeStorage.setUsePlainTextEncryption(true);
  encrypts = false;
}

/** Whether what is saved is safe from others who can read the file. */
export let encrypts = true;

const noKeyring =
  process.platform === 'linux'
    ? ' Install a keyring, such as gnome-keyring, or start the app with --password-store=basic to save it unencrypted.'
    : '';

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

  /** What it takes to reach the model, or null without an address. */
  get model(): OpenAiOptions | null {
    const { config } = this;
    if (config.modelUrl) {
      return {
        baseUrl: config.modelUrl,
        model: config.modelName ?? '',
        apiKey: config.modelKey ?? '',
      };
    }
    const { modelUrl, modelName, modelKey } = this.#data;
    if (!modelUrl) return null;
    return {
      baseUrl: modelUrl,
      model: modelName,
      apiKey: modelKey && this.#decrypt(modelKey),
    };
  }

  setModel(url: string, name: string, key: string): void {
    this.#data.modelUrl = url;
    this.#data.modelName = name;
    this.#data.modelKey = key && this.#encrypt(key);
    this.#save();
  }

  loginKey(server: string): LoginKey | null {
    return this.config.server ? this.config.loginKey : (this.#data.loginKeys[server] ?? null);
  }

  setLoginKey(server: string, key: LoginKey | null): void {
    if (key) this.#data.loginKeys[server] = key;
    else delete this.#data.loginKeys[server];
    this.#save();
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

  set(change: { server?: string; limits?: Record<string, number>; overlay?: boolean }): void {
    this.#data = { ...this.#data, ...change };
    this.#save();
  }

  account(server: string): StoredAccount | null {
    const name = this.config.accountName ?? this.#data.current[server];
    return (name && this.#data.accounts[server]?.[name]) || null;
  }

  password(account: StoredAccount): string {
    return this.#decrypt(account.password);
  }

  #decrypt(saved: string): string {
    return safeStorage.decryptString(Buffer.from(saved, 'base64'));
  }

  #encrypt(secret: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error(
        `The system cannot encrypt the password now, so it was not saved.${noKeyring}`,
      );
    }
    return safeStorage.encryptString(secret).toString('base64');
  }

  setAccount(server: string, name: string, password: string, generated: boolean): void {
    const encrypted = this.#encrypt(password);
    this.#data.current[server] = name;
    (this.#data.accounts[server] ??= {})[name] = {
      name,
      password: encrypted,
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
