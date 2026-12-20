import { describe, it, expect } from 'vitest'
import {
  answerHistogram,
  buildStrategistTurn,
  countTags,
  formatAnswer,
  isStrategistTurnSpan,
  type DecisionItem,
  type StrategistTurn,
} from '@/presentation/strategist-turn'
import { parseSpanAttributes } from '@/presentation/telemetry-utils'
import type { Span } from '@/utils/types'
import fixtures from '../../../../tests/helpers/ui-strategist-turns.json'

/** Build the turn model for one recorded trace fixture. */
function turnOf(name: string): StrategistTurn {
  const trace = fixtures.find(f => f.name === name)!
  const spans = (trace.spans as unknown as Span[]).map(parseSpanAttributes)
  return buildStrategistTurn(spans.find(isStrategistTurnSpan)!, spans)
}

/** Find a decision item by key. */
function find(items: DecisionItem[], key: string): DecisionItem {
  return items.find(i => i.key === key)!
}

/** Build a complete span with controlled fields for normalization tests. */
function span(fields: Partial<Span>): Span {
  return {
    contextId: 'context', traceId: 'trace', turn: 1, spanId: 'root', parentSpanId: null,
    name: 'strategist.turn.1', startTime: 0, endTime: 1, durationMs: 1,
    statusCode: 1, statusMessage: null, attributes: {}, ...fields,
  }
}

/** Build one strategist step and its recorded tool calls from controlled inputs. */
function llmSpans(options: object, calls: { tool: string; input: object; output?: object | null; statusCode?: number }[]): Span[] {
  return [
    span({ attributes: { 'player.id': 1 } }),
    span({ spanId: 'agent', parentSpanId: 'root', name: 'agent.simple-strategist' }),
    span({ spanId: 'options', parentSpanId: 'root', name: 'mcp-tool.get-options', attributes: { 'tool.name': 'get-options', 'tool.output': JSON.stringify(options) } }),
    span({ spanId: 'step', parentSpanId: 'agent', name: 'agent.simple-strategist.step.1', attributes: { 'step.number': 1 } }),
    ...calls.map((call, index) => span({
      spanId: `call-${index}`, parentSpanId: 'step', name: `mcp-tool.${call.tool}`, startTime: index + 1,
      statusCode: call.statusCode ?? 1,
      attributes: {
        'tool.name': call.tool, 'tool.input': JSON.stringify(call.input),
        'tool.output': JSON.stringify(call.output === undefined ? { Success: true } : call.output),
      },
    })),
  ]
}

describe('buildStrategistTurn', () => {
  it('shows what the evaluator changed, what it left alone and its original answer', () => {
    const turn = turnOf('evaluator-20')

    expect(turn.kind).toBe('evaluator')
    expect(turn.player).toEqual({ id: 2, name: 'China' })
    expect(turn.evaluation?.questions).toBe(69)
    expect(find(turn.flavors, 'flavor_NavalRecon')).toMatchObject({ current: 25, next: 21, state: 'applied' })
    expect(find(turn.choices, 'policy')).toMatchObject({ next: 'Authority (New Branch)', state: 'applied' })

    // Proposed but not sent: unchanged, with the evaluator's answer kept for inspection.
    const offense = find(turn.flavors, 'flavor_Offense')
    expect(offense).toMatchObject({ state: 'same', next: undefined })
    expect(offense.answer).toMatchObject({ score: 2.15, confidence: 0.79 })

    const polynesia = turn.relationships.find(r => r.name === 'Polynesia')!
    expect(polynesia.private).toMatchObject({ current: 4, next: 13, state: 'applied' })
    expect(polynesia.public.state).toBe('same')
  })

  it('separates changed, reaffirmed and untouched LLM decisions with their rationale and steps', () => {
    const turn = turnOf('llm-327')

    expect(turn.kind).toBe('llm')
    expect(find(turn.choices, 'research')).toMatchObject({ next: 'Ballistics', state: 'applied' })
    expect(find(turn.choices, 'policy')).toMatchObject({ next: 'Covert Action', state: 'applied' })
    expect(turn.persona.filter(p => p.state === 'applied').map(p => p.key).sort())
      .toEqual(['MinorCivCompetitiveness', 'MinorCivFriendlyBias', 'VictoryCompetitiveness', 'WorkWithWillingness'])
    expect(find(turn.flavors, 'Spaceship')).toMatchObject({ current: 50, next: 100, state: 'applied' })
    expect(find(turn.flavors, 'Diplomacy')).toMatchObject({ current: 100, next: 100, state: 'reaffirmed' })
    expect(find(turn.flavors, 'Offense')).toMatchObject({ current: 15, state: 'same' })
    expect(turn.rationales.research).toContain('Research Ballistics after Combustion')
    expect(turn.rationales.flavors).toContain('Ballistics next opens Rocketry')
    const netherlands = turn.relationships.find(r => r.name === 'The Netherlands')!
    expect(netherlands.public.state).toBe('applied')
    expect(netherlands.rationale).toContain('obsolete artificial goodwill toward the Netherlands')
    expect(turn.steps.map(s => s.number)).toEqual([1, 2])
    expect(turn.steps[1]!.tools).toContain('set-flavors')
    expect(turn.statusQuo).toBeFalsy()

    const kept = turnOf('llm-262')
    expect(kept.statusQuo).toBeTruthy()
    expect(kept.flavors.every(f => f.state === 'same')).toBe(true)
  })

  it('marks a decision failed for a rejected tool result or a failed call, apart from successes', () => {
    const spans = llmSpans({
      Strategy: { GrandStrategy: 'Spaceship', Flavors: { Offense: 50 } },
      Persona: { Boldness: 5 },
    }, [
      { tool: 'set-policy', input: { Policy: 'Authority' }, output: { isError: true, content: [{ type: 'text', text: 'Rejected' }] } },
      { tool: 'set-research', input: { Technology: 'Writing' }, output: { Success: false } },
      { tool: 'set-flavors', input: { GrandStrategy: 'Conquest' }, output: null },
      { tool: 'set-persona', input: { Boldness: 4 }, statusCode: 2 },
      { tool: 'set-flavors', input: { Flavors: { Offense: 20 } } },
    ])
    const turn = buildStrategistTurn(spans[0]!, spans)

    expect(find(turn.choices, 'policy').state).toBe('failed')
    expect(find(turn.choices, 'research').state).toBe('failed')
    expect(find(turn.choices, 'grand_strategy').state).toBe('failed')
    expect(find(turn.persona, 'Boldness').state).toBe('failed')
    expect(find(turn.flavors, 'Offense')).toMatchObject({ next: 20, state: 'applied' })
  })

  it('retains each field and its call outcome across repeated partial updates', () => {
    const spans = llmSpans({
      Strategy: { GrandStrategy: 'Spaceship', Flavors: { Offense: 50, Defense: 50 } },
      Persona: { Boldness: 5, Loyalty: 5 },
    }, [
      { tool: 'set-flavors', input: { GrandStrategy: 'Conquest', Flavors: { Offense: 20 } } },
      { tool: 'set-flavors', input: { Flavors: { Defense: 30 } }, output: { Success: false } },
      { tool: 'set-flavors', input: { Flavors: { Offense: 40 } } },
      { tool: 'set-persona', input: { Boldness: 4 } },
      { tool: 'set-persona', input: { Loyalty: 2 }, output: { isError: true } },
      { tool: 'set-persona', input: { Boldness: 6 } },
    ])
    const result = buildStrategistTurn(spans[0]!, [...spans].reverse())
    expect(find(result.choices, 'grand_strategy')).toMatchObject({ next: 'Conquest', state: 'applied' })
    expect(find(result.flavors, 'Offense')).toMatchObject({ next: 40, state: 'applied' })
    expect(find(result.flavors, 'Defense')).toMatchObject({ next: 30, state: 'failed' })
    expect(find(result.persona, 'Boldness')).toMatchObject({ next: 6, state: 'applied' })
    expect(find(result.persona, 'Loyalty')).toMatchObject({ next: 2, state: 'failed' })
  })

  it('flattens flavor options and values grouped by category while keeping flat action arguments', () => {
    const spans = llmSpans({
      Strategy: {
        GrandStrategy: 'Spaceship',
        Flavors: {
          Military: { Offense: 30, Defense: 40 },
          Economy: { Gold: 60 },
        },
      },
      Options: {
        Flavors: {
          Military: { Offense: 'Attack', Defense: 'Defend' },
          Economy: { Gold: 'Wealth', Trade: 'Trade routes' },
        },
      },
    }, [
      { tool: 'set-flavors', input: { Flavors: { Offense: 55, Gold: 70 } } },
    ])
    const result = buildStrategistTurn(spans[0]!, spans)

    expect(result.flavors.map(f => f.key)).toEqual(['Offense', 'Defense', 'Gold', 'Trade'])
    expect(find(result.flavors, 'Offense')).toMatchObject({ label: 'Offense', current: 30, next: 55, state: 'applied' })
    expect(find(result.flavors, 'Defense')).toMatchObject({ current: 40, next: undefined, state: 'same' })
    expect(find(result.flavors, 'Gold')).toMatchObject({ current: 60, next: 70, state: 'applied' })
    expect(find(result.flavors, 'Trade')).toMatchObject({ current: undefined, next: undefined, state: 'same' })
  })

  it('displays Strategy-mode choices, including clearing a strategy list', () => {
    const spans = llmSpans({ Strategy: {
      GrandStrategy: 'Spaceship', EconomicStrategies: ['Expand'], MilitaryStrategies: ['Defend'],
    } }, [
      { tool: 'set-strategy', input: { GrandStrategy: 'Conquest', EconomicStrategies: ['Grow'], Rationale: 'economic' } },
      { tool: 'set-strategy', input: { MilitaryStrategies: [], Rationale: 'military' } },
    ])
    const result = buildStrategistTurn(spans[0]!, spans)
    expect(find(result.choices, 'grand_strategy')).toMatchObject({ current: 'Spaceship', next: 'Conquest', state: 'applied' })
    expect(find(result.choices, 'economic_strategies')).toMatchObject({ current: 'Expand', next: 'Grow', state: 'applied' })
    expect(find(result.choices, 'military_strategies')).toMatchObject({ current: 'Defend', next: '', state: 'applied' })
    expect(result.rationales).toMatchObject({ grand_strategy: 'economic', economic_strategies: 'economic', military_strategies: 'military' })
  })

  it('excludes nested agents from strategist steps and decisions', () => {
    const spans = llmSpans({}, [{ tool: 'set-policy', input: { Policy: 'Authority' } }])
    spans.push(
      span({ spanId: 'briefer', parentSpanId: 'agent', name: 'agent.simple-briefer' }),
      span({ spanId: 'brief-step', parentSpanId: 'briefer', name: 'agent.simple-briefer.step.1', attributes: {
        'step.number': 1, 'step.responses': JSON.stringify([{ role: 'assistant', content: [{ type: 'reasoning', text: 'Briefer reasoning' }] }]),
      } }),
      span({ spanId: 'brief-call', parentSpanId: 'brief-step', name: 'mcp-tool.set-policy', startTime: 100,
        attributes: { 'tool.name': 'set-policy', 'tool.input': JSON.stringify({ Policy: 'Progress' }), 'tool.output': JSON.stringify({ Success: true }) } }),
    )
    const result = buildStrategistTurn(spans[0]!, spans)
    expect(result.steps).toHaveLength(1)
    expect(result.steps[0]!.reasoning).toBe('')
    expect(find(result.choices, 'policy').next).toBe('Authority')
  })

  it('falls back to an empty model without an agent span', () => {
    const root = { spanId: 'r', parentSpanId: null, name: 'strategist.turn.3', attributes: { 'player.id': 1 } } as unknown as Span
    const turn = buildStrategistTurn(root, [root])
    expect(turn.kind).toBe('other')
    expect(turn.player.name).toBe('Player 1')
    expect(turn.flavors).toEqual([])
  })
})

describe('isStrategistTurnSpan', () => {
  it('matches only turn root names', () => {
    expect(isStrategistTurnSpan({ name: 'strategist.turn.12' } as Span)).toBe(true)
    expect(isStrategistTurnSpan({ name: 'strategist.turn.12.extra' } as Span)).toBe(false)
    expect(isStrategistTurnSpan({ name: 'agent.simple-strategist' } as Span)).toBe(false)
  })
})

describe('countTags', () => {
  it('counts changed, failed, and reaffirmed rows, or reports no change', () => {
    const item = (state: DecisionItem['state']): DecisionItem => ({ key: state, label: state, state })
    expect(countTags([item('applied'), item('applied'), item('failed'), item('reaffirmed'), item('same')]).map(t => t.label))
      .toEqual(['2 changed', '1 failed', '1 reaffirmed'])
    expect(countTags([item('same')])).toEqual([{ label: 'no change', severity: 'secondary' }])
  })
})

describe('evaluator answer display', () => {
  it('lists each score level, its probability and the confidence, and places bars at the levels', () => {
    const answer: NonNullable<DecisionItem['answer']> = {
      id: 'flavor_Offense', type: 'score', answered: true, score: 2.2, confidence: 0.84,
      probabilities: [
        { option: '0: forbid', probability: 0.1 },
        { option: '30: enough', probability: 0.2 },
        { option: '70: prioritize', probability: 0.7 },
        { option: '100: emergency focus', probability: 0.003 },
      ],
    }

    expect(formatAnswer(answer)!.split('\n')).toEqual([
      'Score: 2.2', '0: forbid: 10%', '30: enough: 20%', '70: prioritize: 70%', '100: emergency focus: 0%', 'Confidence: 84%',
    ])
    expect(answerHistogram(answer)).toEqual([
      { at: 0, probability: 0.1 },
      { at: 30, probability: 0.2 },
      { at: 70, probability: 0.7 },
    ])
    expect(formatAnswer(undefined)).toBeUndefined()
  })
})
