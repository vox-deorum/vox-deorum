/** Check how Embroidered Frieze chooses a scene for each story. */
import { describe, expect, it } from "vitest";
import { chooseScenes } from "../../../../newspaper/src/reader/embroidered-frieze.js";

describe("embroidered story scenes", () => {
  it("should not repeat a scene on a page, even when stories share a topic", () => {
    const scenes = chooseScenes(["science", "science", "science", "science", "science"]);
    expect(new Set(scenes).size).toBe(5);
  });

  it("should give every story a scene when its topic is unknown", () => {
    const scenes = chooseScenes([undefined, "gardening", "military"]);
    expect(scenes.every(scene => scene.length > 0)).toBe(true);
    expect(new Set(scenes).size).toBe(3);
  });
});
