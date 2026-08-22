import type OpenAI from "openai";
import { z } from "zod";
import type { Context } from "@deepseek-ai/cordis";
import type { LLM } from "./llms.js";
import {
    toLLMToolDefinition,
    type ToolDefinition,
    type ToolRegistry,
} from "./tools.js";

/** Contract for an agent — resolved at runtime via `ctx.agents`. */
export interface Agent {
    run(userMessage: string): Promise<string>;
}

type ToolArgs = Record<string, unknown>;

export type ToolResult = { toolCallId: string; content: string };

type ToolCall = OpenAI.Chat.ChatCompletionMessageToolCall;

const toolNameOf = (call: ToolCall): string => {
    if (call.type !== "function") {
        throw new Error(`Unsupported tool call type: ${call.type}`);
    }
    return call.function.name;
};

export async function dispatchToolCalls(
    calls: ToolCall[],
    registry: ToolRegistry,
    options: Pick<AgentOptions, "toolRetries" | "maxParallelToolCalls">,
    emit: (result: ToolResult) => void,
): Promise<void> {
    const executeOne = async (call: ToolCall): Promise<ToolResult> => {
        const name = toolNameOf(call);
        if (call.type !== "function") {
            return {
                toolCallId: call.id,
                content: `[error] unsupported tool call type: ${call.type}`,
            };
        }
        let args: ToolArgs;
        try {
            args = JSON.parse(call.function.arguments) as ToolArgs;
        } catch (e) {
            return {
                toolCallId: call.id,
                content: `[error] ${name}: invalid args`,
            };
        }
        const tool = registry.get(name);
        if (!tool) {
            return {
                toolCallId: call.id,
                content: `[error] unknown tool: ${name}`,
            };
        }
        return runToolWithRetry(tool, args, call.id, options.toolRetries);
    };

    let i = 0;
    while (i < calls.length) {
        const def = registry.get(toolNameOf(calls[i]));
        if (def?.isConcurrencySafe !== true) {
            // Exclusive: run alone (ordering barrier), emit immediately.
            emit(await executeOne(calls[i]));
            i += 1;
            continue;
        }
        // Maximal run of consecutive parallel-safe calls, capped.
        const group: ToolCall[] = [];
        while (
            i < calls.length &&
            group.length < options.maxParallelToolCalls &&
            registry.get(toolNameOf(calls[i]))?.isConcurrencySafe === true
        ) {
            group.push(calls[i]);
            i += 1;
        }
        console.log(
            group.length > 1
                ? `→ Running ${group.length} calls in parallel`
                : `→ Running 1 call`,
        );
        for (const outcome of await Promise.all(group.map(executeOne))) {
            emit(outcome);
        }
    }
}

async function runToolWithRetry(
    tool: ToolDefinition,
    args: ToolArgs,
    toolCallId: string,
    retries: number,
): Promise<ToolResult> {
    console.log(`→ Tool: ${tool.name}`);
    console.log("→ Arguments:", args);
    let attempt = 0;
    for (;;) {
        try {
            const result = await tool.execute(args);
            if (attempt > 0) {
                console.log(
                    `→ Retry succeeded (after ${attempt} failed attempt${attempt > 1 ? "s" : ""})`,
                );
            }
            console.log("→ Result:", result);
            return { toolCallId, content: result };
        } catch (e) {
            if (attempt >= retries) {
                const content = `[error] ${tool.name}: ${
                    e instanceof Error ? e.message : String(e)
                }`;
                console.log("→ Result (error):", content);
                return { toolCallId, content };
            }
            attempt += 1;
            console.log(
                `→ Tool failed (attempt ${attempt}/${retries + 1}), retrying…`,
            );
        }
    }
}

export interface AgentOptions {
    maxIterations: number; // hard cap on model calls per run
    toolRetries: number; // extra tool attempts beyond the first (0 none)
    llmRetries: number; // extra model-request attempts beyond the first
    maxParallelToolCalls: number; // max in-flight parallel-safe calls per barrier
}

const DEFAULT_OPTIONS: AgentOptions = {
    maxIterations: 5,
    toolRetries: 1,
    llmRetries: 1,
    maxParallelToolCalls: 4,
};

export class AgentService implements Agent {
    private readonly options: AgentOptions;
    constructor(
        private llm: LLM,
        private tools: ToolRegistry,
        options: Partial<AgentOptions> = {},
    ) {
        this.options = { ...DEFAULT_OPTIONS, ...options };
    }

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
        const llmWithRetry = async () => {
            let attempt = 0;
            for (;;) {
                try {
                    return await this.llm.chat(messages, toolDefinitions);
                } catch (e) {
                    if (attempt >= this.options.llmRetries) throw e;
                    attempt += 1;
                    console.log(
                        `→ Model request failed (attempt ${attempt}/${this.options.llmRetries + 1}), retrying…`,
                    );
                }
            }
        };
        const toolDefinitions = this.tools.getAll().map(toLLMToolDefinition);
        console.log("tool Definition:", toolDefinitions);
        let iterations = 0;
        while (true) {
            if (iterations >= this.options.maxIterations) {
                const msg = `Reached max iterations (${this.options.maxIterations})`;
                console.log(`\n→ ${msg}`);
                return msg;
            }
            iterations += 1;
            const response = await llmWithRetry();
            const message = response.choices[0].message;
            messages.push(message);
            if (!message.tool_calls?.length) return message.content ?? "";
            await dispatchToolCalls(
                message.tool_calls,
                this.tools,
                this.options,
                // Push each ToolResult back as a role:"tool" message so the
                // next model call can see the outcome (required by the API:
                // a message with tool_calls must be followed by tool msgs).
                (outcome) => {
                    messages.push({
                        role: "tool",
                        tool_call_id: outcome.toolCallId,
                        content: outcome.content,
                    });
                },
            );
        }
    }
}

export class AgentPlugin {
    static inject = ["llm", "tools"];
    static Config = z
        .object({
            maxIterations: z.number().int().min(1).default(5),
            toolRetries: z.number().int().min(0).default(1),
            llmRetries: z.number().int().min(0).default(1),
            maxParallelToolCalls: z.number().int().min(1).default(4),
        })
        .default({
            maxIterations: 5,
            toolRetries: 1,
            llmRetries: 1,
            maxParallelToolCalls: 4,
        });
    constructor(ctx: Context, config: Partial<AgentOptions> = {}) {
        ctx.provide("agents", new AgentService(ctx.llm, ctx.tools, config));
    }
}
