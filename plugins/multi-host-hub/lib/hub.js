import { createCore } from "./core/runtime.js";
import { SCOPE } from "./core/constants.js";
import { HubError } from "./protocol/errors.js";

// src/hub.ts
function createHub(deps) {
	return createCore(deps);
}

export { HubError, SCOPE, createHub };