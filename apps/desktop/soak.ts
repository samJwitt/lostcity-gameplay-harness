/** Judge the unattended test of milestone M1: pnpm soak:report [minutes, 30 by default] */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { soakReport, type Beat } from '@harness/core';

const settings =
  process.platform === 'darwin'
    ? path.join(homedir(), 'Library/Application Support')
    : (process.env['XDG_CONFIG_HOME'] ?? path.join(homedir(), '.config'));
const servers = path.join(settings, 'qwen-game-harness/servers');
const needed = Number(process.argv[2] ?? 30);
const files = (existsSync(servers) ? readdirSync(servers) : [])
  .map((name) => path.join(servers, name, 'heartbeat.jsonl'))
  .filter((file) => existsSync(file));
if (files.length === 0) console.log('No records yet. Run the app first.');

for (const file of files) {
  const beats = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Beat);
  const r = soakReport(beats, needed);
  console.log(`${file}
Longest run with the window closed and the screen locked: ${Math.floor(r.minutes / 60)} h ${r.minutes % 60} min${r.from ? `, from ${new Date(r.from).toLocaleString()}` : ''}
Lowest loop rate ${r.lowestLoopHz ?? '–'} Hz, lowest draw rate ${r.lowestDrawHz ?? '–'} Hz
${r.passed ? 'PASSED' : `Not passed yet: needs ${needed} minutes above 45 Hz`}`);
}
