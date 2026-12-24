/** Measure what a screenshot costs, by size: pnpm bench:image */
import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { GufoProvider } from '../gufo.ts';

const url = process.env['MODEL_BASE_URL'];
if (!url) throw new Error('Set MODEL_BASE_URL in .env');

/** A PNG of coloured blocks that differ on every run, so no result comes from a cache. */
function png(width: number, height: number): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const colours = randomBytes(64 * 64 * 3);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const block = (((y >> 5) % 64) * 64 + ((x >> 5) % 64)) * 3;
      colours.copy(rows, y * (width * 3 + 1) + 1 + x * 3, block, block + 3);
    }
  }
  const file = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${file.toString('base64')}`;
}

const provider = new GufoProvider({ baseUrl: url });
await provider.ready();
for (const [label, width, height] of [
  ['game canvas', 765, 503],
  ['whole desktop', 2560, 1440],
] as const) {
  const times: number[] = [];
  let tokens = 0;
  for (let i = 0; i < 3; i++) {
    const reply = await provider.chat(
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: png(width, height) } },
              { type: 'text', text: 'Name the main colour in one word.' },
            ],
          },
        ],
        effort: 'none',
        maxTokens: 10,
      },
      { timeoutMs: 120_000 },
    );
    times.push(reply.totalMs / 1000);
    tokens = reply.usage.promptTokens;
  }
  console.log(
    `${label} ${width}x${height}: ${tokens} tokens, ${times.map((t) => t.toFixed(1)).join(' / ')} s`,
  );
}
