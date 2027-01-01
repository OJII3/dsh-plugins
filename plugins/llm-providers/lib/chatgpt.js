import z from "@deepseek-ai/schemastery";
import { Config as Config$1, apply as apply$1, inject } from "@deepseek-ai/dsh-llm-pi-ai/provider";

// src/chatgpt.ts
const name = "chatgpt-provider";
const profileFields = { ...Config$1.dict };
delete profileFields["provider"];
const Config = z.object(profileFields);
function apply(ctx, config) {
	apply$1(ctx, {
		...config,
		provider: "openai"
	});
}

export { Config, apply, inject, name };