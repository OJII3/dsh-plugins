import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// src/completion-report.ts
const PROVIDER_NAME = "completion-report";
const FALLBACK_NAME = "completion-report";
const FALLBACK_DESCRIPTION = "Write a completion report when a task changes code or repository state.";
const SKILL_URL = new URL("../assets/completion-report/SKILL.md", import.meta.url);
const SKILL_PATH = fileURLToPath(SKILL_URL);
const RESOURCE_BASE = {
	kind: "directory",
	path: fileURLToPath(new URL("../assets/completion-report/", import.meta.url))
};
const INVOCATION = {
	modelInvocable: true,
	userInvocable: true
};
function parseFrontmatter(source) {
	const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
	if (match === null) return {
		data: {},
		body: source.trim()
	};
	const data = {};
	for (const line of (match[1] ?? "").split(/\r?\n/)) {
		const field = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
		if (field === null) continue;
		const key = field[1];
		const raw = field[2];
		if (key === void 0 || raw === void 0) continue;
		let value = raw.trim();
		if (value.length >= 2 && (value.startsWith("\"") && value.endsWith("\"") || value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
		if (value !== "") data[key] = value;
	}
	return {
		data,
		body: source.slice(match[0].length).trim()
	};
}
function skillFields(data) {
	return {
		name: data.name ?? FALLBACK_NAME,
		description: data.description ?? FALLBACK_DESCRIPTION
	};
}
function createCandidate(name, description) {
	return {
		name,
		description,
		invocation: INVOCATION,
		provider: PROVIDER_NAME,
		source: "bundled",
		resourceBase: RESOURCE_BASE,
		path: SKILL_PATH,
		rank: 600,
		locator: SKILL_URL
	};
}
const provider = {
	name: PROVIDER_NAME,
	async list() {
		let data = {};
		try {
			data = parseFrontmatter(await readFile(SKILL_URL, "utf8")).data;
		} catch {
			data = {};
		}
		const { name, description } = skillFields(data);
		return [createCandidate(name, description)];
	},
	async get() {
		let source;
		try {
			source = await readFile(SKILL_URL, "utf8");
		} catch (error) {
			if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
			throw error;
		}
		const { data, body } = parseFrontmatter(source);
		const { name, description } = skillFields(data);
		return {
			name,
			description,
			invocation: INVOCATION,
			provider: PROVIDER_NAME,
			source: "bundled",
			resourceBase: RESOURCE_BASE,
			path: SKILL_PATH,
			content: body
		};
	}
};
const name = "completion-report";
const inject = ["skills"];
function apply(ctx) {
	ctx.skills.registerProvider(() => provider);
}

export { apply, inject, name };