import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../../src/index.js';
import config from '../../src/utils/config.js';
import { TestServer } from '../test-utils/helpers.js';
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

describe('Real Bridge Smoke', () => {
  const testServer = new TestServer();
  const callback = new MockExternalService();

  beforeAll(async () => {
    await callback.start();
    await testServer.start(app, config.rest.port, config.rest.host);
  });

  afterAll(async () => {
    await testServer.stop();
    await callback.stop();
  });

  it('reports health and serializes Lua return values through the live bridge', async () => {
    const health = await request(app).get('/health').expect(200);
    expect(health.body).toMatchObject({
      success: true,
      result: { success: true, dll_connected: true }
    });

    const scalar = await request(app)
      .post('/lua/execute')
      .send({ script: 'return 42' })
      .expect(200);
    expect(scalar.body).toMatchObject({ success: true, result: 42 });

    const nestedScript = `
      return { name = "RealPlayer", score = 42, active = true,
        traits = {"Expansionist", "Diplomat"}, capital = { name = "Kyoto", population = 7 } }
    `;
    const nested = await request(app)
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

  it('registers and calls an external function through the live bridge', async () => {
    const registration = {
      name: 'realSmokeExternal',
      url: callback.url,
      async: false,
      timeout: 5000
    };
    const registered = await request(app).post('/external/register').send(registration).expect(200);
    expect(registered.body).toMatchObject({ success: true });

    try {
      const response = await request(app)
        .post('/lua/execute')
        .send({ script: syncExternalCallScript('realSmokeExternal', 'smoke-payload') })
        .expect(200);

      expect(response.body).toMatchObject({ success: true, result: 'smoke-payload' });
    } finally {
      await request(app).delete('/external/register/realSmokeExternal').expect(200);
    }
  });

  it('reports a syntax error in a Lua script', async () => {
    const response = await request(app)
      .post('/lua/execute')
      .send({ script: 'local x = ; return x' })
      .expect(200);

    expect(response.body).toMatchObject({
      success: false,
      error: { code: 'LUA_EXECUTION_ERROR' }
    });
    expect(typeof response.body.error.message).toBe('string');
  });
});
