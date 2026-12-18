import { describe, expect, it, vi } from 'vitest';
import { checkWine32, wineEnvironment } from '../../../src/portable/wine.js';

describe('checkWine32', () => {
  it('runs a 32-bit program in the package prefix and passes when Wine can', async () => {
    const run = vi.fn(async () => '');
    const env = wineEnvironment('/vd root');
    expect(await checkWine32(env, run)).toBeUndefined();
    expect(run).toHaveBeenCalledWith('wine', ['C:\\windows\\syswow64\\cmd.exe', '/c', 'exit'], env);
    expect(env.WINEPREFIX).toMatch(/vd root[\\/]\.wine$/);
  });

  it('names the missing 32-bit loader with the apt command that installs it', async () => {
    const run = vi.fn(async () => {
      throw new Error('wine C:\\windows\\syswow64\\cmd.exe failed: it looks like wine32 is missing, you should install it.');
    });
    const problem = await checkWine32(wineEnvironment('/vd'), run);
    expect(problem?.problem).toMatch(/32-bit.*wine32 is missing/);
    expect(problem?.fix).toMatch(/dpkg --add-architecture i386 && sudo apt update && sudo apt install -y wine32:i386/);
    expect(problem?.fix).toMatch(/bash setup\.sh/);
  });
});
