/** Shapes newspaper lists for display. */

import type { NewspaperIssueEntry, NewspaperPaper, PastGame } from '@/utils/types';

/** Consecutive issues with one publication title. */
export interface NewspaperVolume {
  /** The volume's number in Roman numerals. */
  number: string;
  title: string;
  issues: Array<NewspaperIssueEntry & { /** The issue's number in its paper, from 1. */ number: number }>;
}

const romanSigns: ReadonlyArray<[string, number]> = [
  ['C', 100], ['XC', 90], ['L', 50], ['XL', 40], ['X', 10], ['IX', 9], ['V', 5], ['IV', 4], ['I', 1],
];

/** Write a number in Roman numerals. */
function roman(value: number): string {
  let text = '';
  for (const [sign, worth] of romanSigns) {
    for (; value >= worth; value -= worth) text += sign;
  }
  return text;
}

/** Group a paper's issues, newest first, into volumes the way the list in Civ V does it. */
export function groupVolumes(issues: NewspaperIssueEntry[]): NewspaperVolume[] {
  const volumes: NewspaperVolume[] = [];
  issues.forEach((issue, index) => {
    if (volumes.at(-1)?.title !== issue.title) volumes.push({ number: '', title: issue.title, issues: [] });
    volumes.at(-1)!.issues.push({ ...issue, number: issues.length - index });
  });
  return volumes.map((volume, index) => ({ ...volume, number: roman(volumes.length - index) }));
}

/** Name an issue by its front page's headline, or by the paper's title when none was stored. */
export function issueName({ headline, title }: NewspaperIssueEntry): string {
  return headline ?? title;
}

/** Order the other papers: those the person may read, then the civilizations they have met, then the rest. */
export function orderPapers(papers: NewspaperPaper[]): NewspaperPaper[] {
  const rank = (paper: NewspaperPaper) => paper.readable ? 0 : paper.met ? 1 : 2;
  return [...papers].sort((a, b) => rank(a) - rank(b) || a.playerID - b.playerID);
}

/** Name a past game by the civilization the person played. */
export function pastGameName({ you }: PastGame): string {
  return you?.name ?? 'Watched game';
}

/** Say how far a past game got and when it was last played, with the year once that is over. */
export function pastGameTime({ turn, playedAt }: PastGame, now = new Date()): string {
  const played = new Date(playedAt);
  const year = played.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  return `Turn ${turn}, ${played.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year })}`;
}
