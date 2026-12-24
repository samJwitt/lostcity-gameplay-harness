import type { FunctionTool } from '@harness/protocol';
import type { ModelProvider } from './provider.ts';

const tool: FunctionTool = {
  type: 'function',
  function: {
    name: 'choose_name',
    description: 'Choose the name of your character.',
    strict: true,
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', maxLength: 12 } },
      required: ['name'],
      additionalProperties: false,
    },
  },
};

/** Let the model name its own character. The caller must check the answer. */
export async function suggestName(provider: ModelProvider): Promise<string> {
  const reply = await provider.chat(
    {
      messages: [
        {
          role: 'user',
          content:
            'You are about to start playing RuneScape (the 2004 version) on a private server, as your own character. Choose its name: 4 to 12 characters, only letters, digits and spaces. Make it original and friendly, not a common word, and not the name of a real person or brand.',
        },
      ],
      tools: [tool],
      effort: 'none',
      maxTokens: 60,
    },
    { timeoutMs: 20_000 },
  );
  const args = JSON.parse(reply.toolCalls[0]?.function.arguments ?? '{}') as { name?: unknown };
  return String(args.name ?? '');
}
