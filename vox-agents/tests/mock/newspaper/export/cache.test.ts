/** Verify atomic bundle cache publication, invalidation, and bounded eviction. */
import { createNewspaperBundle } from "../../../helpers/newspaper-fixtures.js";
import { deferred } from "../../../helpers/deferred.js";
import { bundleTextures, resolveBundleAsset } from "../../../../src/newspaper/export/bundle-assets.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NewspaperCache } from "../../../../src/newspaper/export/cache.js";
import type { RenderBundle } from "../../../../src/newspaper/contracts/render.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "vd-newspaper-cache-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Create one minimal legacy BC1 texture with an exact payload. */
function createBc1Dds(width: number, height: number): Buffer {
  const payloadBytes = Math.ceil(width / 4) * Math.ceil(height / 4) * 8;
  const buffer = Buffer.alloc(128 + payloadBytes);
  buffer.writeUInt32LE(0x20534444, 0);
  buffer.writeUInt32LE(124, 4);
  buffer.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, 8);
  buffer.writeUInt32LE(height, 12);
  buffer.writeUInt32LE(width, 16);
  buffer.writeUInt32LE(payloadBytes, 20);
  buffer.writeUInt32LE(0, 24);
  buffer.writeUInt32LE(1, 28);
  buffer.writeUInt32LE(32, 76);
  buffer.writeUInt32LE(0x4, 80);
  buffer.writeUInt32LE(0x31545844, 84);
  buffer.writeUInt32LE(0x1000, 108);
  buffer.writeUInt32LE(0, 112);
  return buffer;
}

/** Render a complete bundle into the staging directory supplied by the cache. */
async function renderBundle(directory: string, bundle = createNewspaperBundle()): Promise<RenderBundle> {
  for (const [name, size] of bundleTextures(bundle)) {
    await writeFile(resolveBundleAsset(directory, name), createBc1Dds(size.width, size.height));
  }
  return bundle;
}

/** Sum every file in one bundle directory. */
async function bundleBytes(key: string): Promise<number> {
  const directory = path.join(root, key);
  let bytes = 0;
  for (const file of await readdir(directory)) {
    bytes += (await stat(path.join(directory, file))).size;
  }
  return bytes;
}

/** Backdate the manifest so eviction order is independent of filesystem clock precision. */
function setLastRead(key: string, time: number): Promise<void> {
  return utimes(path.join(root, key, "manifest.json"), new Date(time), new Date(time));
}

describe("newspaper cache publication", () => {
  it("should replace bundles with the wrong identity or profile, corrupt manifest, or missing texture", async () => {
    const cache = new NewspaperCache(root);
    const bundle = createNewspaperBundle();
    const { issueId, campaignId, timelineId, designId, designVersion, profile } = bundle;
    const expected = { issueId, campaignId, timelineId, designId, designVersion, profile };
    const wrongIssue = { ...bundle, issueId: "different-issue" };
    for (const [digit, entry, complete] of [
      ["9", wrongIssue, true],
      ["8", { ...bundle, profile: { ...profile, textScale: 2 } }, true],
      ["b", undefined, false],
      ["c", bundle, false],
    ] as const) {
      const key = digit.repeat(64);
      const directory = path.join(root, key);
      await mkdir(directory);
      await writeFile(path.join(directory, "manifest.json"), entry ? JSON.stringify(entry) : "{not json");
      if (complete) await renderBundle(directory, entry);
      if (entry === wrongIssue) {
        await expect(cache.getOrCreate(key, dir => renderBundle(dir, wrongIssue), expected)).rejects.toThrow();
      }

      const replacement = await cache.getOrCreate(key, renderBundle, expected);
      expect(replacement.bundle).toMatchObject({ issueId: "issue-1", profile: { textScale: 1 } });
      expect((await readFile(path.join(replacement.directory, "page-0.dds"))).subarray(0, 4).toString("ascii")).toBe("DDS ");
      expect(await cache.read(key, expected)).toEqual(replacement);
    }
  });

  it("should keep the old pin until the new bundle is published and pinned", async () => {
    // Under this budget, only the current write and the pin survive eviction.
    const cache = new NewspaperCache(root, 1);
    const previous = "6".repeat(64);
    const key = "7".repeat(64);
    const pressure = "8".repeat(64);
    await cache.getOrCreate(previous, renderBundle);
    await cache.pin(previous);

    const started = deferred();
    const finish = deferred();
    const publication = cache.getOrCreate(key, async directory => {
      started.resolve();
      await finish.promise;
      return renderBundle(directory);
    });
    const pin = cache.pin(key);
    const reopened = new NewspaperCache(root, 1);
    try {
      await started.promise;
      await reopened.getOrCreate(pressure, renderBundle);
      expect(await reopened.read(previous)).toBeDefined();
      expect(await reopened.read(key)).toBeUndefined();
    } finally {
      finish.resolve();
      await Promise.all([publication, pin]);
    }
    await reopened.getOrCreate(pressure, renderBundle);
    expect(await reopened.read(key)).toEqual(await publication);
    expect(await reopened.read(previous)).toBeUndefined();
  });

  it("should publish a complete bundle and reuse it without rendering again", async () => {
    const cache = new NewspaperCache(root);
    const key = "a".repeat(64);
    const first = await cache.getOrCreate(key, renderBundle);
    expect(await cache.read(key)).toEqual(first);
    expect(first.bundle).toMatchObject({ issueId: "issue-1", pages: [{ pageId: "front", strips: [{ fileName: "page-0.dds" }] }] });
    expect((await readFile(path.join(first.directory, "page-0.dds"))).subarray(0, 4).toString("ascii")).toBe("DDS ");

    const second = await cache.getOrCreate(key, async () => {
      throw new Error("A readable bundle should be reused");
    });
    expect(second).toEqual(first);
  });

  it("should remove staged output and leave no published entry after a failure", async () => {
    const cache = new NewspaperCache(root);
    const key = "d".repeat(64);

    await expect(
      cache.getOrCreate(key, async (directory) => {
        await writeFile(path.join(directory, "header-0.dds"), createBc1Dds(144, 40));
        return createNewspaperBundle();
      }),
    ).rejects.toThrow();
    expect(await cache.read(key)).toBeUndefined();
    expect(await readdir(root)).toEqual([]);

    expect(await cache.getOrCreate(key, renderBundle)).toEqual(await cache.read(key));
  });

  it("should evict the least recently used bundle", async () => {
    const keyA = "1".repeat(64);
    const keyB = "2".repeat(64);
    const keyC = "3".repeat(64);
    const cache = new NewspaperCache(root, 1024 * 1024);
    await cache.getOrCreate(keyA, renderBundle);
    await cache.getOrCreate(keyB, renderBundle);
    const maxBytes = (await bundleBytes(keyA)) + (await bundleBytes(keyB));

    await setLastRead(keyA, 1_000);
    await setLastRead(keyB, 2_000);
    expect(await cache.read(keyA)).toBeDefined();

    const tighter = new NewspaperCache(root, maxBytes);
    await tighter.getOrCreate(keyC, renderBundle);

    expect(await tighter.read(keyA)).toBeDefined();
    expect(await tighter.read(keyB)).toBeUndefined();
    expect(await tighter.read(keyC)).toBeDefined();
  });

  it("should honor the latest fixture pin from a later cache instance", async () => {
    const keyA = "a".repeat(64);
    const keyB = "b".repeat(64);
    const keyC = "c".repeat(64);
    const first = new NewspaperCache(root, 1024 * 1024);
    await first.getOrCreate(keyA, renderBundle);
    await first.getOrCreate(keyB, renderBundle);
    await first.pin(keyA);

    const second = new NewspaperCache(root, 1024 * 1024);
    await second.pin(keyB);
    await setLastRead(keyA, 2_000);
    await setLastRead(keyB, 1_000);
    const maxBytes = (await bundleBytes(keyA)) + (await bundleBytes(keyB));
    const third = new NewspaperCache(root, maxBytes);
    await third.getOrCreate(keyC, renderBundle);

    expect(await third.read(keyA)).toBeUndefined();
    expect(await third.read(keyB)).toBeDefined();
    expect(await third.read(keyC)).toBeDefined();
  });
});
