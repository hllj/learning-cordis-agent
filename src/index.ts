import { LLMService } from "./plugins/llms.js";
import { ToolRegistry, calculatorTool } from "./plugins/tools.js";
import { AgentService } from "./plugins/agent.js";

async function main() {
    const llm = new LLMService();
    const tools = new ToolRegistry();
    tools.register(calculatorTool);
    const agent = new AgentService(llm, tools);
    const result = await agent.run(
        "What is 128122212324 devided by 128122212?"
    )
    console.log("\nFinal answer:")
    console.log(result);
}
main().catch(console.error)
