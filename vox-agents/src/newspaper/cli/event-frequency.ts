import { sql } from 'kysely';
import type { EditorialDecisionRecord, PublishedItemRecord } from '../contracts/publication.js';
import type { EditorialConfig } from '../editorial/config/schema.js';
import { openReplayDatabase } from '../replay/database.js';

export const eventFrequencyFilename = 'event-frequency.csv';
export const eventFrequencyColumns = ['Event type', 'Recorded', 'Evaluated', 'Fired', 'Printed', 'Cited', 'Result', 'Direct rules'];

const combatKill = 'UnitKilledInCombat';
const greatPersonDeath = 'Great Person combat deaths';
const greatPersonRule = 'great-person-died';
const directStages = ['evaluated', 'fired', 'printed'] as const;
type DirectStage = typeof directStages[number];

export interface EventFrequencyRow {
  type: string;
  rules: Set<string>;
  recorded: number;
  evaluated: number;
  fired: number;
  printed: number;
  cited: number;
}

/** Empty counts for a recorded event type or a rule whose event never occurred. */
function frequencyRow(type: string): EventFrequencyRow {
  return { type, rules: new Set(), recorded: 0, evaluated: 0, fired: 0, printed: 0, cited: 0 };
}

/** Accumulate distinct raw event IDs without retaining or rereading complete audits. */
export class EventFrequency {
  private readonly rows = new Map<string, EventFrequencyRow>();
  private readonly stages = new Map<string, Record<DirectStage, Set<number>>>();
  private readonly cited = new Set<number>();
  private readonly greatPersonTypes = new Set<string>();
  private readonly ruleEvents = new Map<string, readonly string[]>();
  private configurationId?: string;

  /** Read direct rule declarations from the same configuration that produced the audit. */
  private configure(decision: EditorialDecisionRecord): void {
    if (decision.configurationId === this.configurationId) return;
    this.configurationId = decision.configurationId;
    const config = decision.configurationSnapshot as EditorialConfig;
    this.ruleEvents.clear();
    for (const type of config.constants.types.greatPeople ?? []) this.greatPersonTypes.add(type);
    for (const rule of config.triggers) {
      if (rule.subject !== 'event' || rule.enabled === false || !rule.event) continue;
      const types = typeof rule.event === 'string' ? [rule.event] : rule.event;
      const tracksGreatPeople = rule.id === greatPersonRule && types.includes(combatKill);
      const labels = tracksGreatPeople ? [...types, greatPersonDeath] : types;
      this.ruleEvents.set(rule.id, labels);
      for (const label of labels) this.row(label).rules.add(rule.id);
    }
  }

  /** Find or create a counting row shared by rule declarations and the recording. */
  private row(type: string): EventFrequencyRow {
    let row = this.rows.get(type);
    if (!row) this.rows.set(type, row = frequencyRow(type));
    return row;
  }

  /** Track a stage against the event types the rule declares; the source scan resolves the actual type. */
  private mark(types: readonly string[], subject: string, stage: DirectStage): void {
    const id = Number(/^event\/(\d+)$/.exec(subject)?.[1]);
    if (!Number.isSafeInteger(id)) return;
    for (const type of types) {
      let stages = this.stages.get(type);
      if (!stages) this.stages.set(type, stages = { evaluated: new Set(), fired: new Set(), printed: new Set() });
      stages[stage].add(id);
    }
  }

  /** Count direct subjects, members of fired groups, and evidence retained by published articles. */
  addCheck(decision: EditorialDecisionRecord, articles: readonly PublishedItemRecord[] = []): void {
    this.configure(decision);
    for (const audit of decision.triggerAudit) {
      const types = this.ruleEvents.get(audit.rule);
      if (!types) continue;
      for (const { subject, outcome } of audit.subjects) {
        this.mark(types, subject, 'evaluated');
        if (outcome === 'fired') this.mark(types, subject, 'fired');
      }
      for (const group of audit.groups) {
        if (group.outcome === 'fired') for (const match of group.matches) this.mark(types, match.subject, 'fired');
      }
    }
    for (const article of articles) {
      for (const source of article.sources) {
        if (source.table === 'GameEvents') this.cited.add(source.id);
      }
      for (const trigger of article.triggerIds) {
        // The rule development ID contains the rule, subject, and any member subjects.
        const [rule, , ...members] = JSON.parse(trigger) as string[];
        const types = this.ruleEvents.get(rule);
        if (types) for (const member of members) this.mark(types, member, 'printed');
      }
    }
  }

  /** Count one source row, so repeats across checks or articles cannot inflate coverage. */
  private addRecorded(type: string, id: number): void {
    const row = this.row(type);
    row.recorded++;
    const stages = this.stages.get(type);
    for (const stage of directStages) if (stages?.[stage].has(id)) row[stage]++;
    if (this.cited.has(id)) row.cited++;
  }

  /** Scan the requested range read-only and attribute editorial counts only to real log rows. */
  async summarize(databasePath: string, from: number, to: number, signal?: AbortSignal): Promise<EventFrequencyRow[]> {
    const db = await openReplayDatabase(databasePath);
    try {
      const events = db.selectFrom('GameEvents').select(['ID', 'Type'])
        .select(sql<string | null>`case when ${sql.ref('Type')} = ${combatKill} and json_valid(${sql.ref('Payload')})
          then json_extract(${sql.ref('Payload')}, '$.KilledUnitType') end`.as('KilledUnitType'))
        .where('Turn', '>=', from).where('Turn', '<=', to);
      this.row(greatPersonDeath);
      for await (const { ID, Type, KilledUnitType } of events.stream()) {
        signal?.throwIfAborted();
        this.addRecorded(Type, ID);
        if (KilledUnitType && this.greatPersonTypes.has(KilledUnitType)) this.addRecorded(greatPersonDeath, ID);
      }
    } finally {
      await db.destroy();
    }
    const rows = [...this.rows.values()].filter(row => row.type !== greatPersonDeath);
    rows.sort((a, b) => Number(b.rules.size > 0) - Number(a.rules.size > 0) || b.recorded - a.recorded || a.type.localeCompare(b.type));
    const kills = rows.findIndex(row => row.type === combatKill);
    if (kills >= 0) rows.splice(kills + 1, 0, this.row(greatPersonDeath));
    return rows;
  }
}

/** Present the furthest direct stage while leaving indirect citations in their own column. */
export function eventFrequencyCells(row: EventFrequencyRow): (string | number)[] {
  const result = !row.rules.size ? 'No direct rule' : !row.recorded ? 'Not recorded' : !row.evaluated ? 'Not evaluated' :
    !row.fired ? 'No rule fired' : !row.printed ? 'Fired, never printed' : 'Printed';
  return [row.type, row.recorded, ...directStages.map(stage => row.rules.size ? row[stage] : ''),
    row.cited, result, [...row.rules].sort().join(', ')];
}

/** Save the same columns as the HTML table in a spreadsheet friendly format. */
export function eventFrequencyCsv(rows: EventFrequencyRow[]): string {
  return [eventFrequencyColumns, ...rows.map(eventFrequencyCells)]
    .map(row => row.map(cell => typeof cell === 'number' ? cell : `"${cell.replaceAll('"', '""')}"`).join(','))
    .join('\r\n') + '\r\n';
}
