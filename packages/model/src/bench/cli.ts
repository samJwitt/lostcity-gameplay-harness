/** Measure decision speed: pnpm bench:model [--mode fast,default,xhigh,budget,clock] [--url …] */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { GufoProvider } from '../gufo.ts';
import { failedTargets, runMode, summarise, type DecisionSet, type Mode } from './run.ts';

const modes: Record<string, Mode> = {
  fast: { name: 'Operator: thinking off', request: { effort: 'none', maxTokens: 1000 } },
  default: { name: "Thinking on: server's default effort", request: { maxTokens: 16000 } },
  xhigh: {
    name: 'Thinking on: xhigh effort',
    request: { effort: 'xhigh', maxTokens: 16000 },
  },
  budget: {
    name: 'Thinking on: at most 1,024 thinking tokens',
    request: { thinkingBudget: 1024, maxTokens: 3000 },
  },
  clock: {
    name: 'Thinking off, clock in the system prompt',
    request: { effort: 'none', maxTokens: 1000 },
    clock: true,
  },
};

const root = new URL('../../../../', import.meta.url);
const { values } = parseArgs({
  options: {
    url: { type: 'string', default: process.env['MODEL_BASE_URL'] ?? '' },
    mode: { type: 'string', default: 'fast,default' },
    limit: { type: 'string', default: '1000' },
    set: { type: 'string', default: new URL('fixtures/decisions/operator.json', root).pathname },
  },
});
const chosen = values.mode.split(',').map((key) => {
  const mode = modes[key];
  if (!mode) throw new Error(`Unknown mode "${key}". Use: ${Object.keys(modes).join(', ')}`);
  return { key, mode };
});
if (!values.url) throw new Error('Set MODEL_BASE_URL in .env, or pass --url http://host:8080/v1');

const set = JSON.parse(await readFile(values.set, 'utf8')) as DecisionSet;
set.decisions = set.decisions.slice(0, Number(values.limit));
const provider = new GufoProvider({ baseUrl: values.url });
const model = await provider.ready();
const runId = randomUUID().slice(0, 8);
const seconds = (ms: number | null) => (ms === null ? '-' : (ms / 1000).toFixed(2));
const percent = (share: number) => `${(share * 100).toFixed(0)}%`;
const results: Record<string, unknown> = {};

console.log(`Model ${model}, ${set.decisions.length} decisions, run ${runId}`);
for (const { key, mode } of chosen) {
  console.log(`\n## ${mode.name}\n`);
  console.log(' #  total  first  prompt  cached    out  think  ok  reply');
  const turns = await runMode(provider, set, mode, `${runId}-${key}`, (t, i) => {
    const mark = t.acceptable ? 'yes' : t.valid ? 'odd' : 'NO';
    const cells = [
      String(i + 1).padStart(2),
      seconds(t.ms).padStart(6),
      seconds(t.firstTokenMs).padStart(6),
      String(t.promptTokens).padStart(7),
      String(t.cachedTokens).padStart(7),
      String(t.outputTokens).padStart(6),
      String(t.thinkingTokens).padStart(6),
      mark.padStart(3),
    ];
    console.log(`${cells.join(' ')}  ${t.id}: ${t.outcome.slice(0, 150)}`);
  });
  const s = summarise(turns);
  console.log(`
Delay        median ${seconds(s.medianMs)} s, 95th percentile ${seconds(s.p95Ms)} s, longest ${seconds(s.maxMs)} s
Valid calls  ${percent(s.validShare)}; sensible choices ${percent(s.acceptableShare)}
Cache        ${s.laterTurnsWithCacheHit} of ${s.laterTurns} later turns hit; ${percent(s.laterCachedShare)} of their prompt tokens reused
Output       ${s.meanOutputTokens.toFixed(0)} tokens a turn, ${s.meanThinkingTokens.toFixed(0)} of them thinking, at ${s.generatedPerSecond.toFixed(0)} tokens per second`);
  if (key === 'fast') {
    const failed = failedTargets(s);
    console.log(
      failed.length ? `M0 targets   FAILED: ${failed.join('; ')}` : 'M0 targets   all met',
    );
    if (failed.length) process.exitCode = 1;
  }
  results[key] = { mode, summary: s, turns };
}

await mkdir(new URL('results/', root), { recursive: true });
const file = new URL(`results/model-${runId}.json`, root);
await writeFile(file, JSON.stringify({ model, runId, date: new Date(), results }, null, 2));
console.log(`\nSaved ${file.pathname}`);
