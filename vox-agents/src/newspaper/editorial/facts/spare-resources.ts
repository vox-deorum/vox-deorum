import { isRecord } from '../../../utils/guards.js';
import type { FactSubject } from './index.js';
import { fact, rowSources, type FactBuildContext, type FactObject } from './model.js';

/** A major records luxuries by count and strategic goods by available / total. */
function available(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  const reading = typeof value === 'string' && /^(-?\d+)\s*\/\s*\d+$/.exec(value);
  return reading ? Number(reading[1]) : undefined;
}

/** Compare only revealed goods in current, readable national summaries. */
export function spareResources(context: FactBuildContext, players: Record<number, FactSubject>) {
  const rows = context.players.filter(row => row.source.turn === context.turn &&
    players[row.subjectID]?.current?.major?.value === true);
  const self = rows.find(row => row.subjectID === context.receiverId);
  const ours = self?.values.Resources;
  if (!self || !isRecord(ours)) return undefined;
  const happiness = self.values.HappinessPercentage;
  const leads: FactObject[] = [];
  for (const resource of Object.keys(ours).sort()) {
    const stock = available(ours[resource]);
    if (stock === undefined || !resource.trim()) continue;
    const luxury = typeof ours[resource] === 'number';
    const outbound = stock > 1;
    const start = leads.length;
    for (const other of rows) {
      const partner = players[other.subjectID]?.current;
      const name = partner?.name?.value;
      const goods = other.values.Resources;
      if (other === self || partner?.enemy?.value !== false || typeof name !== 'string' || !name.trim() ||
          !other.access || !isRecord(goods) || typeof goods[resource] !== typeof ours[resource]) continue;
      const theirs = available(goods[resource]);
      if (theirs === undefined) continue;
      const buyer = outbound ? theirs : stock;
      if ((!outbound && theirs <= 1) || buyer > (luxury ? 0 : 1)) continue;
      const acute = !outbound && (luxury ? typeof happiness === 'number' && happiness < 50 : buyer < 0);
      leads.push({
        resource: fact(resource, rowSources(self)), luxury: fact(luxury), outbound: fact(outbound),
        partner: fact(name, [...rowSources(other), ...partner.enemy.sources ?? []]),
        partnerId: fact(other.subjectID), access: fact(other.access.level), buyer: fact(buyer),
        priority: fact(acute ? 3 : buyer <= 0 ? 2 : 1),
      });
    }
    if (outbound && start === leads.length) leads.push({
      resource: fact(resource, rowSources(self)), luxury: fact(luxury), outbound: fact(true),
      partner: fact(null), partnerId: fact(null), access: fact('exact'), buyer: fact(null), priority: fact(0),
    });
  }
  if (!leads.length) return undefined;
  // Keep resource order within a priority and rotate ties in the rule after publication.
  return fact(leads.sort((a, b) => Number(b.priority!.value) - Number(a.priority!.value)));
}
