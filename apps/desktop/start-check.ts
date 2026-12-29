/**
 * Start the built app on its own, without a server or an account, and see whether it comes up:
 * `node start-check.ts [folder]`, or with the program itself for an app made by package.ts.
 * Bundling can go well and the bundle still not run.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Building the knowledge pack takes over two minutes on the machines of CI, and more on slow ones. */
const LONGEST_MS = 480_000;
/** For the guides to be read, once there is a knowledge pack. */
const AFTER_MS = 5_000;
const BAD = /threw an error|Uncaught|Unexpected error|Knowledge: /;

const out = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, 'dist'));
const isProgram = statSync(out).isFile();
const program = isProgram ? out : ((await import('electron')).default as unknown as string);
const data = mkdtempSync(path.join(tmpdir(), 'harness-start-'));
const args = [
  ...(isProgram ? [] : [path.join(out, 'main.js')]),
  `--user-data-dir=${data}`,
  // Never the owner's settings: the character may be playing already.
  `--config=${path.join(data, 'none.env')}`,
  '--remote-debugging-port=0',
  ...(process.env['CI'] ? ['--no-sandbox'] : []),
];
const app = spawn(program, args, {
  stdio: ['ignore', 'pipe', 'pipe'],
});
let said = '';
app.stdout.on('data', (text: Buffer) => (said += text.toString()));
app.stderr.on('data', (text: Buffer) => (said += text.toString()));

async function hasWindow(): Promise<boolean> {
  const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(said)?.[1];
  if (!port) return false;
  const pages = (await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((r) => r.json())
    .catch(() => [])) as { type: string; url: string }[];
  return pages.some((p) => p.type === 'page' && p.url.endsWith('/index.html'));
}

async function look(): Promise<string | null> {
  const end = Date.now() + LONGEST_MS;
  let [window, knowledge] = [false, false];
  while (Date.now() < end) {
    await sleep(500);
    if (BAD.test(said)) return 'It reported an error.';
    if (app.exitCode !== null) return `It quit with code ${app.exitCode}.`;
    window ||= await hasWindow();
    knowledge ||= existsSync(path.join(data, 'knowledge.sqlite'));
    if (!window || !knowledge) continue;
    await sleep(AFTER_MS);
    return BAD.test(said) ? 'It reported an error.' : null;
  }
  return window ? 'It has not built its knowledge pack.' : 'Its window has not come up.';
}

const problem = await look();
const gone = new Promise((resolve) => app.once('exit', resolve));
if (app.exitCode === null && app.kill('SIGKILL')) await gone;
rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(problem ? `THE APP DOES NOT START. ${problem}\n${said}` : 'The app starts.');
process.exitCode = problem ? 1 : 0;
