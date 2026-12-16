import { readViewerQuests } from '../../knowledge/helpers/city-state-quests.js';
import type { CityStateQuest } from '../../knowledge/schema/timed.js';

export interface ReceiverQuestTerm {
  deadline: number;
  type: string;
  condition: string;
  reward?: string;
}

/**
 * Quest kinds the newspaper may describe, with their story label and condition.
 * Player, city, spy mission and religion targets stay out because they can name
 * civilizations the receiver has not met; their deadlines still count.
 */
const termKinds: Record<string, (quest: CityStateQuest) => { type: string; condition: string } | undefined> = {
  MINOR_CIV_QUEST_TRADE_ROUTE: () => ({
    type: 'Establish a trade route', condition: 'Start a land or sea trade route to the city-state.',
  }),
  MINOR_CIV_QUEST_INFLUENCE: () => ({
    type: 'Diplomatic mission bonus', condition: 'Use diplomatic missions while they are more effective.',
  }),
  MINOR_CIV_QUEST_HORDE: () => ({
    type: 'Protect the city-state', condition: 'Keep barbarians away from the city when the quest ends.',
  }),
  MINOR_CIV_QUEST_CONNECT_RESOURCE: quest => quest.Target?.Name
    ? { type: 'Connect a resource', condition: `Connect ${quest.Target.Name} to your trade network.` } : undefined,
  MINOR_CIV_QUEST_CONSTRUCT_WONDER: quest => quest.Target?.Name
    ? { type: 'Build a wonder', condition: `Build ${quest.Target.Name}.` } : undefined,
  MINOR_CIV_QUEST_CONSTRUCT_NATIONAL_WONDER: quest => quest.Target?.Name
    ? { type: 'Build a national wonder', condition: `Build the ${quest.Target.Name}.` } : undefined,
  MINOR_CIV_QUEST_GREAT_PERSON: quest => quest.Target?.Name
    ? { type: 'Generate a Great Person', condition: `Generate a ${quest.Target.Name}.` } : undefined,
};

/**
 * Project the receiving major's quest deadlines and recognized terms from one city-state summary.
 *
 * Reads only the receiver's own quest records. Deadlines are the engine end turns of timed
 * quests, sorted and deduplicated, so they stay the same as the countdown ticks down. A
 * confirmed empty list returns empty arrays. An unknown seat (missing, malformed, or an older
 * row recorded as tooltip text) returns undefined, so no quest change is inferred from it.
 */
export function projectReceiverQuests(
  quests: unknown, receiverId: number
): { deadlines: number[]; terms: ReceiverQuestTerm[] } | undefined {
  const records = readViewerQuests(quests, receiverId);
  if (!records) return undefined;
  const deadlines = new Set<number>();
  const terms: ReceiverQuestTerm[] = [];
  for (const quest of records) {
    if (quest.EndTurn === undefined) continue;
    deadlines.add(quest.EndTurn);
    const term = termKinds[quest.Type]?.(quest);
    if (!term) continue;
    const reward = quest.Rewards?.join(', ');
    terms.push({ deadline: quest.EndTurn, ...term, ...(reward && { reward }) });
  }
  return { deadlines: [...deadlines].sort((a, b) => a - b), terms };
}
