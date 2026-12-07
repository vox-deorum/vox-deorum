import type { Selectable } from 'kysely';
import type { GameEvent } from '../../knowledge/schema/timed.js';

type EventRow = Selectable<GameEvent>;
const eventIndexes = new WeakMap<readonly EventRow[], ReadonlyMap<number, EventRow>>();

/** Match the consecutive combat hooks in recorder order, for either a live or lethal capture. */
export function combatPair(row: EventRow, events: readonly EventRow[] | undefined) {
  if (!events || (row.Type !== 'UnitCaptured' && row.Type !== 'UnitKilledInCombat')) return undefined;
  let index = eventIndexes.get(events);
  if (!index) {
    index = new Map(events.map(event => [event.ID, event]));
    eventIndexes.set(events, index);
  }
  const capture = row.Type === 'UnitCaptured' ? row : index.get(row.ID - 1);
  const kill = row.Type === 'UnitKilledInCombat' ? row : index.get(row.ID + 1);
  if (capture?.Type !== 'UnitCaptured' || kill?.Type !== 'UnitKilledInCombat' || capture.Turn !== kill.Turn) return undefined;
  const { WasKilled, CaptureType, NewOwnerID, OldOwnerID, CapturingUnitID } = capture.Payload;
  const { KillerPlayerID, KilledPlayerID, KillingUnitID } = kill.Payload;
  // The recorder stores both combat forms as "Combat". A raw 1 uses a unit type instead of a unit ID.
  if ((CaptureType !== 0 && CaptureType !== 'Combat') ||
    typeof KillingUnitID !== 'number' || !Number.isSafeInteger(KillingUnitID) || KillingUnitID < 0 ||
    typeof NewOwnerID !== 'number' || typeof OldOwnerID !== 'number' ||
    NewOwnerID !== KillerPlayerID || OldOwnerID !== KilledPlayerID || CapturingUnitID !== KillingUnitID) return undefined;
  if (WasKilled === true || WasKilled === 1) return { capture, kill, lethal: true };
  if (WasKilled === false || WasKilled === 0) return { capture, kill, lethal: false };
  return undefined;
}
