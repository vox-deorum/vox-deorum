/**
 * @module game/save-game
 *
 * Saves the game that the player has open in Civ V, through the scripts that the Bridge can run there.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createLogger } from '../utils/logger.js';
import { getCiv5UserFilePath } from './civ5-user-files.js';

const logger = createLogger('SaveGame');
/** A huge game saves in about two seconds. */
const saveWaitMs = 15_000;

/** Name the save, or return nothing outside the player's turn, when a save may not load cleanly. */
const nameScript = `
local player = Players[Game.GetActivePlayer()]
if not player:IsTurnActive() then return '' end
return 'Vox Deorum, ' .. player:GetCivilizationShortDescription() .. ', turn ' .. Game.GetGameTurn()`;

/**
 * Save on the next frame, because saving from the script channel's own thread can hang Civ V. The save is
 * written when the call returns, which the script then notes for VD to read. A later attempt replaces one
 * that has not run yet.
 */
const saveScript = (name: string) => `
local attempt, name = {}, ${JSON.stringify(name)}
VoxDeorumSave = attempt
local function save()
  Events.LocalMachineAppUpdate.Remove(save)
  if VoxDeorumSave ~= attempt or attempt.ran then return end
  attempt.ran = true
  if not Players[Game.GetActivePlayer()]:IsTurnActive() then return end
  UI.SaveGame(name)
  attempt.saved = name
end
Events.LocalMachineAppUpdate.Add(save)
return true`;

/** Run a script in Civ V and return its answer. */
async function runScript(bridge: string, script: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`${bridge}/lua/execute`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ script, target: 'client' }), signal,
  });
  const answer = await response.json() as { success: boolean; result?: unknown; error?: { message?: string } };
  if (!answer.success || answer.result === undefined) throw new Error(answer.error?.message ?? 'Civ V gave no answer');
  return answer.result;
}

/** Whether a save is complete. Civ V can give up in the middle of one without a word, but it ends every whole one alike. */
async function isWhole(path: string): Promise<boolean> {
  return (await readFile(path)).subarray(-4).equals(Buffer.from([0x00, 0x00, 0xff, 0xff]));
}

/** Save the open game under a new name. Returns the name, or what to tell the player when it was not saved. */
export async function saveOpenGame(bridge: string | undefined): Promise<{ name: string } | { problem: string }> {
  try {
    if (!bridge) throw new Error('The Bridge is not running');
    const signal = AbortSignal.timeout(saveWaitMs);
    const title = String(await runScript(bridge, nameScript, signal)).replace(/[\\/:*?"<>|]/g, '');
    if (!title) return { problem: 'Other players are still moving.' };

    const folder = await getCiv5UserFilePath(join('ModdedSaves', 'single'));
    const path = (name: string) => join(folder, `${name}.Civ5Save`);
    let name = title;
    for (let copy = 2; existsSync(path(name)); copy++) name = `${title} (${copy})`;

    await runScript(bridge, saveScript(name), signal);
    while (await runScript(bridge, "return VoxDeorumSave.saved or ''", signal) !== name) await delay(500, undefined, { signal });
    if (!await isWhole(path(name))) throw new Error(`Civ V did not finish the save named ${name}`);
    return { name };
  } catch (error) {
    logger.warn('Could not save the game', { error });
    return { problem: 'You can save it in Civ V.' };
  }
}
