import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/index.ts';

async function config(text: string) {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'harness-config-')), '.env');
  await writeFile(file, text);
  return readConfig(file);
}

describe('readConfig', () => {
  it('reads the addresses and the account name', async () => {
    const text =
      'GAME_SERVER_URL=http://s:8888\nMODEL_BASE_URL=http://m:8080/v1/\nACCOUNT_NAME=MyBot\n';
    expect(await config(text)).toEqual({
      server: 'http://s:8888',
      modelUrl: 'http://m:8080/v1',
      accountName: 'mybot',
    });
  });

  it('leaves out what is missing or empty', async () => {
    const nothing = { server: null, modelUrl: null, accountName: null };
    expect(readConfig('/no/such/file')).toEqual(nothing);
    expect(await config('# only a comment\nACCOUNT_NAME=\n')).toEqual(nothing);
  });

  it('refuses a name the game cannot use', async () => {
    await expect(config('ACCOUNT_NAME=much too long name')).rejects.toThrow('ACCOUNT_NAME');
  });
});
