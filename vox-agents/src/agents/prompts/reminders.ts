/**
 * @module agents/prompts/reminders
 *
 * The single place that owns how a mid-run reminder is attached to a conversation. Three sites inject
 * one: the empty-response rescue (`VoxAgent.prepareStep`, which rewrites the message list), the
 * closing reminder (`executeAgentStep` in agents/runtime/vox-execute.ts, which runs after the step's executable
 * tools are resolved and carries both the narrowed-tool policy and the finalize nudge), and the
 * compaction reminder (`executeAgent`, once per run with files on). All must follow the same "never
 * repeat the reminder that is already last" policy, so it lives here rather than being restated at
 * each site.
 */

import type { ModelMessage } from "ai";

/**
 * Returns the conversation with `reminder` added as a user message. A missing reminder, or one
 * already sitting in that place, leaves the list untouched, because restating an instruction the model has
 * not yet had a chance to act on only spends tokens.
 *
 * The reminder goes last, except when the conversation closes with system messages, such as the
 * hint a live envoy ends its prompt with. Anthropic accepts a system message after the first user
 * message only right before an assistant message or at the end, so a user message after that hint
 * fails the whole request ("role 'system' must precede an 'assistant' message or end the array").
 * The reminder then goes right before the closing system messages, which stay last.
 *
 * Never mutates the input. The step loop keeps its own `messages` and adopts a step's version only
 * once that step succeeds, so appending in place would leak the reminder into the run's history even
 * when the model call throws.
 */
export function appendReminder(messages: ModelMessage[], reminder: string | undefined): ModelMessage[] {
  if (!reminder) return messages;
  const at = closingSystemStart(messages);
  if (messages[at - 1]?.content === reminder) return messages;
  return [...messages.slice(0, at), { role: 'user', content: reminder }, ...messages.slice(at)];
}

/**
 * Index of the first message in the run of system messages that closes the conversation, or the
 * list length when there is none. A list of only system messages is a leading block, not a closing
 * run, so it also gives the list length.
 */
function closingSystemStart(messages: ModelMessage[]): number {
  let at = messages.length;
  while (at > 0 && messages[at - 1].role === 'system') at--;
  return at === 0 ? messages.length : at;
}
