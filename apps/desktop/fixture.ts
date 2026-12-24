/**
 * Turn a recording into a test fixture without names or times:
 * pnpm fixture <recording.jsonl> <fixture.jsonl>
 */
import { readFile, writeFile } from 'node:fs/promises';
import { cleanRecording } from '@harness/core';

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error('Usage: pnpm fixture <recording.jsonl> <fixture.jsonl>');
const names = [process.env['ACCOUNT_NAME'] ?? ''].filter(Boolean);
const lines = cleanRecording((await readFile(from, 'utf8')).split('\n'), names);
await writeFile(to, `${lines.join('\n')}\n`);
console.log(`${lines.length} entries written. Read the file before committing it.`);
