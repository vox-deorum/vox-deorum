/** Shared pieces for the direct strategist's tests: a seat whose game tools answer from a fake context, and its turns. */

import { expect } from 'vitest';
import { agentRegistry } from '../../../../src/agents/runtime/agent-registry.js';
import type { DirectStrategist } from '../../../../src/strategist/direct/direct-strategist.js';
import type { StrategistParameters } from '../../../../src/strategist/strategy-parameters.js';
import { createFakeVoxContext, makeStrategistParameters, type FakeVoxContext } from '../../../helpers/fake-vox-context.js';

export const strategist = agentRegistry.get<StrategistParameters>('direct-strategist') as DirectStrategist;

/** A context in which every tool that the host calls for a turn answers. */
export function directContext(): FakeVoxContext {
  const fake = createFakeVoxContext();
  fake.modelOverrides = { default: { provider: 'mock', name: 'mock' } as any };
  return fake;
}

/** Seat parameters at a turn. */
export function parametersAt(turn: number): StrategistParameters {
  const players = {
    '1': { Civilization: 'Rome', Leader: 'Caesar', IsMajor: true },
    '2': { Civilization: 'Egypt', Leader: 'Ramesses', IsMajor: true },
    '3': 'Unmet Major Civilization',
  };
  return makeStrategistParameters({ turn, playerID: 1, gameStates: { [turn]: { turn, reports: {}, players } as any } });
}

/** A finished step with the given result parts. */
export function step(...content: object[]): any {
  return { content, toolCalls: [], toolResults: content.filter((part: any) => part.type === 'tool-result'), text: '', response: { messages: [] } };
}

/** The last message of the turn's prompt, which carries the turn supplement. */
export async function supplement(fake: FakeVoxContext, parameters: StrategistParameters): Promise<string> {
  const messages = await strategist.getInitialMessages(parameters, undefined, fake.asContext());
  return messages.at(-1)!.content as string;
}

/** End the turn, which settles what its supplement showed. */
export function decide(fake: FakeVoxContext, parameters: StrategistParameters): void {
  const last = step({ type: 'tool-result', toolName: 'keep-status-quo', input: {}, output: { Success: true } });
  expect(strategist.stopCheck(parameters, undefined, last, [last], fake.asContext())).toBe(true);
}

/** The supplement of a turn that the strategist then ends. */
export async function playTurn(fake: FakeVoxContext, parameters: StrategistParameters): Promise<string> {
  const text = await supplement(fake, parameters);
  decide(fake, parameters);
  return text;
}
