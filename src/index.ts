import { LLMPlugin } from "./plugins/llms.js";
import { ToolPlugin } from "./plugins/tools.js";
import { AgentPlugin } from "./plugins/agent.js";
import "./plugins/context.js"; // typed ctx.llm / ctx.tools / ctx.agents
import { Context } from "@deepseek-ai/cordis";

async function main() {
    const ctx = new Context();

    await ctx.plugin(LLMPlugin);
    await ctx.plugin(ToolPlugin);
    await ctx.plugin(AgentPlugin, {});

    const result = await ctx.agents.run("What is 100,20 multiplied by 4?");
    console.log("\nFinal answer:");
    console.log(result);
}
main().catch(console.error);
