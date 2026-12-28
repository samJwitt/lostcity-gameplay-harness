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
      ...{ modelName: null, modelKey: null, loginKey: null },
    });
  });

  it('reads what only some servers need', async () => {
    const modulus = '7'.repeat(154);
    const text = `MODEL_NAME=qwen3\nMODEL_API_KEY="k#1"\nLOGIN_RSAN=${modulus}\nLOGIN_RSAE=65537\n`;
    expect(await config(text)).toMatchObject({
      modelName: 'qwen3',
      modelKey: 'k#1',
      loginKey: { modulus, exponent: '65537' },
    });
    await expect(config(`LOGIN_RSAN=${modulus}\n`)).rejects.toThrow('login key');
    await expect(config('LOGIN_RSAN=" onload="x\nLOGIN_RSAE=3\n')).rejects.toThrow('login key');
  });

  it('leaves out what is missing or empty', async () => {
    const nothing = {
      ...{ server: null, modelUrl: null, accountName: null },
      ...{ modelName: null, modelKey: null, loginKey: null },
    };
    expect(readConfig('/no/such/file')).toEqual(nothing);
    expect(await config('# only a comment\nACCOUNT_NAME=\n')).toEqual(nothing);
  });

  it('refuses a name the game cannot use', async () => {
    await expect(config('ACCOUNT_NAME=much too long name')).rejects.toThrow('ACCOUNT_NAME');
  });
});
