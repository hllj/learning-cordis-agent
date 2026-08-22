import type { LLM } from "./llms.js";
import type { ToolRegistry } from "./tools.js";
import type { Agent } from "./agent.js";

// Typed service contracts: declare-module augmentation so that
// ctx.llm / ctx.tools / ctx.agents are type-checked everywhere.
declare module "@deepseek-ai/cordis" {
    interface Context {
        llm: LLM;
        tools: ToolRegistry;
        agents: Agent;
    }
}
