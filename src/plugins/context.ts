import type { LLMService } from "./llms.js";
import type { ToolRegistry } from "./tools.js";
import type { AgentService } from "./agent.js";

// Typed service contracts: declare-module augmentation so that
// ctx.llm / ctx.tools / ctx.agents are type-checked everywhere.
declare module "cordis" {
    interface Context {
        llm: LLMService;
        tools: ToolRegistry;
        agents: AgentService;
    }
}
