// src/project-merge.ts
const name = "multi-host-hub-project-merge";
const inject = [];
function apply(ctx) {
	ctx.effect(() => ctx.provide("multiHostProjectMerge", { enabled: true }), "multi-host-hub-project-merge: multiHostProjectMerge service");
}

export { apply, inject, name };