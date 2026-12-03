import { z } from 'zod';
import { MaxMajorCivs } from '../../knowledge/schema/base.js';
import { readNewspaperPapers } from '../../newspaper/visibility/papers.js';
import { bridgeManager, knowledgeManager } from '../../server.js';
import { assertExpectedGame } from '../../utils/expected-game.js';
import { ToolBase } from '../base.js';

const liveRun = 'live';
const majorId = z.number().int().min(0).max(MaxMajorCivs - 1);
const jsonObject = z.record(z.string(), z.json());
const receiver = z.object({ PlayerID: majorId.describe('The major civilization that owns the paper') });
const reader = z.object({
  ReaderID: z.number().int().describe('The reading seat, including an observer slot'),
  AsObserver: z.literal(true).optional().describe('Present only for a pure observer'),
});
const paperId = majorId.describe('The major civilization whose paper to open');
const issueId = z.string().describe('The published issue ID');
const cutoffTurn = z.number().int().min(0).describe('The completed game turn covered by the check');
const issueIndex = z.object({
  IssueID: issueId,
  CutoffTurn: cutoffTurn,
  Title: z.string().describe('The issue title'),
  ItemCount: z.number().int().describe('The issue article count'),
  LeadHeadline: z.string().nullable().describe("The first story's headline on the front page, or null for an issue saved before headlines were stored"),
});

const saveInput = receiver.extend({
  ExpectedGameID: z.string().describe('The active game ID for which the check was prepared'),
  CutoffTurn: cutoffTurn,
  Checkpoint: jsonObject.describe('The editorial state after the check'),
  Issue: issueIndex.omit({ CutoffTurn: true, LeadHeadline: true }).extend({
    LeadHeadline: z.string().optional().describe("The first story's headline on the front page"),
    Document: jsonObject.describe('The published issue document'),
  }).optional().describe('The new issue, if the check published one'),
});

/** Store a check and any edition it published in the active game. */
class SaveNewspaperCheckTool extends ToolBase {
  readonly name = 'save-newspaper-check';
  readonly description = 'Saves an editorial checkpoint and its optional issue together';
  readonly inputSchema = saveInput;
  readonly outputSchema = z.object({ Saved: z.literal(true).describe('The check was saved') });

  /** Save a checkpoint without inspecting the editorial data it holds. */
  async execute({ ExpectedGameID, PlayerID, CutoffTurn, Checkpoint, Issue }: z.infer<typeof saveInput>) {
    await knowledgeManager.getStore().runNewspaperWrite(store => {
      assertExpectedGame(this.name, ExpectedGameID);
      store.saveCheck(liveRun, PlayerID, {
        cutoffTurn: CutoffTurn, checkpoint: Checkpoint,
        issue: Issue && {
          issueId: Issue.IssueID, title: Issue.Title, itemCount: Issue.ItemCount,
          leadHeadline: Issue.LeadHeadline, document: Issue.Document,
        },
      });
    });
    return { Saved: true as const };
  }
}

/** Read the publisher's last saved state for a paper. */
class GetNewspaperCheckpointTool extends ToolBase {
  readonly name = 'get-newspaper-checkpoint';
  readonly description = 'Reads the last published or skipped newspaper check for a civilization';
  readonly inputSchema = receiver;
  readonly outputSchema = z.object({
    Checkpoint: jsonObject.nullable().describe('The last saved editorial state, if any'),
    LastCheckTurn: cutoffTurn.nullable().describe('The cutoff of the last check, if any'),
  });
  readonly annotations = { readOnlyHint: true };

  /** Return the checkpoint even if the game loaded a save before its cutoff. */
  async execute({ PlayerID }: z.infer<typeof receiver>) {
    const saved = knowledgeManager.getStore().getNewspaperStore().checkpoint(liveRun, PlayerID);
    return { Checkpoint: saved?.checkpoint ?? null, LastCheckTurn: saved?.cutoffTurn ?? null };
  }
}

const majorRoster = z.array(z.boolean()).length(MaxMajorCivs);

/** Read each major slot's alive flag from the loaded game without collecting player snapshots. */
async function readerContext() {
  const knowledge = knowledgeManager.getStore();
  const response = await bridgeManager.executeLuaScript(`
    local alive = {}
    for id = 0, ${MaxMajorCivs - 1} do
      local player = Players[id]
      alive[id + 1] = player ~= nil and player:IsAlive() == true
    end
    return alive
  `);
  if (knowledgeManager.getStore() !== knowledge) throw new Error('The active game changed while reading the newspaper archive.');
  const roster = majorRoster.safeParse(response.result);
  if (!response.success || !roster.success) throw new Error('Could not read which civilizations are alive.');
  const living = new Set<number>();
  for (const [id, alive] of roster.data.entries()) if (alive) living.add(id);
  return { knowledge, turn: knowledgeManager.getTurn(), living };
}

const listInput = reader.extend({ PaperID: paperId.optional() });

/** List the papers and issues the reading seat may open. */
class ListNewspaperIssuesTool extends ToolBase {
  readonly name = 'list-newspaper-issues';
  readonly description = "Lists readable papers and the selected paper's completed issues, newest first";
  readonly inputSchema = listInput;
  readonly outputSchema = z.object({
    Papers: z.array(z.object({
      PlayerID: majorId.describe('The paper owner'),
      Name: z.string().describe('The civilization name'),
      Own: z.boolean().describe("The paper belongs to the reader's civilization"),
    })).describe("Readable papers, with the reader's own paper first"),
    PaperID: paperId.nullable(),
    Issues: z.array(issueIndex).describe('Issues available for the selected paper'),
  });
  readonly annotations = { readOnlyHint: true };

  /** Choose an offered paper and list only issues from before the current turn. */
  async execute({ ReaderID, AsObserver, PaperID }: z.infer<typeof listInput>) {
    const { knowledge, turn, living } = await readerContext();
    const Papers = await readNewspaperPapers(knowledge.getDatabase(), turn, living, ReaderID, AsObserver === true);
    const selected = Papers.find(paper => paper.PlayerID === PaperID) ?? Papers[0];
    const Issues = selected ? knowledge.getNewspaperStore().list(liveRun, selected.PlayerID, turn).map(issue => ({
      IssueID: issue.issueId, CutoffTurn: issue.cutoffTurn, Title: issue.title, ItemCount: issue.itemCount,
      LeadHeadline: issue.leadHeadline,
    })) : [];
    return { Papers, PaperID: selected?.PlayerID ?? null, Issues };
  }
}

const getInput = reader.extend({ PaperID: paperId, IssueID: issueId });

/** Retrieve one issue only when the seat can read its paper and the cutoff has passed. */
class GetNewspaperIssueTool extends ToolBase {
  readonly name = 'get-newspaper-issue';
  readonly description = 'Opens one readable issue from before the current game turn';
  readonly inputSchema = getInput;
  readonly outputSchema = z.object({
    PaperID: paperId, IssueID: issueId, CutoffTurn: cutoffTurn,
    Document: jsonObject.describe('The published issue document'),
  });
  readonly annotations = { readOnlyHint: true };

  /** Apply the same paper and cutoff rules as the issue list. */
  async execute({ ReaderID, AsObserver, PaperID, IssueID }: z.infer<typeof getInput>) {
    const { knowledge, turn, living } = await readerContext();
    const papers = await readNewspaperPapers(knowledge.getDatabase(), turn, living, ReaderID, AsObserver === true);
    const issue = papers.some(paper => paper.PlayerID === PaperID)
      ? knowledge.getNewspaperStore().get(liveRun, PaperID, IssueID, turn) : undefined;
    if (!issue) throw new Error('The requested newspaper issue is unavailable.');
    return { PaperID, IssueID, CutoffTurn: issue.cutoffTurn, Document: issue.document };
  }
}

/** Create the publication writer. */
export const createSaveNewspaperCheckTool = () => new SaveNewspaperCheckTool();
/** Create the editorial checkpoint reader. */
export const createGetNewspaperCheckpointTool = () => new GetNewspaperCheckpointTool();
/** Create the paper and issue catalogue reader. */
export const createListNewspaperIssuesTool = () => new ListNewspaperIssuesTool();
/** Create the issue document reader. */
export const createGetNewspaperIssueTool = () => new GetNewspaperIssueTool();
