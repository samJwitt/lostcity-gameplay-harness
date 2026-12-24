import type { ChatReply, Message, ToolCall } from '@harness/model';
import { SYSTEM_PROMPT } from './describe.ts';

/**
 * One conversation with the model. Only ever added to, because a change to anything earlier
 * makes the model server read all of it again.
 */
export class Conversation {
  readonly messages: Message[] = [{ role: 'system', content: SYSTEM_PROMPT }];
  /** A call that has had no answer yet. */
  #open: string | null = null;
  #said: string[] = [];

  /** Tell the model something: as the answer to its last call, if that has none yet. */
  tell(text: string): void {
    this.#said.push(text);
    if (this.#open !== null) {
      this.messages.push({ role: 'tool', tool_call_id: this.#open, content: text });
      this.#open = null;
      return;
    }
    const last = this.messages.at(-1)!;
    // Nothing has been sent since the last message, so it can still be added to.
    if (this.#said.length > 1 && last.role !== 'system' && typeof last.content === 'string') {
      last.content += `\n\n${text}`;
    } else {
      this.messages.push({ role: 'user', content: text });
    }
  }

  /** What the model has been told since its last reply. */
  get news(): string {
    return this.#said.join('\n\n');
  }

  replied(reply: ChatReply, call: ToolCall): void {
    this.messages.push({ role: 'assistant', content: reply.content || null, tool_calls: [call] });
    this.#open = call.id;
    this.#said = [];
  }
}
