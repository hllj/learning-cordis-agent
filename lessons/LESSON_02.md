# LESSON_02 — Part 3 Self-Study: Multiple Tools, Parallel Calls, Tool Errors, Retry, Max Iterations

This is a **you-do-it** lesson. It does not hand you the finished code — it
points you at the exact source to read, explains the concepts, and gives you a
step-by-step path with *behavioral checkpoints* so you build Part 3 yourself.

Start from your **committed Part 2 baseline** (the state of the repo when you
receive this lesson). The checklist below is deliberately **unchecked** — you
are going to tick it.

```text
[ ] Implement multiple tools      — calculator + weather + flaky in one registry
[ ] Implement parallel dispatch   — concurrency-safe calls run in parallel
[ ] Implement tool errors         — a throwing tool becomes a model-visible result
[ ] Implement retry               — bounded retry for tool calls and model requests
[ ] Implement a max-iterations guard — the loop always terminates
```

Verify each with `pnpm exec tsc --noEmit` (exit 0) and `pnpm dev`.

⸻

## The references (read these before you code)

The DeepSeek Harness is the production project our roadmap imitates. All of
these are official docs. Read them **first** — the entire point is that you
learn to read a real harness's seams and port a tiny slice of it.

**Docs (HTML reference):**

1. Reference index — orient yourself:
   <https://deepseek-harness.github.io/deepseek-harness/reference/>
2. Cordis primer (Cordis 入门) — the five core concepts, dispatch modes:
   <https://deepseek-harness.github.io/deepseek-harness/reference/cordis-primer>
3. Tool subsystem (工具) — every `ToolDefinition` field, the `ctx.tools`
   runtime, the tools/* events:
   <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/tools>
4. Tool execution pipeline (工具执行流水线) — where policies/hooks/guards run:
   <https://deepseek-harness.github.io/deepseek-harness/reference/tool-execution-pipeline>
5. Agent turn/step lifecycle (轮次与步骤):
   <https://deepseek-harness.github.io/deepseek-harness/reference/agent-lifecycle>
6. Adding a tool — the practical authoring rules:
   <https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/adding-a-tool>

**Exact source paths in the real repo** (clone it, open these files):

- GitHub repo: <https://github.com/deepseek-ai/deepseek-harness>
- `packages/core/tools/src/index.ts` — `ToolDefinition`, `ToolRuntime`
  (`ctx.tools`), `ToolExecution`, the `tools/*` event declarations.
- `packages/core/tools/src/schema.ts` — the type-safe schema DSL.
- `packages/core/tools/src/presentation.ts` — the UI presentation vocabulary.
- `packages/core/agent-loop/src/index.ts` — the real agent-loop driver and
  its `Config` (this is where `maxIterations`-style turn-closing logic lives).
- `packages/llm/llm-retry/src/index.ts` — provider-owned retry policy
  (`retryPolicy`), the exact mechanism the harness uses for model retries.

Notice the doc's own *source* pointers under each page — the reference pages
are generated from these files. Reading a generated page **plus** the source it
cites is how you learn to move around a harness like this.

---

## The five-core-concept map (so you know *which* seam each item is)

From the primer and the tools page, each Part-3 concern is a *policy at a
seam*, not a change to the capability:

| Item | It is… | In the harness this lives at |
| --- | --- | --- |
| Multiple tools | one registry, many definitions | `ctx.tools` (registry) |
| Parallel tool calls | scheduling decision per call | `ctx.tools.schemas()` + `isConcurrencySafe` classifier |
| Tool errors | structured outcome, not a crash | `tools/execute` / `tools/post-execute` (structured `isError`) |
| Retry | policy wrapped around dispatch | `tools/execute` "around-dispatch waterfall for retry" |
| Max iterations | turn-closing policy | `ctx.agentLoop` config |

Keep that table in your head: **a throwing/unknown tool should never end the
process — it should end up as a `role: "tool"` message the model can read.**

---

## Step 1 — Add two pure capabilities (no Cordis, no OpenAI)

Your repo already has `src/tools/calculator.ts`. Add two **pure** functions
in new files, exactly as pure as `calculator()` is:

- `src/tools/weather.ts` — look up a city → `"<City>: <n>°C, clear skies"`.
  Throw `new Error("No weather data for <city>")` for unknown cities. Keep a
  small in-memory map (`tokyo`, `paris`, `london`, `new york`). No framework
  imports.
- `src/tools/flaky.ts` — a function that deliberately fails. Keep a module
  counter `let calls = 0`; increment on every call; **throw on the first call
  of the process** (and on an explicit `shouldFail` input) so you can actually
  observe a retry later. Return `"flaky ok (call #N)"` on success.

**Read first:** the *cookbook/adding-a-tool* page — the separation between the
pure capability and the tool definition is the whole point there.

**Check:** these are just functions. `tsc` still passes (they're unimported so
far); if they didn't compile you'd know immediately.

<details>
<summary>Reference — Step 1 (peek only if you're stuck)</summary>

```ts
// src/tools/weather.ts
import { z } from "zod";

export const weatherSchema = z.object({
    city: z.string(),
});

export type WeatherInput = z.infer<typeof weatherSchema>;

const TEMPERATURES = { tokyo: 21, paris: 16, london: 13, "new york": 18 };

export async function weather(input: WeatherInput): Promise<string> {
    const key = input.city.trim().toLowerCase() as keyof typeof TEMPERATURES;
    const temp = TEMPERATURES[key];
    if (temp === undefined) {
        throw new Error(`No weather data for ${input.city}`);
    }
    return `${input.city}: ${temp}°C, clear skies`;
}
```

```ts
// src/tools/flaky.ts
import { z } from "zod";

export const flakySchema = z.object({
    shouldFail: z.boolean().default(false),
});

export type FlakyInput = z.infer<typeof flakySchema>;

let calls = 0;

export async function flaky(input: FlakyInput): Promise<string> {
    calls += 1;
    if (input.shouldFail) {
        throw new Error("flaky tool failed: injected failure");
    }
    // The first call in the process always fails, so you can observe a retry.
    if (calls === 1) {
        throw new Error("flaky tool failed: the first call always fails");
    }
    return `flaky ok (call #${calls})`;
}
```

</details>

---

## Step 2 — Register three tools through the same contract

In `src/plugins/tools.ts`:

- Add a `weatherTool` and `flakyTool` constant, each shaped exactly like
  `calculatorTool` (a `ToolDefinition` with `name`, `description`,
  `parameters`, and `async execute(args)` that parses with `zod` and forwards
  to the pure function).
- Register all three inside `ToolPlugin.apply` (that's the whole "add a tool
  line" — no `index.ts` touch).
- **Now add one new optional field to `ToolDefinition`:** a concurrency
  classifier. In the harness it is `isConcurrencySafe(args)`. Ours can be a
  boolean `isConcurrencySafe?: boolean`.

Decide sensible values:

- `weather` → it reads no shared state, so its calls **may** overlap →
  `isConcurrencySafe: true`.
- `flaky` → it mutates a module counter, so its calls **must not** overlap →
  `isConcurrencySafe: false` (or omit it — missing = exclusive).

**Check:** `pnpm dev` still runs and the header now prints **three** tools in
`tool Definition:` before the calculator answer.

<details>
<summary>Reference (Step 2 — peek only if you're stuck)</summary>

```ts
// src/plugins/tools.ts (additions)
import { weather, weatherSchema } from "../tools/weather.js";
import { flaky, flakySchema } from "../tools/flaky.js";

export interface ToolDefinition {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    execute: (args: unknown) => Promise<string>;
    // NEW (Part 3): pure classifier. Missing/false = EXCLUSIVE (runs alone
    // and forms an ordering barrier). Only `true` may run in parallel.
    isConcurrencySafe?: boolean;
}

export const weatherTool: ToolDefinition = {
    name: "weather",
    description: "Get the current temperature in Celsius for a city.",
    parameters: {
        type: "object",
        properties: {
            city: { type: "string", description: "City name" },
        },
        required: ["city"],
    },
    isConcurrencySafe: true, // reads no shared state → may overlap
    async execute(args: unknown) {
        return weather(weatherSchema.parse(args));
    },
};

export const flakyTool: ToolDefinition = {
    name: "flaky",
    description:
        "Deliberately flaky demo tool: fails periodically to exercise retry logic. Returns an ok message on success.",
    parameters: {
        type: "object",
        properties: {
            shouldFail: {
                type: "boolean",
                description: "Force a failure (default false)",
            },
        },
        required: [],
    },
    isConcurrencySafe: false, // mutates module counter → must run alone
    async execute(args: unknown) {
        return flaky(flakySchema.parse(args));
    },
};

// inside ToolPlugin.apply:
registry.register(calculatorTool);
registry.register(weatherTool);
registry.register(flakyTool);
```

</details>

---

## Step 3 — Extract the scheduler: a `dispatchToolCalls` seam

This is the parallel-tool-calls piece. In `src/plugins/agent.ts`:

- Read the harness's *tools* page: `isConcurrencySafe` is a "pure synchronous
  classifier… only `true` opts in", and the loop dispatches **exclusive
  barriers and rolling pools**.
- Write `export async function dispatchToolCalls(calls, registry, options,
  emit): Promise<void>` that walks the call list and:
  - For a call whose tool is **not** concurrency-safe → dispatch it *alone*
    (it forms an ordering barrier).
  - For a **maximal run of consecutive** concurrency-safe calls → dispatch
    them together with `Promise.all`, chunked by a `maxParallelToolCalls` cap.
  - Either way, each call resolves to a `{ toolCallId, content }` outcome, and
    `emit` is called in original order.
- Do **not** let a failing tool throw out of the batch. A failure must become
  a `[error] …` content string in the outcome. Unfamiliar-tool-call name →
  `[error] unknown tool: <name>`.

**Checkpoint:** make `dispatchToolCalls` deterministic before you integrate.
Call it with a fabricated 5-call batch shaped `[weather, weather, calculator,
weather, weather]`. Time it with `Date.now()`. If each call sleeps 150ms and
you see the whole batch finish in **about 450ms** (not 750ms), the parallel
pool works and the exclusive `calculator` split the run into two groups. Print
a line `→ Running N calls in parallel` before each group so you *see* it.

<details>
<summary>Reference (Step 3 — peek only if you're stuck)</summary>

```ts
// src/plugins/agent.ts — the exported scheduler seam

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
            return { toolCallId: call.id, content: `[error] unsupported tool call type: ${call.type}` };
        }
        let args: ToolArgs;
        try {
            args = JSON.parse(call.function.arguments) as ToolArgs;
        } catch (e) {
            return { toolCallId: call.id, content: `[error] ${name}: invalid args` };
        }
        const tool = registry.get(name);
        if (!tool) {
            return { toolCallId: call.id, content: `[error] unknown tool: ${name}` };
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
        console.log(group.length > 1 ? `→ Running ${group.length} calls in parallel` : `→ Running 1 call`);
        for (const outcome of await Promise.all(group.map(executeOne))) {
            emit(outcome);
        }
    }
}
```

</details>

---

## Step 4 — Retry at the edge: wrap one call

The harness routes retries/timeouts through the `tools/execute` interceptor
("around-dispatch waterfall for timeout, retry, or metrics"). Port the *edge*,
not the tool bodies:

- Write a `runToolWithRetry(tool, args, toolCallId, retries)` that calls
  `tool.execute(args)` in a retry loop up to `retries` extra attempts, and on
  final failure returns the `[error] …` content outcome (never throws).
- Add `toolRetries` to your agent's policy options.
- Mirror it for the **model request** (`llm.chat`) with an `llmRetries`
  option so a transient model failure also retries.

**Check:** `flaky()` fails once on first call. With `toolRetries: 1`, the log
must show `→ Tool failed (attempt 1/2), retrying…` then
`→ Retry succeeded` and `flaky ok (call #2)`. If you see that, retry works.

<details>
<summary>Reference (Step 4 — peek only if you're stuck)</summary>

```ts
// src/plugins/agent.ts — retry wrappers + policy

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

// inside AgentService.run: provider-request retry wrapper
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
```

</details>

---

## Step 5 — Make termination unconditional: the max-iterations guard

Read the *agent-lifecycle* page: a turn closes "when it no longer owes any
work". A model that demands tools forever would never close — so port the
closing policy:

- In `AgentService.run`, count iterations and check at the top of the `while`
  loop: if the count has reached `maxIterations`, log
  `Reached max iterations (N)` and return it as the answer.
- `AgentPlugin.static Config` already declares `maxIterations` (from Part 2 —
  it was a dead knob). Now actually thread it through: give `AgentService`
  an options object (`maxIterations`, `toolRetries`, `llmRetries`,
  `maxParallelToolCalls`) and merge plugin `config` into it.

**Check — deterministically:** a live model may politely refuse to loop, so
  build a stub `LLM` whose `chat()` *always* returns an assistant message with
  a `calculator` tool call and never a final answer. Run the real
  `AgentService` against it with `maxIterations: 3`. It must print
  `Reached max iterations (3)` and stop — proving the loop *cannot* run
  forever no matter what the model does.

<details>
<summary>Reference (Step 5 — peek only if you're stuck)</summary>

```ts
// src/plugins/agent.ts — policy threaded through AgentService + the guard

export interface AgentOptions {
    maxIterations: number;        // hard cap on model calls per run
    toolRetries: number;          // extra tool attempts beyond the first (0 none)
    llmRetries: number;           // extra model-request attempts beyond the first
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
        // … messages + toolDefinitions setup …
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
                // push each ToolResult back as a role:"tool" message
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
```

</details>

---

## Step 6 — Drive it all from `index.ts`

Keep your bootstrap in `index.ts` and register `AgentPlugin` with the policy
you want, e.g.:

```ts
await ctx.plugin(AgentPlugin, { maxIterations: 5, toolRetries: 1 });
```

Then add **live** demos that exercise the new behavior, and **deterministic**
demos for the two machinery-only parts (step 3 scheduler, step 5 guard) so a
change in model mood never fakes the proof. Suggested:

1. `calculator` (sanity that your Part 2 demo still runs with 3 tools).
2. `Multiple tools` — a prompt that asks for *calculator* and *weather*.
3. `Tool error recovery` — ask for the unknown city "Atlantis"; the tool
   throws; the model-visible `[error]` comes back; the model recovers by
   calling `weather("Paris")`.
4. `Retry` — call `flaky`; show the retry succeeded.
5. `Max-iterations guard` — the scripted looping LLM from Step 5.
6. `Parallel scheduler` — the deterministic `dispatchToolCalls` batch from
   Step 3 with the wall-clock and `Running N in parallel` lines.

<details>
<summary>Reference — Step 6 full `src/index.ts` (peek only if you're stuck)</summary>

```ts
// src/index.ts (full)
import OpenAI from "openai";
import { LLMPlugin } from "./plugins/llms.js";
import { ToolPlugin } from "./plugins/tools.js";
import {
    AgentPlugin,
    AgentService,
    dispatchToolCalls,
    type ToolResult,
} from "./plugins/agent.js";
import { DefaultToolRegistry, calculatorTool } from "./plugins/tools.js";
import { type LLM } from "./plugins/llms.js";
import "./plugins/context.js"; // typed ctx.llm / ctx.tools / ctx.agents
import { Context } from "cordis";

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
            const toolCall = {
                id: `call_${Date.now()}`,
                type: "function",
                function: {
                    name: "calculator",
                    arguments: JSON.stringify({ a: 2, b: 2, operation: "multiply" }),
                },
            };
            return {
                id: "fake", object: "chat.completion", created: 0, model: "fake",
                choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [toolCall] }, finish_reason: "tool_calls" }],
            } as OpenAI.Chat.ChatCompletion;
        },
    };

    const agent = new AgentService(loopForever, registry, { maxIterations: 3, toolRetries: 0 });
    const result = await agent.run("loop forever");
    console.log(`\nFinal answer:\n${result}`);
}

/** Slow (150ms) capability so wall-clock reveals parallelism. */
async function slowWeather(city: string): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return `${city}: 20°C`;
}

async function demoParallelScheduler() {
    const registry = {
        get(name: string):
            | { name: string; isConcurrencySafe?: boolean; execute: (args: unknown) => Promise<string> }
            | undefined {
            if (name === "weather") {
                return {
                    name: "weather",
                    isConcurrencySafe: true,
                    execute: async (args: unknown): Promise<string> =>
                        slowWeather((args as { city?: string }).city ?? "?"),
                };
            }
            if (name === "calculator") {
                return {
                    name: "calculator",      // no isConcurrencySafe → EXCLUSIVE
                    execute: async (args: unknown): Promise<string> => {
                        await new Promise((resolve) => setTimeout(resolve, 150));
                        const a = (args as { a?: number }).a ?? 0;
                        const b = (args as { b?: number }).b ?? 0;
                        return String(a * b);
                    },
                };
            }
            return undefined;
        },
    };

    const call = (id: string, name: string, args: unknown): any => ({
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
    });
    const batch = [
        call("t1", "weather", { city: "Tokyo" }),
        call("t2", "weather", { city: "Paris" }),
        call("c1", "calculator", { a: 3, b: 4 }),   // exclusive → splits the run
        call("t3", "weather", { city: "London" }),
        call("t4", "weather", { city: "Rome" }),
    ];

    const results: ToolResult[] = [];
    const start = Date.now();
    await dispatchToolCalls(batch, registry as never, { toolRetries: 0, maxParallelToolCalls: 4 }, (o) =>
        results.push(o),
    );
    console.log(`→ elapsed ${Date.now() - start}ms for ${results.length} calls`);
    for (const out of results) console.log(`  ${out.toolCallId} → ${out.content}`);
}
main().catch(console.error);
```

</details>

---

## Step 7 — Verify (the same gates your other lessons used)

```sh
pnpm exec tsc --noEmit   # exit 0 — no unresolved import/type errors
```

If `tsc` fails, the fix is almost always an import or a narrowed union type
(mirror the discipline of Lesson 01: use the *actual version's* `.d.ts` as
ground truth, not the docs). Then:

```sh
pnpm dev                 # all demos print; deterministic demos must fire
```

Your checklist is done when **each logged behavior appears** — a bunch of
tools in the definition, a parallel group, an `[error]` that then recovers,
a retry that succeeds, and a guard that stops a loop. If an output is missing,
the loop isn't actually exercising that pathway at runtime.

---

## Step 8 — What you should be able to say out loud (self-test)

- *Why* is `dispatch` split into exclusive-barriers and parallel pools? What
  makes a call unsafe to overlap, and who decides (it must be the tool's own
  contract, not the loop)?
- Where does a tool error *go* — how does a throwing tool become something a
  model can react to, and why must it **never** throw through the process?
- *Who* owns retry (the loop, not the tool body) and *how* are the two retry
  edges different (provider request vs. tool dispatch)?
- *How* does a max-iteration guard make the turn-close unconditional, and
  where in the real harness does a similar limit live?
- Name the seam each of the five items sits at in the production harness
  (`ctx.tools`, `ctx.agentLoop`, `tools/*` events).

If you can answer all five, you've got the machinery — not just a working
chatbot — which was the whole point of this learning project.

---

## For reference — the actual harness types you just ported (exact source)

These are *real* excerpts from the DeepSeek Harness source (what the reference
pages-are generated from). Read them, then close the tab and reimplement in
your own words.

**From `packages/core/tools/src/index.ts` — a registered tool:**

```ts
interface ToolDefinition {
    name: string;          // model-facing
    description: string;   // model-facing
    output: { schema; render; presentationMeta? };   // canonical value contract
    execute(args, exec): Promise<...>;                // the console body
    finalizeContent?(exec, result): ...;              // last-mile transform
    timeoutMs?: number;                               // cooperative deadline
    isConcurrencySafe?(args): boolean;                // pure classifier
    presentCall?; presentResult?;                     // UI rendering
}
```

**Scheduling-mode discriminant** (what the loop reads to decide parallel vs
barrier):

```ts
type ToolExecutionMode =
  | { kind: 'parallel' }        // may overlap siblings
  | { kind: 'exclusive' }       // runs alone, forms an ordering barrier
```

**The `ctx.tools` runtime surface** (register, restrict, guard, get, schemas,
executionMode, execute) — this is the production shape your `ToolRegistry` +
`dispatchToolCalls` are a tiny echo of. Note that `schemas()` is the
model-facing *projection* — it whitelists only `name/description/parameters`
and keeps `execute`/`output`/`finalizeContent`/`timeoutMs`/concurrency
metadata out of the model request.

**The `tools/*` events** (from the pipeline page): `tools/pre-execute` and
`tools/post-execute` and `tools/execute` are *waterfall* (wrap/delegate via
`next()`); `tools/result` and `tools/change` are *emit* (observe only).
Retry/timeout live as a `tools/execute` wrapper. Your three-layer structure —
schema → dispatch edge → tool body — is the minimal moral equivalent of
this pipeline: keep the *machine* (the pipeline) and the *policy* (retry, max
iterations) as separate layers, exactly as the harness does.

---

## Checklist (tick as you go)

```text
[ ] Step 1  add weather + flaky pure capabilities
[ ] Step 2  register three tools; add isConcurrencySafe
[ ] Step 3  write dispatch, proven by a timing check
[ ] Step 4  runToolWithRetry + llmWithRetry
[ ] Step 5  maxIterations guard, proven by a scripted looping LLM
[ ] Step 6  wire all six demos in index.ts
[ ] Step 7  tsc --noEmit exit 0; pnpm dev shows all six demos
```

When you've ticked them all, commit it (following the tag convention), and —
before you do — re-read Step 8 once and make sure the five answers are *yours*.
