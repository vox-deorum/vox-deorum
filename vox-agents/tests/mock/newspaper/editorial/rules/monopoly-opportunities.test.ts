import { expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { check, evidence, fired, records } from '../../../../helpers/newspaper-rule-stories.js';

const rule = 'one-copy-monopolies';
const outside = { Status: 'NoMonopoly', ControlledCopies: 5, TotalCopies: 10, OneCopyTarget: 'None' } as const;
const near = { ...outside, OneCopyTarget: 'Global' } as const;
const iron = { ...outside, ControlledCopies: 2, OneCopyTarget: 'Strategic' } as const;
const awarded = { ...near, Status: 'Global' } as const;
type Observation = NonNullable<NewspaperEvidence['monopolies']>[number];

/** Replay the same sequence, keeping only the boundary and subsequent checkpoints. */
function replay(from: number, to: number) {
  const rows: Observation['readings'][] = [
    { Silk: outside, Iron: outside, Wine: outside, Salt: outside },
    { Silk: near, Iron: iron, Wine: near, Salt: outside },
    { Silk: near, Iron: iron, Wine: awarded, Salt: outside, Coal: near },
    { Silk: near, Iron: iron, Wine: awarded, Salt: near, Coal: near },
    { Silk: { ...near, OneCopyTarget: undefined }, Iron: { ...near, Status: 'Strategic' }, Salt: near },
    { Silk: near, Iron: near, Salt: near },
    { Silk: outside, Iron: near, Salt: near },
    { Silk: near, Iron: near, Salt: near },
  ];
  const input = evidence({ from, to });
  input.monopolies = rows.map((readings, i): Observation => ({
    readings, source: { table: 'PlayerSummaries', turn: i + 18, id: i + 101, createdAt: i + 1 },
  })).filter(row => row.source.turn >= from && row.source.turn <= to);
  return input;
}

it('keeps a skipped window open, cites simultaneous entries and checks the actual award at cutoff', async () => {
  const skipped = await check([rule], replay(18, 19), undefined, 0);
  expect(skipped.status).toBe('skipped');
  const result = await check([rule], replay(18, 20), skipped.state);
  expect(result.status).toBe('published');
  if (result.status !== 'published') return;
  const items = records(result, rule);
  expect(items).toHaveLength(1);
  expect(items[0]!.sources.map(row => row.id)).toEqual(expect.arrayContaining([101, 102, 103]));
  const body = result.issue.items.find(item => item.id === items[0]!.id)!.body.flat().map(part => part.text).join('');
  expect(body).toContain('Silk');
  expect(body).toContain('Iron');
  expect(body).toContain('Coal');
  expect(body).not.toMatch(/Wine|Salt/);
  const next = await check([rule], replay(20, 21), result.state);
  expect(fired(next, rule)).toHaveLength(1);
  expect(next.status).toBe('published');
  if (next.status !== 'published') return;
  const copy = next.issue.items.flatMap(item => item.body.flat()).map(part => part.text).join('');
  expect(copy).toContain('Salt');
  expect(copy).not.toContain('Coal');
});

it('cannot infer a reveal from a checkpoint that predates previews', async () => {
  const input = replay(19, 20);
  input.monopolies![0]!.readings = { Silk: { Status: 'NoMonopoly', ControlledCopies: 5, TotalCopies: 10 } };
  expect(fired(await check([rule], input), rule)).toHaveLength(0);
});

it('tracks each target, ignoring missing data until a known exit and re-entry', async () => {
  expect(fired(await check([rule], replay(21, 22)), rule)).toHaveLength(1);
  expect(fired(await check([rule], replay(22, 23)), rule)).toHaveLength(0);
  expect(fired(await check([rule], replay(21, 24)), rule)).toHaveLength(1);
  expect(fired(await check([rule], replay(23, 24)), rule)).toHaveLength(0);
  expect(fired(await check([rule], replay(23, 25)), rule)).toHaveLength(1);
  expect(fired(await check([rule], evidence()), rule)).toHaveLength(0);
});
