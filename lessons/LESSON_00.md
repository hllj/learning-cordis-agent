Absolutely. Let’s build this as a learning project, not jump straight into the full DeepSeek Harness codebase.

One correction first: the web search shows several repositories named “DeepSeek Harness,” so we should be careful not to mix them together. The repository I want you to study for the Cordis/plugin architecture is the DeepSeek Harness implementation whose architecture is based around Cordis; other similarly named repositories implement different harness designs.

We’ll build a tiny version of the architecture:

                    ┌──────────────────┐
                    │  Cordis Runtime  │
                    └────────┬─────────┘
                             │
              ┌──────────────┼──────────────┐
              │              │              │
              ▼              ▼              ▼
         LLM Plugin      Tool Plugin    Agent Plugin
              │              │              │
              ▼              ▼              ▼
          DeepSeek       Calculator      Agent Loop

The goal is that you understand why the agent works, rather than merely getting a working chatbot.

⸻

Step 0 — What we are building

Our first agent will support exactly one tool:

calculator

User:

What is 25 * 4?

Expected flow:

User
 │
 ▼
Agent Loop
 │
 ▼
DeepSeek
 │
 │ tool_call:
 │ calculate(25, 4)
 ▼
Tool Registry
 │
 ▼
Calculator
 │
 │ result = 100
 ▼
Agent Loop
 │
 ▼
DeepSeek
 │
 ▼
25 × 4 = 100

This is the fundamental agent loop.

A harness is essentially the infrastructure around this loop: model invocation, tool dispatch, state/context, lifecycle, and related concerns. Other current harness implementations describe the same core think → act → observe cycle.

⸻

Step 1 — Create the project

Because Cordis is TypeScript-based, let’s use Node.js + TypeScript.

I recommend pnpm.

mkdir cordis-agent-learning
cd cordis-agent-learning
pnpm init

Install the initial dependencies:

pnpm add cordis
pnpm add openai
pnpm add zod
pnpm add dotenv
pnpm add -D typescript tsx @types/node

Why openai?

Because the DeepSeek API is OpenAI-compatible. For this learning project, we’re not going to add LangChain yet.

The architecture is intentionally:

Cordis
   +
OpenAI-compatible client
   +
our Agent Loop
   +
our Tool

That makes the responsibilities extremely clear.

⸻

Step 2 — TypeScript configuration

Create:

tsconfig.json

with:

{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist"
  },
  "include": ["src"]
}

Then modify package.json:

{
  "type": "module",
  "scripts": {
    "dev": "tsx src/index.ts",
    "build": "tsc",
    "start": "node dist/index.js"
  }
}

Your project is now:

cordis-agent-learning/
│
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
│
└── src/

⸻

Step 3 — Environment variables

Create:

.env
DEEPSEEK_API_KEY=your_api_key_here

Don’t commit this file.

Add:

.gitignore
node_modules/
dist/
.env

⸻

Step 4 — First understand Cordis

Before building the agent, we need one concept:

Context

Think of the Cordis context as our runtime container:

                  Context
                     │
       ┌─────────────┼─────────────┐
       │             │             │
       ▼             ▼             ▼
      LLM          Tools         Agent
    service       service       service

Plugins attach capabilities to the context.

Conceptually:

ctx.plugin(LLMPlugin)
ctx.plugin(ToolPlugin)
ctx.plugin(AgentPlugin)

The exact Cordis API should be checked against the installed version as we implement it because Cordis APIs can evolve. The important architecture is that Cordis provides the runtime/plugin mechanism; the DeepSeek Harness builds agent capabilities on top of that.

⸻

Step 5 — Create the directory structure

Create:

src/
│
├── index.ts
│
├── plugins/
│   ├── llm.ts
│   ├── tools.ts
│   └── agent.ts
│
└── tools/
    └── calculator.ts

Now our architecture becomes:

src/
│
├── index.ts
│
├── plugins/
│   │
│   ├── llm.ts
│   │      └── DeepSeek
│   │
│   ├── tools.ts
│   │      └── Tool Registry
│   │
│   └── agent.ts
│          └── Agent Loop
│
└── tools/
       └── calculator.ts

⸻

Step 6 — Create our Tool abstraction

Create:

src/tools/calculator.ts
import { z } from "zod"
export const calculatorSchema = z.object({
  a: z.number(),
  b: z.number(),
  operation: z.enum(["add", "subtract", "multiply", "divide"]),
})
export type CalculatorInput = z.infer<typeof calculatorSchema>
export async function calculator(
  input: CalculatorInput,
): Promise<string> {
  const { a, b, operation } = input
  let result: number
  switch (operation) {
    case "add":
      result = a + b
      break
    case "subtract":
      result = a - b
      break
    case "multiply":
      result = a * b
      break
    case "divide":
      if (b === 0) {
        throw new Error("Cannot divide by zero")
      }
      result = a / b
      break
  }
  return String(result)
}

Notice something important.

The calculator itself knows nothing about:

* DeepSeek
* Cordis
* Agent
* OpenAI
* tool calling

That’s intentional.

It is simply a capability.

⸻

Step 7 — Create a Tool definition

We need two things:

Tool implementation
        +
Tool schema

The LLM needs the schema.

Create:

src/plugins/tools.ts
import { calculator, calculatorSchema } from "../tools/calculator.js"
export interface ToolDefinition {
  name: string
  description: string
  parameters: object
  execute: (args: unknown) => Promise<string>
}
export const calculatorTool: ToolDefinition = {
  name: "calculator",
  description:
    "Perform basic arithmetic operations on two numbers.",
  parameters: {
    type: "object",
    properties: {
      a: {
        type: "number",
        description: "First number",
      },
      b: {
        type: "number",
        description: "Second number",
      },
      operation: {
        type: "string",
        enum: [
          "add",
          "subtract",
          "multiply",
          "divide",
        ],
        description: "Arithmetic operation",
      },
    },
    required: ["a", "b", "operation"],
  },
  async execute(args: unknown) {
    const input = calculatorSchema.parse(args)
    return calculator(input)
  },
}

Now we have:

ToolDefinition
│
├── name
├── description
├── parameters
└── execute()

This is an extremely important abstraction.

⸻

Step 8 — Build the Tool Registry

The agent shouldn’t know that we have a calculator.

It should know:

ToolRegistry

Create:

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>()
  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool)
  }
  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name)
  }
  getAll(): ToolDefinition[] {
    return Array.from(this.tools.values())
  }
}

Now:

                 ToolRegistry
                      │
             ┌────────┴────────┐
             ▼                 ▼
        calculator           weather

Later:

ToolRegistry
│
├── calculator
├── weather
├── filesystem
├── git
├── search
├── MCP
└── ...

⸻

Step 9 — Convert our tools to DeepSeek’s format

The LLM needs a function schema.

Create:

export function toLLMToolDefinition(
  tool: ToolDefinition,
) {
  return {
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }
}

So:

Our Tool
   │
   ▼
ToolDefinition
   │
   ▼
LLM tool schema
   │
   ▼
DeepSeek

This distinction is fundamental.

⸻

Step 10 — Create the LLM Plugin

Now create:

src/plugins/llm.ts
import OpenAI from "openai"
import "dotenv/config"
export class LLMService {
  private client: OpenAI
  constructor() {
    this.client = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY,
      baseURL: "<https://api.deepseek.com>",
    })
  }
  async chat(
    messages: OpenAI.Chat.ChatCompletionMessageParam[],
    tools?: OpenAI.Chat.ChatCompletionTool[],
  ) {
    return this.client.chat.completions.create({
      model: "deepseek-chat",
      messages,
      tools,
      tool_choice: "auto",
    })
  }
}

Now:

LLMService
    │
    ▼
OpenAI-compatible client
    │
    ▼
DeepSeek API

⸻

Step 11 — Now comes the important part: Agent Loop

Create:

src/plugins/agent.ts

The agent needs:

LLM
ToolRegistry
Messages
Loop

Conceptually:

while (true) {
    response = LLM(messages, tools)
    if (!response.hasToolCalls()) {
        return response
    }
    for each tool call:
        tool = registry.get(name)
        result = tool.execute(args)
        messages.push(tool_result)
}

That’s basically the core of an agent.

⸻

Step 12 — Implement the Agent

import OpenAI from "openai"
import { LLMService } from "./llm.js"
import {
  ToolRegistry,
  toLLMToolDefinition,
} from "./tools.js"
export class AgentService {
  constructor(
    private llm: LLMService,
    private tools: ToolRegistry,
  ) {}
  async run(
    userMessage: string,
  ): Promise<string> {
    const messages:
      OpenAI.Chat.ChatCompletionMessageParam[] = [
      {
        role: "system",
        content:
          "You are a helpful assistant. Use tools when necessary.",
      },
      {
        role: "user",
        content: userMessage,
      },
    ]
    const toolDefinitions =
      this.tools
        .getAll()
        .map(toLLMToolDefinition)
    while (true) {
      console.log("\n→ Calling model...")
      const response =
        await this.llm.chat(
          messages,
          toolDefinitions,
        )
      const message = response.choices[0].message
      messages.push(message)
      // No tool call = final response
      if (!message.tool_calls?.length) {
        return message.content ?? ""
      }
      // Execute tool calls
      for (const toolCall of message.tool_calls) {
        const toolName =
          toolCall.function.name
        const tool =
          this.tools.get(toolName)
        if (!tool) {
          throw new Error(
            `Unknown tool: ${toolName}`,
          )
        }
        console.log(
          `→ Tool: ${toolName}`,
        )
        const args =
          JSON.parse(
            toolCall.function.arguments,
          )
        console.log(
          "→ Arguments:",
          args,
        )
        const result =
          await tool.execute(args)
        console.log(
          "→ Result:",
          result,
        )
        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: result,
        })
      }
    }
  }
}

This is the most important code in the entire tutorial.

⸻

Step 13 — Understand the loop

Take this:

What is 25 × 4?

The messages initially contain:

[
  system,
  user
]

Then:

LLM
 │
 ▼
assistant
tool_calls=[
    calculator(...)
]

We append that assistant message:

[
  system,
  user,
  assistant(tool_call)
]

Then execute:

calculator(25, 4)

Result:

100

Append:

[
  system,
  user,
  assistant(tool_call),
  tool(100)
]

Call the model again.

Now DeepSeek has enough information to produce:

25 × 4 = 100.

So:

LLM
 │
 ├── tool call
 │
 ▼
Tool
 │
 ├── result
 │
 ▼
LLM
 │
 ▼
final answer

That is an agent loop.

⸻

Step 14 — Connect it to Cordis

Now we have a working conceptual system, but our classes aren’t yet properly composed as Cordis plugins.

That’s intentional.

Before introducing Cordis, you should understand this:

AgentService
    │
    ├── LLMService
    │
    └── ToolRegistry

This is ordinary dependency injection.

Cordis gives us a runtime to manage those dependencies and lifecycle.

The target is:

Cordis Context
│
├── llm
│
├── tools
│
└── agent

So instead of:

const llm = new LLMService()
const tools = new ToolRegistry()
const agent = new AgentService(llm, tools)

we want something conceptually closer to:

ctx.plugin(LLMPlugin)
ctx.plugin(ToolPlugin)
ctx.plugin(AgentPlugin)

and the runtime resolves the relationships.

This is where Cordis becomes useful rather than decorative.

⸻

Step 15 — Bootstrap the current version first

Before wiring Cordis, let’s prove our core works.

Create:

src/index.ts
import { LLMService } from "./plugins/llm.js"
import {
  ToolRegistry,
  calculatorTool,
} from "./plugins/tools.js"
import { AgentService } from "./plugins/agent.js"
async function main() {
  const llm = new LLMService()
  const tools = new ToolRegistry()
  tools.register(calculatorTool)
  const agent =
    new AgentService(
      llm,
      tools,
    )
  const result =
    await agent.run(
      "What is 25 multiplied by 4?",
    )
  console.log("\nFinal answer:")
  console.log(result)
}
main().catch(console.error)

Run:

pnpm dev

Expected conceptual output:

→ Calling model...
→ Tool: calculator
→ Arguments:
{
  a: 25,
  b: 4,
  operation: "multiply"
}
→ Result: 100
→ Calling model...
Final answer:
25 multiplied by 4 is 100.

⸻

Step 16 — What we have built so far

This is already a real agent:

                 Agent
                   │
        ┌──────────┴──────────┐
        ▼                     ▼
      LLM                 ToolRegistry
        │                     │
        ▼                     ▼
    DeepSeek              Calculator
        │
        │ tool_call
        └───────────────►

But it is not yet a Cordis agent.

That’s the next step.

⸻

Step 17 — Turn each capability into a plugin

Now we refactor:

Current
───────
index.ts
 │
 ├── new LLMService()
 ├── new ToolRegistry()
 └── new AgentService()

into:

Cordis
 │
 ├── LLMPlugin
 │
 ├── ToolPlugin
 │
 └── AgentPlugin

And the dependency graph:

AgentPlugin
     │
     ├──────── requires ────────► LLMPlugin
     │
     └──────── requires ────────► ToolPlugin

That’s the part I want you to understand deeply before we add more features.

⸻

Step 18 — The final architecture of this first exercise

                         ┌───────────────┐
                         │     User      │
                         └───────┬───────┘
                                 │
                                 ▼
                         ┌───────────────┐
                         │ Agent Plugin  │
                         └───────┬───────┘
                                 │
                          Agent Loop
                                 │
                    ┌────────────┴────────────┐
                    │                         │
                    ▼                         ▼
              ┌───────────┐             ┌───────────┐
              │LLM Plugin │             │ToolPlugin │
              └─────┬─────┘             └─────┬─────┘
                    │                         │
                    ▼                         ▼
                DeepSeek                 ToolRegistry
                                              │
                                              ▼
                                         Calculator

And Cordis sits underneath:

              ┌─────────────────────┐
              │    CORDIS CONTEXT   │
              │                     │
              │ Plugin lifecycle    │
              │ Service discovery   │
              │ Dependencies        │
              │ Events              │
              │ Disposal            │
              └─────────────────────┘

⸻

Step 19 — Why we are not adding LangChain yet

This is deliberate.

If we immediately did:

Cordis
 ↓
LangChain
 ↓
AgentExecutor
 ↓
DeepSeek
 ↓
Tool

you wouldn’t learn the actual agent loop.

Right now we have:

DeepSeek
    ↓
tool_calls
    ↓
Tool Registry
    ↓
execute
    ↓
tool result
    ↓
DeepSeek

That’s the core mechanism that every higher-level agent framework eventually abstracts.

Current DeepSeek-specific harness implementations also emphasize exactly these concerns: preserving tool-call state across turns, handling tool calls, and correctly aggregating tool-call streaming data.

⸻

Step 20 — Our learning roadmap

I suggest we continue in this order:

Part 1 — Done conceptually

[x] DeepSeek API
[x] Tool schema
[x] Tool registry
[x] Agent loop
[x] Tool execution

Part 2 — Next

[ ] Convert LLMService → Cordis Plugin
[ ] Convert ToolRegistry → Cordis Plugin
[ ] Convert AgentService → Cordis Plugin
[ ] Understand Context
[ ] Understand service injection
[ ] Understand plugin lifecycle

Part 3

[ ] Multiple tools
[ ] Parallel tool calls
[ ] Tool errors
[ ] Retry
[ ] Max iterations

Part 4

[ ] Streaming
[ ] Streaming tool-call aggregation
[ ] reasoning_content
[ ] DeepSeek-specific protocol handling

Part 5

[ ] MCP plugin
[ ] Filesystem plugin
[ ] Shell plugin
[ ] Git plugin

Part 6 — close the loop on *all five* Cordis concepts (1–3 were Parts 1–2):
  from the primer, ① plugins are Service-implementing objects, ② the context
  is the service container, ③ deps are declared via inject, ④ communication
  is typed events, ⑤ registration is a reversible side-effect.

[ ] Sessions — keyed per-conversation state as a `ctx.<key>` service (②).
[ ] Memory — context-window/recall behind the same service seam (②).
[ ] Subagents — scoped child contexts via `ctx.extend` / `ctx.isolate`:
      scoped service visibility + scope-filtered events (② and ④ together;
      this is where the harness's `ctx.tools.restrict/guard` and agent
      scopes live).
[ ] Events — complete the typed-event + reversible-registration concepts:
      [ ] Declare typed events: `declare module "@deepseek-ai/cordis" {
            interface Events { ... } }` (a slice already exists in
            `src/plugins/tools.ts`: `tools/change`, `tools/execute`
            waterfall, `tools/result` — extend from there).
      [ ] Dispatch with every mode and learn which seam each fits: emit
            (observe-only), waterfall (wrap via `next()` — retry/timeout/
            policy), parallel (fan-out), serial (ordered), bail (first
            deciding value).
      [ ] Scope-filtered dispatch: listener `filter` + `ctx.extend` /
            `ctx.isolate` — why harness `tools/*` events reach only the
            right agent.
      [ ] Reversible registration: every `ctx.on`/`ctx.effect`/`register`
            returns a disposer; fiber teardown runs disposers in reverse
            registration order (⑤).

Part 7

[ ] LangChain integration

Part 8

[ ] MLflow ResponsesAgent
[ ] AgentServer
[ ] Databricks
[ ] Asset Bundle

This order is important: first understand the machinery, then let LangChain and MLflow abstract it.

One final note: the search results currently contain multiple unrelated projects using the deepseek-harness name, including Python and Node implementations. So when we move to the Cordis-specific implementation in the next step, we should work directly from the relevant source tree/API rather than blindly copying code from a similarly named repository.
