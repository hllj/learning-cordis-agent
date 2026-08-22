import OpenAI from "openai";
import type { Context } from "@deepseek-ai/cordis";
import { getLLMConfig, type LLMConfig } from "../config.js";

/** Contract for a chat-completion provider — resolved at runtime via `ctx.llm`. */
export interface LLM {
    chat(
        messages: OpenAI.Chat.ChatCompletionMessageParam[],
        tools?: OpenAI.Chat.ChatCompletionTool[],
    ): Promise<OpenAI.Chat.ChatCompletion>;
}

export class LLMService implements LLM {
    private client: OpenAI;

    constructor(private config: LLMConfig = getLLMConfig()) {
        this.client = new OpenAI({
            apiKey: config.apiKey,
            baseURL: config.baseUrl,
        });
    }

    async chat(
        messages: OpenAI.Chat.ChatCompletionMessageParam[],
        tools?: OpenAI.Chat.ChatCompletionTool[],
    ) {
        return this.client.chat.completions.create({
            model: this.config.model,
            messages,
            tools,
            tool_choice: "auto",
        });
    }
}

// Function-form plugin: (ctx, config?) => disposer?
export function LLMPlugin(ctx: Context) {
    const llm = new LLMService();
    ctx.provide("llm", llm);
    // nothing to release for this service today, but keep the hook:
    return () => {
        // (close an HTTP client / cancel timers here if added later)
    };
}
