import { describe, expect, it, vi } from 'vitest';
import { OpenAiProvider, ModelError } from '../src/index.ts';
import { sseData } from '../src/sse.ts';

const encoder = new TextEncoder();

function streamOf(text: string, size = 7): ReadableStream<Uint8Array> {
  const bytes = encoder.encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, (at += size)));
    },
  });
}

const events = (...chunks: unknown[]) =>
  chunks.map((c) => `data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`).join('');

const delta = (d: object, finish: string | null = null) => ({
  choices: [{ index: 0, delta: d, finish_reason: finish }],
});

const callStream = events(
  delta({ role: 'assistant' }),
  delta({ reasoning_content: 'Hm.' }),
  delta({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'choose', arguments: '{' } }] }),
  delta({ tool_calls: [{ index: 0, function: { arguments: '"why":"café","option":1}' } }] }),
  { ...delta({}, 'tool_calls'), timings: { prompt_ms: 300, predicted_ms: 900 } },
  {
    choices: [],
    usage: {
      prompt_tokens: 5000,
      completion_tokens: 60,
      prompt_tokens_details: { cached_tokens: 4800 },
      completion_tokens_details: { reasoning_tokens: 12 },
      gufo: { queue_ms: 3 },
    },
  },
  '[DONE]',
);

function provider(...answers: (Response | Error)[]) {
  const mock = vi.fn<typeof fetch>(async () => {
    const next = answers.shift();
    if (!next) throw new Error('unexpected request');
    if (next instanceof Error) throw next;
    return next;
  });
  return {
    mock,
    gufo: new OpenAiProvider({ baseUrl: 'http://model.test/v1/', model: 'm', fetch: mock }),
  };
}

const reset = () =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
  });

const ask = { messages: [{ role: 'user' as const, content: 'Hi' }] };

describe('sseData', () => {
  it('handles split bytes, CRLF, comments and several data lines', async () => {
    const out: string[] = [];
    for await (const d of sseData(streamOf(': hi\r\ndata: é1\r\n\r\ndata: a\ndata: b\n\n', 1)))
      out.push(d);
    expect(out).toEqual(['é1', 'a\nb']);
  });
});

describe('OpenAiProvider', () => {
  it('puts a streamed tool call, thinking and usage together', async () => {
    const { gufo } = provider(new Response(streamOf(callStream)));
    const reply = await gufo.chat(ask);
    expect(reply).toMatchObject({
      content: '',
      thinking: 'Hm.',
      finishReason: 'tool_calls',
      toolCalls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'choose', arguments: '{"why":"café","option":1}' },
        },
      ],
      usage: {
        promptTokens: 5000,
        cachedTokens: 4800,
        completionTokens: 60,
        thinkingTokens: 12,
        queueMs: 3,
        promptMs: 300,
        generateMs: 900,
      },
    });
    expect(reply.firstTokenMs).toBeLessThanOrEqual(reply.totalMs);
  });

  it('sends the request rules from PLAN.md section 8.3', async () => {
    const { gufo, mock } = provider(new Response(streamOf(callStream)));
    await gufo.chat({ ...ask, tools: [], effort: 'none', thinkingBudget: 0 });
    const [url, init] = mock.mock.calls[0]!;
    expect(url).toBe('http://model.test/v1/chat/completions');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'm',
      reasoning_effort: 'none',
      reasoning_budget_tokens: 0,
      tool_choice: 'required',
      parallel_tool_calls: false,
      stream: true,
    });
  });

  it('leaves room for the reply beside the thinking', async () => {
    const { gufo, mock } = provider(new Response(streamOf(callStream)));
    await gufo.chat({ ...ask, maxTokens: 500, effort: 'medium', thinkingBudget: 600 });
    expect(JSON.parse(String(mock.mock.calls[0]?.[1]?.body))).toMatchObject({
      max_tokens: 1100,
      reasoning_budget_tokens: 600,
    });
  });

  it('finds the model name when none is set', async () => {
    const mock = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/models')
        ? Response.json({ data: [{ id: 'served' }] })
        : String(url).endsWith('/ready')
          ? Response.json({})
          : new Response(streamOf(callStream)),
    );
    await new OpenAiProvider({ baseUrl: 'http://model.test/v1', fetch: mock }).chat(ask);
    expect(JSON.parse(String(mock.mock.calls.at(-1)?.[1]?.body)).model).toBe('served');
  });

  const listing = (models: object[], ready = new Response('no', { status: 404 })) =>
    vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/models') ? Response.json({ data: models }) : ready.clone(),
    );

  it('knows the server and model that it was tuned for', async () => {
    const info = (models: object[], model?: string) =>
      new OpenAiProvider({
        baseUrl: 'http://model.test/v1',
        ...(model && { model }),
        fetch: listing(models),
      }).info();
    const flash = 'qwen3.8-flash-next';
    expect(await info([{ id: flash, owned_by: 'gufo' }])).toEqual({ model: flash, isTuned: true });
    expect(await info([{ id: flash }])).toEqual({ model: flash, isTuned: false });
    expect(await info([{ id: 'a' }, { id: 'b' }], 'b')).toMatchObject({ model: 'b' });
    await expect(info([{ id: 'a' }, { id: 'b' }], 'c')).rejects.toThrow('It has: a, b');
  });

  it('waits for a server that is still loading', async () => {
    const fetch = listing([{ id: 'a' }], new Response('loading', { status: 503 }));
    const server = new OpenAiProvider({ baseUrl: 'http://model.test/v1', fetch });
    await expect(server.info()).rejects.toMatchObject({ kind: 'loading' });
  });

  it('leaves out for good what the server refuses, and nothing else', async () => {
    const no = (what: string) => new Response(`Unknown parameter: '${what}'`, { status: 400 });
    const good = () => new Response(streamOf(callStream));
    const t = provider(no('reasoning_budget_tokens'), no('stream_options'), good(), good());
    const request = { ...ask, effort: 'medium' as const, thinkingBudget: 600, maxTokens: 100 };
    await t.gufo.chat(request);
    await t.gufo.chat(request);
    expect(t.mock).toHaveBeenCalledTimes(4);
    const sent = JSON.parse(String(t.mock.mock.calls.at(-1)?.[1]?.body)) as object;
    expect(sent).toMatchObject({ reasoning_effort: 'medium', max_tokens: 700 });
    expect(sent).not.toHaveProperty('reasoning_budget_tokens');
    expect(sent).not.toHaveProperty('stream_options');
    const other = provider(no('messages'));
    await expect(other.gufo.chat(request)).rejects.toMatchObject({ kind: 'rejected' });
  });

  it('sends the key, if there is one', async () => {
    const mock = vi.fn<typeof fetch>(async () => new Response(streamOf(callStream)));
    const options = { baseUrl: 'http://model.test/v1', model: 'm', fetch: mock };
    await new OpenAiProvider({ ...options, apiKey: 'secret' }).chat(ask);
    await new OpenAiProvider({ ...options, apiKey: '' }).chat(ask);
    const [first, second] = mock.mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(first?.get('authorization')).toBe('Bearer secret');
    expect(first?.get('content-type')).toBe('application/json');
    expect(second?.has('authorization')).toBe(false);
  });

  it('reads replies of servers that do things a little differently', async () => {
    const text = events(
      delta({ reasoning: 'Hm.' }),
      delta({ tool_calls: [{ id: 'c', function: { name: 'choose', arguments: '{}' } }] }, 'stop'),
    );
    const reply = await provider(new Response(streamOf(text))).gufo.chat(ask);
    expect(reply).toMatchObject({ thinking: 'Hm.', finishReason: 'stop' });
    expect(reply.toolCalls[0]?.function.name).toBe('choose');
  });

  it('retries a reset connection once', async () => {
    const once = provider(reset(), new Response(streamOf(callStream)));
    expect((await once.gufo.chat(ask)).toolCalls).toHaveLength(1);
    const twice = provider(reset(), reset());
    await expect(twice.gufo.chat(ask)).rejects.toMatchObject({ kind: 'unreachable' });
    expect(twice.mock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [503, 'loading', { 'retry-after': '5' }, 5000],
    [429, 'busy', {}, null],
    [400, 'rejected', {}, null],
  ])('reports status %i as %s', async (status, kind, headers, retryAfterMs) => {
    const { gufo, mock } = provider(new Response('no', { status, headers: new Headers(headers) }));
    await expect(gufo.chat(ask)).rejects.toMatchObject({ kind, retryAfterMs });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('reports a cut-off or failed stream', async () => {
    const cut = provider(new Response(streamOf(events(delta({ content: 'Hel' })))));
    await expect(cut.gufo.chat(ask)).rejects.toMatchObject({ kind: 'broken' });
    const failed = provider(new Response(streamOf(events({ error: { message: 'device lost' } }))));
    await expect(failed.gufo.chat(ask)).rejects.toThrow('device lost');
  });

  it('gives up after the time limit, but passes on a cancel', async () => {
    const hang: typeof fetch = (_, init) =>
      new Promise((_resolve, reject) =>
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)),
      );
    const gufo = new OpenAiProvider({ baseUrl: 'http://model.test/v1', model: 'm', fetch: hang });
    await expect(gufo.chat(ask, { timeoutMs: 10 })).rejects.toMatchObject({ kind: 'timeout' });
    const cancel = new AbortController();
    const pending = gufo.chat(ask, { signal: cancel.signal });
    cancel.abort();
    await expect(pending).rejects.not.toBeInstanceOf(ModelError);
  });
});
