/**
 * @module strategist/direct/modules
 *
 * The modules of the direct strategist.
 */

import type { DirectModule } from "./module.js";

/** Look at the map and at other civilizations. */
const viewModule: DirectModule = {
  viewTools: ["get-map-area", "measure-distance", "get-front", "compare-strength"],
};

/** Every module. */
export const directModules: DirectModule[] = [
  viewModule,
];
