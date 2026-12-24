import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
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
  /** One account per server address. */
  accounts: z.record(z.string(), accountSchema).default({}),
});

export type StoredAccount = z.infer<typeof accountSchema>;

export class Settings {
  readonly #file: string;
  #data: z.infer<typeof schema>;

  constructor(dir: string) {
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
    return this.#data.server;
  }

  get modelUrl() {
    return this.#data.modelUrl;
  }

  set(change: { server?: string; modelUrl?: string }): void {
    this.#data = { ...this.#data, ...change };
    this.#save();
  }

  account(server: string): StoredAccount | null {
    return this.#data.accounts[server] ?? null;
  }

  password(account: StoredAccount): string {
    return safeStorage.decryptString(Buffer.from(account.password, 'base64'));
  }

  setAccount(server: string, name: string, password: string, generated: boolean): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('macOS cannot encrypt the password now, so it was not saved.');
    }
    this.#data.accounts[server] = {
      name,
      password: safeStorage.encryptString(password).toString('base64'),
      generated,
      confirmed: false,
    };
    this.#save();
  }

  confirmAccount(server: string): void {
    const account = this.#data.accounts[server];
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
