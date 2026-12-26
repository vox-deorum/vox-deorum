/** Smoke checks of the run's private Bridge Service, connected to its headless game. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { realTierRun } from '../../../scripts/tests/real-tier-mcp.js';
import { MockExternalService } from '../test-utils/mock-external-service.js';

/** Lua that makes a blocking external call and returns its result. */
function syncExternalCallScript(functionName: string, payload: string): string {
  return `
    local result, message = Game.CallExternal("${functionName}", "${payload}")
    if result == nil then
      return message or "CALL_FAILED"
    end
    return result
  `;
}

/** A value wrapped in the given number of arrays. */
function nestedValue(depth: number): unknown {
  let value: unknown = 1;
  for (let level = 0; level < depth; level++) value = [value];
  return value;
}

/** A failure answer whose message is the given length. */
function failureAnswer(messageLength: number): object {
  return { success: false, error: { code: 'CALL_FAILED', message: 'x'.repeat(messageLength) } };
}

/** External answers on each side of what the DLL can parse, with what Lua should receive. */
const externalAnswers = [
  { name: 'a result under the limit', answer: { success: true, result: 'x'.repeat(500_000) }, expected: { length: 500_000 } },
  { name: 'a result over the limit', answer: { success: true, result: 'x'.repeat(530_000) }, expected: { error: 'SERIALIZATION_ERROR' } },
  { name: 'a list with too many values', answer: { success: true, result: Array(30_000).fill(1) }, expected: { error: 'SERIALIZATION_ERROR' } },
  { name: 'a result nested too deeply', answer: { success: true, result: nestedValue(40) }, expected: { error: 'SERIALIZATION_ERROR' } },
  { name: 'an oversized failure', answer: failureAnswer(600_000), expected: { error: 'CALL_FAILED' } },
  { name: 'a small failure', answer: failureAnswer(4), expected: { error: 'CALL_FAILED' } }
];

describe('Real Bridge Smoke', () => {
  const bridge = request(realTierRun().bridge);
  const callback = new MockExternalService();

  beforeAll(async () => {
    await callback.start();
  });

  afterAll(async () => {
    await callback.stop();
  });

  it('reports health and serializes Lua return values through the live bridge', async () => {
    const health = await bridge.get('/health').expect(200);
    expect(health.body).toMatchObject({
      success: true,
      result: { success: true, dll_connected: true }
    });

    const scalar = await bridge
      .post('/lua/execute')
      .send({ script: 'return 42' })
      .expect(200);
    expect(scalar.body).toMatchObject({ success: true, result: 42 });

    const nestedScript = `
      return { name = "RealPlayer", score = 42, active = true,
        traits = {"Expansionist", "Diplomat"}, capital = { name = "Kyoto", population = 7 } }
    `;
    const nested = await bridge
      .post('/lua/execute')
      .send({ script: nestedScript })
      .expect(200);
    expect(nested.body).toMatchObject({
      success: true,
      result: {
        name: 'RealPlayer',
        score: 42,
        active: true,
        traits: ['Expansionist', 'Diplomat'],
        capital: { name: 'Kyoto', population: 7 }
      }
    });
  });

  it('calls a registered Lua function with arguments over 256 KiB', async () => {
    await bridge
      .post('/lua/execute')
      .send({ script: 'Game.RegisterFunction("realSmokeLength", function(text) return string.len(text) end)' })
      .expect(200);

    const response = await bridge
      .post('/lua/call')
      .send({ function: 'realSmokeLength', args: ['x'.repeat(300_000)] })
      .expect(200);

    expect(response.body).toMatchObject({ success: true, result: 300_000 });
  });

  it('registers and calls an external function through the live bridge', async () => {
    const registration = {
      name: 'realSmokeExternal',
      url: callback.url,
      async: false,
      timeout: 5000
    };
    const registered = await bridge.post('/external/register').send(registration).expect(200);
    expect(registered.body).toMatchObject({ success: true });

    try {
      const response = await bridge
        .post('/lua/execute')
        .send({ script: syncExternalCallScript('realSmokeExternal', 'smoke-payload') })
        .expect(200);

      expect(response.body).toMatchObject({ success: true, result: 'smoke-payload' });
      expect(callback.getCallCount()).toBe(1);
    } finally {
      await bridge.delete('/external/register/realSmokeExternal').expect(200);
    }
  });

  it('reports a syntax error in a Lua script', async () => {
    const response = await bridge
      .post('/lua/execute')
      .send({ script: 'local x = ; return x' })
      .expect(200);

    expect(response.body).toMatchObject({
      success: false,
      error: { code: 'LUA_EXECUTION_ERROR' }
    });
    expect(typeof response.body.error.message).toBe('string');
  });

  describe('external answers', () => {
    /** Run Lua in the live game and return its value. */
    async function execute(script: string): Promise<any> {
      const response = await bridge.post('/lua/execute').send({ script }).expect(200);
      expect(response.body).toMatchObject({ success: true });
      return response.body.result;
    }

    beforeAll(async () => {
      const registration = { name: 'realSmokeAnswer', url: callback.url, async: true, timeout: 5000 };
      const registered = await bridge.post('/external/register').send(registration).expect(200);
      expect(registered.body).toMatchObject({ success: true });
    });

    afterAll(async () => {
      callback.reset();
      await bridge.delete('/external/register/realSmokeAnswer').expect(200);
    });

    it.each(externalAnswers)('ends a waiting call and a callback for $name', async ({ answer, expected }) => {
      callback.setResponse(answer);

      const waited = await execute(`
        local result, message = Game.CallExternal("realSmokeAnswer")
        return { error = message, length = result and #result }
      `);
      expect(waited).toEqual(expected);

      await execute(`
        realSmokeReply = { count = 0 }
        Game.CallExternal("realSmokeAnswer", function(result, message)
          realSmokeReply.count = realSmokeReply.count + 1
          realSmokeReply.error = message
          realSmokeReply.length = result and #result
        end)
        return true
      `);
      await expect.poll(() => execute('return realSmokeReply'), { timeout: 5000 })
        .toEqual({ count: 1, ...expected });
    });
  });
});
