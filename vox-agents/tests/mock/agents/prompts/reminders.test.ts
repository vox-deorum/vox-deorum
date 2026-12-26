import { describe, it, expect } from 'vitest';
import type { ModelMessage } from 'ai';
import { appendReminder } from '../../../../src/agents/prompts/reminders.js';

const reminder = 'Finish with one tool call.';

/** The roles of a message list, in order. */
function roles(messages: ModelMessage[]): string[] {
  return messages.map(message => message.role);
}

describe('appendReminder', () => {
  it('should append the reminder after a closing user or assistant message', () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: 'You are the strategist.' },
      { role: 'user', content: 'Turn 40.' },
    ];
    const result = appendReminder(messages, reminder);
    expect(roles(result)).toEqual(['system', 'user', 'user']);
    expect(result.at(-1)?.content).toBe(reminder);
  });

  it('should put the reminder before a closing system hint so the hint stays last', () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: 'You are the diplomat.' },
      { role: 'user', content: 'Are we friends?' },
      { role: 'system', content: 'You are Russia, talking to Rome.' },
    ];
    const result = appendReminder(messages, reminder);
    expect(roles(result)).toEqual(['system', 'user', 'user', 'system']);
    expect(result[2].content).toBe(reminder);
    expect(result.at(-1)?.content).toBe('You are Russia, talking to Rome.');
  });

  it('should not repeat a reminder already in place', () => {
    const atEnd: ModelMessage[] = [{ role: 'user', content: 'Turn 40.' }, { role: 'user', content: reminder }];
    expect(appendReminder(atEnd, reminder)).toBe(atEnd);
    const beforeHint: ModelMessage[] = [
      { role: 'user', content: 'Are we friends?' },
      { role: 'user', content: reminder },
      { role: 'system', content: 'You are Russia, talking to Rome.' },
    ];
    expect(appendReminder(beforeHint, reminder)).toBe(beforeHint);
  });

  it('should append after a list of only system messages', () => {
    const messages: ModelMessage[] = [{ role: 'system', content: 'You are the strategist.' }];
    expect(roles(appendReminder(messages, reminder))).toEqual(['system', 'user']);
  });

  it('should leave the list alone without a reminder and never mutate the input', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Are we friends?' },
      { role: 'system', content: 'You are Russia, talking to Rome.' },
    ];
    expect(appendReminder(messages, undefined)).toBe(messages);
    appendReminder(messages, reminder);
    expect(messages).toHaveLength(2);
  });
});
