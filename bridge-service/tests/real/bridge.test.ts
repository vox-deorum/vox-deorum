/** Smoke checks of the run's private Bridge Service, connected to its headless game. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

/** A value wrapped in the given number of tables, every other one an object. */
function mixedValue(depth: number): unknown {
  let value: unknown = 1;
  for (let level = 0; level < depth; level++) value = level % 2 ? [value] : { inner: value };
  return value;
}

/** The numbers 1 to count, each a separate argument. */
function numbers(count: number): unknown[] {
  return Array.from({ length: count }, (_, index) => index + 1);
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

/** `/lua/call` argument lists the DLL cannot read. */
const unreadableArgs = [
  { name: 'text over the limit', args: ['x'.repeat(530_000)] },
  { name: 'too many values', args: Array(30_000).fill(1) },
  { name: 'an argument nested too deeply', args: [nestedValue(40)] },
  { name: 'an argument nested past the second read', args: [nestedValue(300)] }
];

/** `/lua/call` argument lists just inside what the DLL can read, with the argument's length. */
const readableArgs = [
  { name: 'long text', args: ['x'.repeat(500_000)], length: 500_000 },
  { name: 'a long list', args: [Array(15_000).fill(1)], length: 15_000 }
];

/** The envelope of a request the DLL could not read. */
const unreadable = { success: false, error: { code: 'SERIALIZATION_ERROR' } };

describe('Real Bridge Smoke', () => {
  const bridge = request(realTierRun().bridge);
  const callback = new MockExternalService();

  /** Run Lua in the live game and return its value. */
  async function execute(script: string): Promise<any> {
    const response = await bridge.post('/lua/execute').send({ script }).expect(200);
    expect(response.body).toMatchObject({ success: true });
    return response.body.result;
  }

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

  it('keeps a string holding the frame delimiter whole in what the game sends', async () => {
    // Back-to-back delimiters share a `!`, and a raw control byte is invalid in JSON.
    // dll-connector.ts still escapes raw control bytes before JSON.parse, so the
    // control byte case checks that the string arrives unchanged end to end. It
    // would not catch a DLL that stopped escaping the byte.
    const text = 'a!@#$%^!@#$%^!b';
    expect(await execute(`return "${text}"`)).toBe(text);
    expect(await execute(`return "${text}" .. string.char(1)`)).toBe(`${text}\u0001`);

    const failed = await bridge.post('/lua/execute').send({ script: `error("${text}")` }).expect(200);
    expect(failed.body).toMatchObject({ success: false, error: { message: expect.stringContaining(text) } });

    const registration = { name: 'realSmokeDelimiter', url: callback.url, async: false, timeout: 5000 };
    await bridge.post('/external/register').send(registration).expect(200);
    try {
      expect(await execute(syncExternalCallScript('realSmokeDelimiter', text))).toBe(text);
      expect(callback.getLastRequest().args).toBe(text);
    } finally {
      await bridge.delete('/external/register/realSmokeDelimiter').expect(200);
    }

    // The next message still decodes.
    expect(await execute('return 42')).toBe(42);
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

  describe('oversized requests', () => {
    beforeAll(async () => {
      await execute(`
        Game.RegisterFunction("realSmokeCounted", function(value)
          realSmokeCalls = realSmokeCalls + 1
          return #value
        end)
      `);
    });

    beforeEach(async () => {
      await execute('realSmokeCalls = 0');
    });

    it.each(unreadableArgs)('answers a call with $name and runs nothing', async ({ args }) => {
      const response = await bridge.post('/lua/call').send({ function: 'realSmokeCounted', args }).expect(200);

      expect(response.body).toMatchObject(unreadable);
      expect(await execute('return realSmokeCalls')).toBe(0);
    });

    it.each(readableArgs)('runs a call with $name', async ({ args, length }) => {
      const response = await bridge.post('/lua/call').send({ function: 'realSmokeCounted', args }).expect(200);

      expect(response.body).toMatchObject({ success: true, result: length });
    });

    it('answers a script over the limit and runs none of it', async () => {
      const script = `realSmokeOversized = true --${'x'.repeat(530_000)}`;
      const response = await bridge.post('/lua/execute').send({ script }).expect(200);

      expect(response.body).toMatchObject(unreadable);
      expect(await execute('return realSmokeOversized == nil')).toBe(true);
    });

    it('fails only the unreadable entry of a batch', async () => {
      const calls = ['ab', 'x'.repeat(530_000), 'abc']
        .map((value) => ({ function: 'realSmokeCounted', args: [value] }));
      const response = await bridge.post('/lua/batch').send(calls).expect(200);

      expect(response.body.result.results).toMatchObject([
        { success: true, result: 2 },
        unreadable,
        { success: true, result: 3 }
      ]);
      expect(await execute('return realSmokeCalls')).toBe(2);
    });
  });

  describe('oversized results', () => {
    /** The answer for Lua that ran but whose result did not fit. */
    const tooLarge = { success: false, error: { code: 'RESULT_TOO_LARGE', message: expect.any(String) } };

    /** The same counted list, asked for through each route. */
    const routes = [
      { route: '/lua/execute', body: (length: number) => ({ script: `return realSmokeList(${length})` }) },
      { route: '/lua/call', body: (length: number) => ({ function: 'realSmokeList', args: [length] }) }
    ];

    /** The whole numbers from 1 to the given length. */
    function counting(length: number): number[] {
      return Array.from({ length }, (_, index) => index + 1);
    }

    beforeAll(async () => {
      await execute(`
        function realSmokeList(length)
          realSmokeListRuns = realSmokeListRuns + 1
          local list = {}
          for index = 1, length do list[index] = index end
          return list
        end
        Game.RegisterFunction("realSmokeList", realSmokeList)
      `);
    });

    beforeEach(async () => {
      await execute('realSmokeListRuns = 0');
    });

    it.each(routes)('fails a result too large for $route instead of cutting it short', async ({ route, body }) => {
      const before = await bridge.post(route).send(body(1_000)).expect(200);
      const large = await bridge.post(route).send(body(30_000)).expect(200);
      const after = await bridge.post(route).send(body(1_000)).expect(200);

      expect(before.body).toMatchObject({ success: true });
      expect(before.body.result).toEqual(counting(1_000));
      expect(large.body).toMatchObject(tooLarge);
      expect(large.body).not.toHaveProperty('result');
      expect(after.body).toMatchObject({ success: true });
      expect(after.body.result).toEqual(counting(1_000));
      expect(await execute('return realSmokeListRuns')).toBe(3);
    });

    it('fails only the oversized entry of a batch', async () => {
      const calls = [2, 30_000, 3].map((length) => ({ function: 'realSmokeList', args: [length] }));
      const response = await bridge.post('/lua/batch').send(calls).expect(200);
      const results = response.body.result.results;

      expect(results).toMatchObject([
        { success: true, result: counting(2) },
        tooLarge,
        { success: true, result: counting(3) }
      ]);
      expect(results[1]).not.toHaveProperty('result');
      expect(await execute('return realSmokeListRuns')).toBe(3);
    });

    it('returns no values and several values after an overflow', async () => {
      const large = await bridge.post('/lua/execute').send({ script: 'return realSmokeList(30000)' }).expect(200);
      expect(large.body).toMatchObject(tooLarge);

      const none = await bridge.post('/lua/execute').send({ script: 'return' }).expect(200);
      expect(none.body).toMatchObject({ success: true });
      expect(none.body).not.toHaveProperty('result');

      expect(await execute('return 1, 2')).toEqual([1, 2]);
    });
  });

  describe('arguments and the Lua stack', () => {
    /** The refusal of a call whose arguments do not fit the Lua stack. */
    const noRoom = {
      success: false,
      error: { code: 'SERIALIZATION_ERROR', message: expect.stringMatching(/argument/i) }
    };

    /** Call the summarizing function with the given arguments. */
    async function call(args: unknown[]): Promise<any> {
      const response = await bridge.post('/lua/call').send({ function: 'realSmokeStack', args }).expect(200);
      return response.body;
    }

    beforeAll(async () => {
      // The summary stays small, so these checks never depend on deep return conversion
      await execute(`
        Game.RegisterFunction("realSmokeStack", function(...)
          realSmokeCalls = realSmokeCalls + 1
          local values, count = {...}, select("#", ...)
          local seen, ordered, depth, leaf = 0, 0, nil, nil
          for index = 1, count do
            local value = values[index]
            if type(value) == "number" then
              seen = seen + 1
              if value == seen then ordered = ordered + 1 end
            else
              depth, leaf = 0, value
              while type(leaf) == "table" do depth, leaf = depth + 1, leaf[1] or leaf.inner end
            end
          end
          return { count = count, ordered = ordered, depth = depth, leaf = leaf }
        end)
      `);
    });

    beforeEach(async () => {
      await execute('realSmokeCalls = 0');
    });

    it('runs a call with many arguments and a deeply nested one', async () => {
      expect(await call([...numbers(200), mixedValue(30)])).toMatchObject({
        success: true,
        result: { count: 201, ordered: 200, depth: 30, leaf: 1 }
      });
      expect(await call(numbers(2))).toMatchObject({ success: true, result: { count: 2, ordered: 2 } });
    });

    it('refuses more arguments than Lua holds and runs nothing', async () => {
      expect(await call(numbers(10_000))).toMatchObject(noRoom);
      expect(await execute('return realSmokeCalls')).toBe(0);
      expect(await call(numbers(2))).toMatchObject({ success: true, result: { count: 2, ordered: 2 } });
    });

    it('fails only the over-limit entry of a batch', async () => {
      const calls = [numbers(2), numbers(10_000), numbers(3)]
        .map((args) => ({ function: 'realSmokeStack', args }));
      const response = await bridge.post('/lua/batch').send(calls).expect(200);

      expect(response.body.result.results).toMatchObject([
        { success: true, result: { count: 2 } },
        noRoom,
        { success: true, result: { count: 3 } }
      ]);
      expect(await execute('return realSmokeCalls')).toBe(2);
    });

    it('counts the space nesting needs after the arguments already pushed', async () => {
      expect(await call([mixedValue(30), ...numbers(7950)])).toMatchObject({
        success: true,
        result: { count: 7951, ordered: 7950, depth: 30, leaf: 1 }
      });
      expect(await call([...numbers(7950), mixedValue(30)])).toMatchObject(noRoom);
      expect(await execute('return realSmokeCalls')).toBe(1);
      expect(await call(numbers(2))).toMatchObject({ success: true, result: { count: 2, ordered: 2 } });
    });
  });

  describe('external answers', () => {
    /** A second endpoint, slow enough for a queued callback to arrive while it is awaited. */
    const slow = new MockExternalService();

    beforeAll(async () => {
      await slow.start();
      for (const [name, url] of [['realSmokeAnswer', callback.url], ['realSmokeSlowAnswer', slow.url]]) {
        const registration = { name, url, async: true, timeout: 5000 };
        const registered = await bridge.post('/external/register').send(registration).expect(200);
        expect(registered.body).toMatchObject({ success: true });
      }
      await execute(`
        function realSmokeDescribe(result, message)
          local depth = 0
          while type(result) == "table" do depth, result = depth + 1, result[1] end
          return { error = message, depth = depth, leaf = result }
        end
      `);
    });

    afterAll(async () => {
      callback.reset();
      await bridge.delete('/external/register/realSmokeAnswer').expect(200);
      await bridge.delete('/external/register/realSmokeSlowAnswer').expect(200);
      await slow.stop();
    });

    it('delivers a deeply nested result to a waiting call and a callback', async () => {
      callback.setResponse({ success: true, result: nestedValue(30) });

      expect(await execute('return realSmokeDescribe(Game.CallExternal("realSmokeAnswer"))'))
        .toEqual({ depth: 30, leaf: 1 });

      await execute(`
        realSmokeReplies, realSmokeReply = 0, false
        Game.CallExternal("realSmokeAnswer", function(result, message)
          realSmokeReplies = realSmokeReplies + 1
          realSmokeReply = realSmokeDescribe(result, message)
        end)
      `);
      await expect.poll(() => execute('return { count = realSmokeReplies, reply = realSmokeReply }'), { timeout: 5000 })
        .toEqual({ count: 1, reply: { depth: 30, leaf: 1 } });
    });

    it('refuses a deep result to a crowded waiting call and still delivers a queued callback', async () => {
      const answer = { success: true, result: nestedValue(30) };
      callback.setResponse(answer);
      slow.setResponse(answer);
      slow.setResponseDelay(300);

      // The waiting call keeps its 7,950 arguments on the stack while it drains both answers
      const outcome = await execute(`
        realSmokeReplies, realSmokeReply = 0, false
        Game.CallExternal("realSmokeAnswer", function(result, message)
          realSmokeReplies = realSmokeReplies + 1
          realSmokeReply = realSmokeDescribe(result, message)
        end)
        local values = {}
        for index = 1, 7950 do values[index] = index end
        local waited = realSmokeDescribe(Game.CallExternal("realSmokeSlowAnswer", unpack(values)))
        return { waited = waited, count = realSmokeReplies, reply = realSmokeReply }
      `);

      expect(slow.getCallCount()).toBe(1);
      expect(outcome).toEqual({
        waited: { error: 'SERIALIZATION_ERROR', depth: 0 },
        count: 1,
        reply: { depth: 30, leaf: 1 }
      });
      expect(await execute('return realSmokeDescribe(Game.CallExternal("realSmokeAnswer"))'))
        .toEqual({ depth: 30, leaf: 1 });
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
