import type OpenAI from "openai";
import { z } from "zod";
import type { Context } from "@deepseek-ai/cordis";
import type { LLM } from "./llms.js";
import { toLLMToolDefinition, type ToolRegistry } from "./tools.js";

/** Contract for an agent — resolved at runtime via `ctx.agents`. */
export interface Agent {
    run(userMessage: string): Promise<string>;
}

export class AgentService implements Agent {
    constructor(
        private llm: LLM,
        private tools: ToolRegistry,
    ) {}

    async run(userMessage: string): Promise<string> {
        const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
            {
                role: "system",
                content:
                    "You are a helpful assistant. ALWAYS try to use tools if you find them neccessary.",
            },
            {
                role: "user",
                content: userMessage,
            },
        ];
        const toolDefinitions = this.tools.getAll().map(toLLMToolDefinition);
        console.log("tool Definition:", toolDefinitions);

        while (true) {
            console.log("\n→ Calling model...");
            const response = await this.llm.chat(messages, toolDefinitions);
            const message = response.choices[0].message;
            messages.push(message);
            // No tool call = final response
            if (!message.tool_calls?.length) {
                return message.content ?? "";
            }
            // Execute tool calls
            for (const toolCall of message.tool_calls) {
                if (toolCall.type !== "function") {
                    throw new Error(
                        `Unsupported tool call type: ${toolCall.type}`,
                    );
                }
                const toolName = toolCall.function.name;
                const tool = this.tools.get(toolName);
                if (!tool) {
                    throw new Error(`Unknown tool: ${toolName}`);
                }
                console.log(`→ Tool: ${toolName}`);
                let args: unknown;
                try {
                    args = JSON.parse(toolCall.function.arguments);
                } catch (e) {
                    throw new Error(
                        `Invalid JSON arguments for tool ${toolName}: ${toolCall.function.arguments}`,
                        { cause: e },
                    );
                }
                console.log("→ Arguments:", args);
                const result = await tool.execute(args);
                console.log("→ Result:", result);
                messages.push({
                    role: "tool",
                    tool_call_id: toolCall.id,
                    content: result,
                });
            }
        }
    }
}

export class AgentPlugin {
    static inject = ["llm", "tools"];
    static Config = z
        .object({ maxIterations: z.number().int().min(1).default(3) })
        .default({ maxIterations: 3 });
    constructor(ctx: Context, config: Partial<{ maxIterations: number }> = {}) {
        const { maxIterations = 3 } = config;
        const agent = new AgentService(ctx.llm, ctx.tools); // injected!
        ctx.provide("agents", agent);
        // TODO(part 3): cap the loop with maxIterations in a later refactor
        void maxIterations;
    }
}
