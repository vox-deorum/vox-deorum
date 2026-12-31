import { describe, expect, it } from 'vitest'
import { groupVolumes, issueName, orderPapers, pastGameName, pastGameTime } from '@/presentation/newspaper'

/** An issue of a paper with the given title. */
const issue = (turn: number, title: string, headline?: string) => ({ issueId: `i${turn}`, turn, title, headline })

describe('groupVolumes', () => {
  it('starts a volume whenever the title changes, and numbers volumes and issues from the oldest', () => {
    const volumes = groupVolumes([issue(40, 'Dispatch'), issue(30, 'Telling'), issue(20, 'Telling'), issue(10, 'Dispatch')])
    expect(volumes.map(({ number, title, issues }) => [number, title, issues.map(one => one.number)])).toEqual([
      ['III', 'Dispatch', [4]], ['II', 'Telling', [3, 2]], ['I', 'Dispatch', [1]],
    ])
  })

  it('numbers many volumes in Roman numerals', () => {
    const volumes = groupVolumes(Array.from({ length: 49 }, (_, index) => issue(100 - index, `Title ${index}`)))
    expect([volumes[0]!.number, volumes[9]!.number, volumes[30]!.number, volumes[45]!.number]).toEqual(['XLIX', 'XL', 'XIX', 'IV'])
  })
})

it('names an issue without a headline by the title', () => {
  expect(issueName(issue(1, 'Telling', 'War'))).toBe('War')
  expect(issueName(issue(1, 'Telling'))).toBe('Telling')
})

it('puts readable papers first and unmet civilizations last', () => {
  const paper = (playerID: number, met: boolean, readable: boolean) => ({ playerID, met, readable })
  expect(orderPapers([paper(1, false, false), paper(5, true, false), paper(8, true, true), paper(2, true, false)])
    .map(({ playerID }) => playerID)).toEqual([8, 2, 5, 1])
})

describe('past games', () => {
  const game = { gameID: 'g', turn: 124, playedAt: new Date(2026, 11, 21).getTime(), finished: true }

  it('are named by the civilization the person played', () => {
    expect(pastGameName({ ...game, you: { playerID: 8, name: 'Brazil' } })).toBe('Brazil')
    expect(pastGameName(game)).toBe('Watched game')
  })

  it('say the year only when it is another one', () => {
    expect(pastGameTime(game, new Date(2026, 11, 30))).not.toContain('2026')
    expect(pastGameTime(game, new Date(2027, 0, 2))).toContain('2026')
  })
})
