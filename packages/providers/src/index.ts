export * from "./interface.js";
export * from "./catalog.js";
export * from "./adapters/antigravity.js";

import { AntigravityAdapter } from "./adapters/antigravity.js";
import { PROVIDER_CATALOG } from "./catalog.js";

export const antigravityAdapter = new AntigravityAdapter(PROVIDER_CATALOG[0]!, []);
