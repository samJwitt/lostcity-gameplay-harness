import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Limits } from '@harness/protocol';

const DAY_MS = 24 * 3_600_000;
/** Long enough to judge the longest test, which takes 14 days. A year would be 100 MB. */
const KEEP_BEATS_DAYS = 60;

/** The day of a moment, by this computer's clock. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const names = (dir: string) => readdir(dir).catch(() => [] as string[]);

/** Remove what is named after a day past the limit. Anything not named like one is left alone. */
async function removeOldDays(dir: string, pattern: RegExp, oldest: string): Promise<void> {
  for (const name of await names(dir)) {
    if (pattern.test(name) && name.slice(0, 10) < oldest) {
      await rm(path.join(dir, name), { recursive: true });
    }
  }
}

/** Only written anew when a day's worth of it is too old. It grows by a line a minute. */
async function shortenHeartbeat(file: string, now: number): Promise<void> {
  const text = await readFile(file, 'utf8').catch(() => '');
  const lines = text.split('\n').filter(Boolean);
  const oldest = now - KEEP_BEATS_DAYS * DAY_MS;
  const first = lines.findIndex((line) => Number(/"at":(\d+)/.exec(line)?.[1]) >= oldest);
  const old = first < 0 ? lines.length : first;
  if (old < 1440) return;
  await writeFile(
    `${file}.new`,
    lines
      .slice(old)
      .map((line) => `${line}\n`)
      .join(''),
  );
  await rename(`${file}.new`, file);
}

/**
 * Remove the files that are past their limits, for every server that was ever played on. The
 * databases stay: they only lose the details of old decisions, see Store.prune.
 */
export async function cleanRecords(
  servers: string,
  limits: Pick<Limits, 'keepScreenshotDays' | 'keepRecordingDays'>,
  now = Date.now(),
): Promise<void> {
  for (const server of await names(servers)) {
    const dir = path.join(servers, server);
    await removeOldDays(
      path.join(dir, 'screenshots'),
      /^\d{4}-\d\d-\d\d$/,
      localDay(now - limits.keepScreenshotDays * DAY_MS),
    );
    await removeOldDays(
      path.join(dir, 'recordings'),
      /^\d{4}-\d\d-\d\d\.jsonl$/,
      new Date(now - limits.keepRecordingDays * DAY_MS).toISOString().slice(0, 10),
    );
    await shortenHeartbeat(path.join(dir, 'heartbeat.jsonl'), now);
  }
}
