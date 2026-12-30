import { createCore } from "./core/runtime.js";
import { SCOPE } from "./core/constants.js";
import { HubError } from "./protocol/errors.js";

// src/hub.ts
/**
* Host-side multi-host hub facade. The core modules under `core/` persist
* host entries, monitor remote hosts, authenticate to hosts behind Cloudflare
* Access, aggregate Session lists and read-state notifications, and expose the
* `multiHostHub` service.
*/
function createHub(deps) {
	return createCore(deps);
}

export { HubError, SCOPE, createHub };