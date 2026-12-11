import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { getPlayerInformations } from '../../../../src/knowledge/getters/player-information.js';

let store: Awaited<ReturnType<typeof setupStore>>;

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  store = await setupStore();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

// The live collector omits seats that were never occupied, such as seat 1 here.
const activePlayers = [
  { Key: 0, TeamID: 0, Civilization: 'Rome', Leader: 'Augustus', IsHuman: 1, IsMajor: 1 },
  { Key: 2, TeamID: 2, Civilization: 'Egypt', Leader: 'Ramesses', IsHuman: 0, IsMajor: 1 },
];

describe('getPlayerInformations', () => {
  it('returns no identities and saves nothing after a failed or malformed Lua reply', async () => {
    for (const reply of [
      { success: false, result: activePlayers },
      { success: true, result: { Civilization: 'Rome' } },
    ]) {
      vi.mocked(LuaFunction.prototype.execute).mockResolvedValueOnce(reply);
      expect(await getPlayerInformations()).toEqual([]);
      expect(await store.getAllPublicKnowledge('PlayerInformations')).toEqual([]);
    }
  });

  it('returns active identities without writing on request, and saves them by default', async () => {
    vi.mocked(LuaFunction.prototype.execute).mockResolvedValue({ success: true, result: activePlayers });

    const noSave = await getPlayerInformations(false);
    expect(noSave).toEqual([
      { Key: 0, TeamID: 0, Civilization: 'Rome', Leader: 'Augustus', IsHuman: 1, IsMajor: 1 },
      { Key: 2, TeamID: 2, Civilization: 'Egypt', Leader: 'Ramesses', IsHuman: 0, IsMajor: 1 },
    ]);
    expect(await store.getAllPublicKnowledge('PlayerInformations')).toEqual([]);

    expect(await getPlayerInformations()).toEqual(noSave);
    expect(await store.getPublicKnowledge('PlayerInformations', 0)).toMatchObject({
      Key: 0, Civilization: 'Rome', Leader: 'Augustus', IsHuman: 1,
    });
    expect(await store.getPublicKnowledge('PlayerInformations', 2)).toMatchObject({
      Key: 2, Civilization: 'Egypt', Leader: 'Ramesses', IsHuman: 0,
    });
  });
});
