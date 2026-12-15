import { describe, expect, it } from 'vitest';
import { buildSeats, describeConfig, resolveModelDefinition, type SetupAgent, type WizardAnswers } from '@/utils/session-summary';
import type { StrategistSessionConfig } from '@/utils/types';

/** Builds one wizard answer fixture with override support. */
function answers(overrides: Partial<WizardAnswers> = {}): WizardAnswers {
  return {
    role: 'play', civCount: 8, agenticCount: 3, strategist: 'simple-strategist',
    pacing: { everyTurns: 5, interruption: 'importantEvents' }, ...overrides,
  };
}

/** Writes one letter per seat up to the highest occupied ID: _ absent, A simple-strategist, N Vox Populi AI, H human director, ? anything else. */
function seatCodes(players: StrategistSessionConfig['llmPlayers']): string {
  const codes: Record<string, string> = { 'simple-strategist': 'A', 'none-strategist': 'N', 'human-strategist': 'H' };
  return Array.from({ length: Math.max(...Object.keys(players).map(Number)) + 1 }, (_, seat) => {
    const strategist = players[seat]?.strategist;
    return strategist === undefined ? '_' : codes[strategist] ?? '?';
  }).join('');
}

const agents: SetupAgent[] = [
  { name: 'simple-strategist', displayName: 'Simple LLM Strategist', description: '', tags: ['strategist'], modelSize: 'default', offeredInSetup: true },
  { name: 'simple-strategist-staffed', displayName: 'Staffed LLM Strategist', description: '', tags: ['strategist'], offeredInSetup: true, modelSize: 'small' },
];

describe('buildSeats', () => {
  it('maps each role to complete seats at the smallest and largest game sizes', () => {
    const matrix = [
      { label: 'play, 2 civs, no agents', role: 'play', civCount: 2, agenticCount: 0, seats: '_N', mapSize: 'Duel', rows: ['0:You', '1:Vox Populi AI'] },
      { label: 'play, 12 civs, full roster', role: 'play', civCount: 12, agenticCount: 11, seats: '_AAAAAAAAAAA', mapSize: 'Huge', rows: ['0:You', '1-11:Agentic AI'] },
      { label: 'watch, 2 civs, full roster', role: 'watch', civCount: 2, agenticCount: 2, seats: 'AA', mapSize: 'Duel', rows: ['0-1:Agentic AI'] },
      { label: 'watch, 12 civs, no agents', role: 'watch', civCount: 12, agenticCount: 0, seats: 'NNNNNNNNNNNN', mapSize: 'Huge', rows: ['0-11:Vox Populi AI'] },
      { label: 'direct, 2 civs, no agents', role: 'direct', civCount: 2, agenticCount: 0, seats: 'NH', mapSize: 'Duel', rows: ['0:Vox Populi AI', '1:You'] },
      { label: 'direct, 12 civs, full roster', role: 'direct', civCount: 12, agenticCount: 11, seats: 'AAAAAAAAAAAH', mapSize: 'Huge', rows: ['0-10:Agentic AI', '11:You'] },
    ] as const;

    for (const { label, role, civCount, agenticCount, seats, mapSize, rows } of matrix) {
      const llmPlayers = buildSeats(answers({ role, civCount, agenticCount }));
      expect(seatCodes(llmPlayers), label).toBe(seats);
      if (role === 'direct') expect(llmPlayers[civCount - 1], label).toMatchObject({ mode: 'Flavor' });

      const summary = describeConfig({ name: label, type: 'strategist', autoPlay: role !== 'play', llmPlayers }, agents, {});
      expect(summary, label).toMatchObject({ role, civCount, agenticCount, mapSize });
      expect(summary.seatRows.map(row => `${row.seats}:${row.role}`), label).toEqual(rows);
    }
  });

  it('rejects seat and pacing values the launcher cannot represent exactly', () => {
    const invalid: Array<[string, Partial<WizardAnswers>]> = [
      ['odd civilization count', { civCount: 7 }],
      ['too many civilizations', { civCount: 14 }],
      ['fractional agentic count', { agenticCount: 2.5 }],
      ['negative agentic count', { agenticCount: -1 }],
      ['agentic count over the direct seat', { role: 'direct', agenticCount: 8 }],
      ['agentic count over a watched game', { role: 'watch', agenticCount: 9 }],
      ['fractional pacing', { pacing: { everyTurns: 2.5, interruption: 'none' } }],
      ['zero pacing', { pacing: { everyTurns: 0, interruption: 'none' } }],
    ];
    for (const [label, overrides] of invalid) expect(() => buildSeats(answers(overrides)), label).toThrow();
  });

  it('leaves the selected model only on agentic seats', () => {
    const seats = buildSeats(answers({ role: 'watch', civCount: 4, agenticCount: 2, modelId: 'openai/gpt-5-mini' }));
    expect(seats[0]?.llms).toEqual({ default: 'openai/gpt-5-mini' });
    expect(seats[1]?.llms).toEqual({ default: 'openai/gpt-5-mini' });
    expect(seats[2]).toEqual({ strategist: 'none-strategist' });
  });
});

describe('describeConfig', () => {
  it('fills implicit seats and collapses only adjacent seats with the same role and effective model', () => {
    const config: StrategistSessionConfig = {
      name: 'sparse-play', type: 'strategist', autoPlay: false,
      llmPlayers: {
        2: { strategist: 'simple-strategist', llms: { default: 'seat-a' } },
        3: { strategist: 'simple-strategist', llms: { default: 'seat-a-alias' } },
        4: { strategist: 'simple-strategist', llms: { default: 'seat-b' } },
        5: { strategist: 'none-strategist' },
      },
    };
    const summary = describeConfig(config, agents, {
      default: 'global-default', 'seat-a': 'openai/model-a', 'seat-a-alias': 'seat-a', 'seat-b': { provider: 'openai', name: 'model-b' },
    });

    expect(summary).toMatchObject({ role: 'play', civCount: 6, agenticCount: 3 });
    expect(summary.seatRows).toEqual([
      { seats: '0', role: 'You', style: 'None', model: 'None' },
      { seats: '1', role: 'Vox Populi AI', style: 'None', model: 'None' },
      { seats: '2-3', role: 'Agentic AI', style: 'Simple LLM Strategist', model: 'openai/model-a' },
      { seats: '4', role: 'Agentic AI', style: 'Simple LLM Strategist', model: 'openai/model-b' },
      { seats: '5', role: 'Vox Populi AI', style: 'None', model: 'None' },
    ]);
  });

  it('uses agent mappings before size aliases, then falls through the two-tier defaults', () => {
    const config: StrategistSessionConfig = {
      name: 'precedence', type: 'strategist', autoPlay: true,
      llmPlayers: { 0: { strategist: 'simple-strategist-staffed', llms: { default: 'seat-default', small: 'seat-small' } } },
    };

    expect(describeConfig(config, agents, {
      default: 'global-default', small: 'global-small', 'simple-strategist-staffed': 'global-agent',
    }).seatRows[0]?.model).toBe('global-agent');
    expect(describeConfig(config, agents, { default: 'global-default', small: 'global-small' }).seatRows[0]?.model).toBe('seat-small');
    expect(describeConfig({ ...config, llmPlayers: { 0: { strategist: 'simple-strategist-staffed', llms: { default: 'seat-default' } } } }, agents, { default: 'global-default', small: 'global-small' }).seatRows[0]?.model).toBe('global-small');
    expect(describeConfig({ ...config, llmPlayers: { 0: { strategist: 'simple-strategist-staffed', llms: { default: 'seat-default' } } } }, agents, { default: 'global-default' }).seatRows[0]?.model).toBe('seat-default');
  });

  it('shows the shared interval and important-events reaction, or a mixed state', () => {
    const seat = (everyTurns: number, interruption: string) => ({ strategist: 'simple-strategist', pacing: { everyTurns, interruption } });
    const shared = describeConfig({ name: 'pace', type: 'strategist', autoPlay: true, llmPlayers: { 0: seat(5, 'importantEvents'), 1: seat(5, 'importantEvents') } }, agents, {});
    const quiet = describeConfig({ name: 'quiet', type: 'strategist', autoPlay: true, llmPlayers: { 0: seat(3, 'none') } }, agents, {});
    const mixed = describeConfig({
      name: 'mixed', type: 'strategist', autoPlay: true,
      llmPlayers: { 0: seat(5, 'importantEvents'), 1: { ...seat(1, 'none'), strategist: 'simple-strategist-staffed' } },
    }, agents, {});

    expect(shared.paceLabel).toContain('5');
    expect(shared.paceTooltip).toMatch(/5.*important events/i);
    expect(quiet.paceTooltip).toContain('3');
    expect(quiet.paceTooltip).not.toMatch(/important events/i);
    expect(mixed.paceLabel).toMatch(/mixed/i);
    expect(mixed.styleLabel).toMatch(/2.*mixed/i);
  });
});

describe('resolveModelDefinition', () => {
  it('ends at a definition, an undefined name, or the reference for a cycle', () => {
    const model = { provider: 'openai', name: 'gpt-5-mini' };
    expect(resolveModelDefinition('default', { default: 'seat' }, { seat: model })).toEqual(model);
    expect(resolveModelDefinition('default', {}, { default: 'openai/raw' })).toBe('openai/raw');
    expect(resolveModelDefinition('a', {}, { a: 'b', b: 'a' })).toBe('a');
  });
});
