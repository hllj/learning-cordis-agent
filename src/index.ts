import type OpenAI from "openai";
import { Context } from "@deepseek-ai/cordis";
import { LLMPlugin, type LLM } from "./plugins/llms.js";
import {
    DefaultToolRegistry,
    ToolPlugin,
    calculatorTool,
} from "./plugins/tools.js";
import {
    AgentPlugin,
    AgentService,
    dispatchToolCalls,
    type ToolResult,
} from "./plugins/agent.js";
import "./plugins/context.js"; // typed ctx.llm / ctx.tools / ctx.agents

async function main() {
    const ctx = new Context();

    await ctx.plugin(LLMPlugin);
    await ctx.plugin(ToolPlugin);
    await ctx.plugin(AgentPlugin, { maxIterations: 5, toolRetries: 1 });

    console.log("\n──── Demo 1 — calculator (Part 2 regression) ────────");
    let r = await ctx.agents.run("What is 100,20 multiplied by 4?");
    console.log("\nFinal answer:\n" + r);

    console.log("\n──── Demo 2 — multiple tools ────────────────────────");
    r = await ctx.agents.run(
        "Use TWO different tools in this turn: calculate 12*8 AND get the weather in Tokyo.",
    );
    console.log("\nFinal answer:\n" + r);

    console.log("\n──── Demo 3 — tool error recovery ───────────────────");
    r = await ctx.agents.run(
        "Get the weather for the city 'Atlantis'. If that returns an error, get the weather for Paris instead.",
    );
    console.log("\nFinal answer:\n" + r);

    console.log("\n──── Demo 4 — tool retry ─────────────────────────────");
    r = await ctx.agents.run(
        "MUST call the flaky tool once (shouldFail=false), then report exactly what result you get back.",
    );
    console.log("\nFinal answer:\n" + r);

    console.log("\n──── Demo 5 — max iterations guard (deterministic) —");
    await demoMaxIterationsGuard();

    console.log("\n──── Demo 6 — parallel scheduler (deterministic) ———");
    await demoParallelScheduler();
}

/** Scripted LLM that loops forever — the guard must stop it. */
async function demoMaxIterationsGuard() {
    const registry = new DefaultToolRegistry();
    registry.register(calculatorTool);

    const loopForever: LLM = {
        async chat() {
            const toolCall: OpenAI.Chat.ChatCompletionMessageToolCall = {
                id: `call_${Date.now()}`,
                type: "function",
                function: {
                    name: "calculator",
                    arguments: JSON.stringify({
                        a: 2,
                        b: 2,
                        operation: "multiply",
                    }),
                },
            };
            return {
                id: "fake",
                object: "chat.completion",
                created: 0,
                model: "fake",
                choices: [
                    {
                        index: 0,
                        message: {
                            role: "assistant",
                            content: null,
                            tool_calls: [toolCall],
                        },
                        finish_reason: "tool_calls",
                    },
                ],
            } as OpenAI.Chat.ChatCompletion;
        },
    };

    const agent = new AgentService(loopForever, registry, {
        maxIterations: 3,
        toolRetries: 0,
    });
    const result = await agent.run("loop forever");
    console.log(`\nFinal answer:\n${result}`);
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Slow (150ms) capabilities so the wall-clock reveals parallelism. */
async function demoParallelScheduler() {
    const registry = new DefaultToolRegistry();
    registry.register({
        name: "weather",
        description: "slow weather (150ms)",
        parameters: {},
        isConcurrencySafe: true, // reads no shared state → may overlap
        async execute(args: unknown): Promise<string> {
            await sleep(150);
            const city = (args as { city?: string }).city ?? "?";
            return `${city}: 20°C`;
        },
    });
    registry.register({
        name: "calculator",
        description: "slow calculator (150ms)",
        parameters: {},
        // no isConcurrencySafe → EXCLUSIVE (ordering barrier)
        async execute(args: unknown): Promise<string> {
            await sleep(150);
            const { a, b } = args as { a?: number; b?: number };
            return String((a ?? 0) * (b ?? 0));
        },
    });

    const call = (
        id: string,
        name: string,
        args: unknown,
    ): OpenAI.Chat.ChatCompletionMessageToolCall => ({
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
    });
    const batch = [
        call("t1", "weather", { city: "Tokyo" }),
        call("t2", "weather", { city: "Paris" }),
        call("c1", "calculator", { a: 3, b: 4 }), // exclusive → splits the run
        call("t3", "weather", { city: "London" }),
        call("t4", "weather", { city: "Rome" }),
    ];

    const results: ToolResult[] = [];
    const start = Date.now();
    await dispatchToolCalls(
        batch,
        registry,
        { toolRetries: 0, maxParallelToolCalls: 4 },
        (o) => results.push(o),
    );
    console.log(
        `→ elapsed ${Date.now() - start}ms for ${results.length} calls`,
    );
    for (const out of results)
        console.log(`  ${out.toolCallId} → ${out.content}`);
}

main().catch(console.error);
