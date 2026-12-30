/** Choose the embroidered scene that stands beside each Embroidered Frieze story. */

/** Scenes for each topic, best match first. Each scene is a drawing named in embroidered-frieze.css. */
const topicScenes: Readonly<Record<string, readonly string[]>> = {
  military: ["war", "smith"],
  congress: ["king"],
  politics: ["king"],
  science: ["comet", "smith", "plough"],
  religion: ["church"],
  culture: ["build", "church"],
  trade: ["cart", "ship"],
  economy: ["plough", "cart"],
  cities: ["town", "build"],
  domestic: ["king", "plough"],
  international: ["ship", "cart"],
};
const spareScenes = ["wood", "town", "cart", "plough", "ship"];

/** Return a scene for each story's topic, without repeating one on a page while others remain. */
export function chooseScenes(topics: readonly (string | undefined)[]): string[] {
  const used = new Set<string>();
  return topics.map(topic => {
    const choices = [...(topicScenes[topic ?? ""] ?? []), ...spareScenes];
    const scene = choices.find(candidate => !used.has(candidate)) ?? choices[0];
    used.add(scene);
    return scene;
  });
}
