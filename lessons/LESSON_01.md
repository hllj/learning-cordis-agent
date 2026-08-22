# LESSON_01 — Part 2: Cordis Plugins, Context, Service Injection, and Plugin Lifecycle

We finished Part 1: a working agent composed by *hand*.

```ts
const llm = new LLMService()
const tools = new ToolRegistry()
tools.register(calculatorTool)
const agent = new AgentService(llm, tools)
```

It works. It is not yet a *Cordis* agent. Part 2 turns those three
hand-wired classes into Cordis plugins, and — much more important — makes you
understand the three ideas that make the plugin system useful rather than
decorative:

1. **Context** — the runtime container everything hangs off.
2. **Service injection** — how a plugin says "I need X" and the runtime
   delivers X, instead of the programmer wiring it.
3. **Plugin lifecycle** — how plugins start, wait, and get torn down.

Every claim in this lesson was verified against the *installed* version
(`cordis@4.0.0-rc.8`, from `cordiverse/cordis`) by reading its source and by
running probes against it — because LESSON_00 warned us this API evolves.

```text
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
           OpenAI        ToolRegistry    Agent Loop
```

⸻

## Step 0 — Sources for this lesson

What we studied before writing this:

- The **installed package itself** — `node_modules/cordis/`
  (`lib/*.d.ts` type declarations + `lib/index.js` implementation). This is
  the ground truth for `4.0.0-rc.8`; the README ships nearly empty, so the
  declarations *are* the documentation.
- The **cordiverse/cordis README** — "Meta-Framework of Spatiotemporal
  Composability … the API is not yet stable and may change without notice."
  (Confirms LESSON_00's warning: always check the installed version.)
- The **DeepSeek Harness docs** (`deepseek-harness.github.io`, the project
  our roadmap is modeled on):
  - *Cordis 入门* (cordis-primer) — the five core concepts condensed below.
  - *DeepSeek Harness 架构* — how a production agent maps responsibilities
    onto the context (`ctx.llm`, `ctx.tools`, `ctx.agents`, …). We use it in
    Step 12 as the north-star shape.

Everything marked **verified** below was either executed against rc.8 (probe
output shown) or read directly out of `lib/index.js`.

⸻

## Step 1 — The five core concepts (primer, then verified)

The DeepSeek Harness primer reduces Cordis to five ideas. They map one-to-one
onto what we are about to build:

1. **A plugin is an object that implements a Service.**
   Three equally valid shapes exist (function, object with `apply()`, class
   constructor). All three get `(ctx, config)` and may return a *disposer*.

2. **The context is the container of services.**
   A service occupies a stable `ctx.<key>` — `ctx.llm`, `ctx.tools`,
   `ctx.agents`. Other plugins find a service *by key*, never by importing a
   concrete class. (This is the "depend on abstractions" we already practiced
   with `ToolRegistry`; Cordis just makes it structural.)

3. **Declare dependencies with `inject`.**
   A plugin lists the services it needs. The runtime *waits* until every one
   is available before starting the plugin — loading order is expressed as a
   dependency graph, not as a manual call sequence (Step 4, verified).

4. **Typed events for communication.**
   Services talk via `emit` / `parallel` / `serial` / `waterfall` / `bail`,
   each with fixed semantics (observation, parallel fan-out, ordered
   execution, wrapping middleware, short-circuiting). We use events lightly
   in Part 2 (`ctx.on` for cleanup-friendly hooks); Part 6 goes deep.

5. **Registration is a reversible side effect.**
   Everything a plugin installs — a service, a listener, a tool — is undone
   when the plugin is disposed. That's the lifecycle promise (Step 4).

The primer's practice rules we will obey:

- Behavior lives in plugins: tool machinery → `ctx.tools`, model access →
  `ctx.llm`, agent orchestration → `ctx.agents`.
- Interception/policy → events; direct capability calls → service methods.
- **Every registration needs a disposer** — return a cleanup function from
  the plugin body or `ctx.effect(...)`. If teardown order matters, put the
  related registrations in *one* effect.

⸻

## Step 2 — Understand Context

`Context` is the runtime container. Creating one boots the runtime:

```ts
import { Context } from "cordis"

const ctx = new Context()
```

Immediately available on the context (verified in `context.d.ts` / probe):

| Member | What it is |
| --- | --- |
| `ctx.fiber` | the fiber (lifecycle unit) this context runs on |
| `ctx.events` | event dispatch (`on/once/emit/parallel/serial/bail/waterfall`) |
| `ctx.logger` | leveled logger service |
| `ctx.reflect` | service registry machinery (`get/set/provide/accessor/mixin` surface) |
| `ctx.registry` | the plugin registry (`plugin/inject`) |
| `ctx.root` | the root context (experimental) |
| `ctx.get(name)` / `ctx.set(name, value)` | read/write a service or value |
| `ctx.provide(name, value)` | register a service (returns a disposer) |
| `ctx.plugin(plugin, config?)` | register & start a plugin (returns a Fiber, awaitable) |
| `ctx.inject(deps, callback)` | shorthand for `plugin({ inject, apply: callback })` |
| `ctx.effect(callback)` | register effects; disposers run in reverse at teardown |
| `ctx.on(name, fn)` | register an event listener (self-disposing under the fiber) |

> These methods reach `ctx` through the *mixin* mechanism
> (`index.js:1045-1048`: `reflect`, `fiber`, `registry`, `events` mixed onto
> the Context proxy). That's why `ctx.get` works even though `Context` the
> class only declares base services.

**Verified:** the root context's fiber is created already
`ACTIVE` (probe printed `root fiber ACTIVE state: 2`). The root never needs
an explicit "start" — plugins you add to it start immediately.

The lifecycle-relevant method is `ctx.plugin()`, which returns a
**Fiber** object that is also thenable:

```ts
const fiber = ctx.plugin(MyPlugin)   // creates fiber, starts loading
await fiber                          // resolves on ACTIVE (or rejects on error)
```

⸻

## Step 3 — Understand Service Injection

Injection is the whole game. Three moving parts:

### 1. `provide` — a plugin registers a service

```ts
// a function-form plugin
const LLMPlugin = (ctx: Context) => {
  const llm = new LLMService()
  ctx.provide("llm", llm)          // register under the stable key
  // returning a disposer is optional but good hygiene
  return () => { /* close client etc. */ }
}
```

`provide` returns a disposer, and internally registers an *effect* on the
current fiber — so removing the plugin removes the service automatically
(concept 5).

### 2. `get` — someone reads a service

```ts
const llm = ctx.get("llm")          // strict: throws if missing
```

Reading through the proxied `ctx` also works: if Key X has been provided,
`ctx.x` resolves it lazily (verified through the class probe below).

### 3. `inject` — a plugin declares what it needs

Three syntactic forms, all equivalent intent:

```ts
// (a) array form — just names
static inject = ["llm", "tools"]

// (b) object form — with per-service config
static inject = { llm: {}, tools: {} }

// (c) decorator form (class fields / methods, standard decorators)
@Inject("llm")
llm!: LLMService
```

Declaring `inject` does two things:

- It **defers startup**: the plugin body does not run until every listed
  service is provided (verified — see Step 4).
- It makes the services available on the plugin's **own child context**, so
  inside the plugin you write `ctx.llm` / `ctx.tools` directly, not
  `ctx.get("llm")` (verified with the probe in Step 4).

**TypeScript side:** the `Context` interface is `declare module`-augmentable,
exactly how the production harness types its services:

```ts
// a small contracts file, e.g. src/plugins/context.ts
import type { Context } from "cordis"

declare module "cordis" {
  interface Context {
    llm: LLMService
    tools: ToolRegistry
    agents: AgentService
  }
}
```

Once that exists, `ctx.llm` is type-checked everywhere.

⸻

## Step 4 — Understand Plugin Lifecycle

### The fiber state machine

Every plugin registration creates a **Fiber** — the runtime's unit of
lifecycle. States (`fiber.d.ts`, `FiberState`):

```text
PENDING(0) ──► LOADING(1) ──► ACTIVE(2)
                 │
                 ▼
             FAILED(3)
ACTIVE ──► UNLOADING(5) ──► DISPOSED(4)
```

`await ctx.plugin(P)` waits until P's fiber reaches `ACTIVE`, or rejects if
it reaches `FAILED`.

### Startup is deferred to your dependencies (verified)

We probed a plugin that injects a service provided by a *later* plugin:

```text
state before provide (expect PENDING, body NOT run): 0 ["after-inject-created"]
state 10ms later, still no provider:                    0 ["after-inject-created"]
state after provide (expect ACTIVE, body run):          2 ["…","tools-provider","body-ran"]
```

Two consequences, both from `index.js` (`_refresh` sets the fiber's epoch to
`INACTIVE` while a dependency is missing; `notify` on provide triggers a
reload):

- **Registration order does not matter.** You can call
  `ctx.plugin(AgentPlugin)` *before* `ctx.plugin(LLMPlugin)` — the agent
  simply waits. This is the entire point of the container: the dependency
  graph replaces the manual ordering from Part 1.
- **Startup latency is correct by construction.** No more "did I register
  everything in the right order?" bugs.

### Config is validated at registration (verified)

A class plugin can declare a schema:

```ts
import { z } from "zod"

class AgentPlugin {
  static Config = z.object({
    maxIterations: z.number().int().min(1).default(3),
  })
  constructor(ctx: Context, config = { maxIterations: 3 }) { /* … */ }
}
```

`ctx.plugin(P)` validates `config` against `Config` through the
standard-schema protocol (`resolveConfig` calls `Config["~standard"].validate`,
`index.js:650`). zod v4 implements that protocol, which is why `z.object`
works directly.

**Gotcha (verified):** a plugin whose `Config` requires an object *rejects
`ctx.plugin(AgentPlugin)` with no config* — probe round 1 threw
`ValidationError: expected object, received undefined`. Either call
`ctx.plugin(AgentPlugin, {})`, or give the schema a default
(`.default({ maxIterations: 3 })`). Prefer the explicit `ctx.plugin(P, {})`.

### Disposal is LIFO, and it cascades (verified)

Every effect/registration the plugin makes is collected on its fiber; on
dispose they run in reverse order. Probe:

```text
after disposing beta then alpha:  […,"beta-disposed","alpha-disposed"]
```

(Create A, create B → dispose B before A. LIFO.)

Cascading: when a *provider* plugin is disposed, its services disappear and
every dependent fiber is notified and unloaded too — the dependency graph
tears down in reverse of how it built up. That's the "reversible side
effect" promise: nothing leaks, nothing needs manual cleanup.

Plugin fibers expose `fiber.dispose()`; the registry exposes
`ctx.registry.delete(plugin)`; the root's own teardown is
`ctx.fiber.dispose()` (verified the root fiber carries `dispose`).

⸻

## Step 5 — The conversion plan (Part 2's real work)

Target dependency graph — note it is *identical* to the one we hand-wired,
except the runtime now owns it:

```text
AgentPlugin  ─── requires ───► LLMPlugin      (ctx.llm)
AgentPlugin  ─── requires ───► ToolPlugin      (ctx.tools)
```

We keep every class from Part 1 — `LLMService`, `ToolRegistry`,
`AgentService`, the calculator — exactly as they are. The plugins are thin
adapters that mount those implementations onto the context. That preserves
the hexagonal structure: implementations stay pure, Cordis concerns stay in
the plugin layer.

New/changed files:

```text
src/
├── index.ts                     ← bootstrap: Context + ctx.plugin(...)
├── config.ts                    ← (kept from before)
├── plugins/
│   ├── context.ts               ← NEW: declare module "cordis" (typed services)
│   ├── llms.ts                  ← + LLMPlugin (function form, provides ctx.llm)
│   ├── tools.ts                 ← + ToolPlugin (object form, provides ctx.tools)
│   └── agent.ts                 ← + AgentPlugin (class form, injects llm+tools,
│                                                   provides ctx.agents)
└── tools/
    └── calculator.ts            ← unchanged (pure capability)
```

We deliberately show one plugin form per file — you will meet all three in
the wild.

⸻

## Step 6 — Convert LLMService → LLMPlugin (function form)

`src/plugins/llms.ts`. The class body is untouched; add the plugin below it:

```ts
import OpenAI from "openai"
import { Context } from "cordis"
import { getLLMConfig, type LLMConfig } from "../config.js"

export class LLMService {
  private client: OpenAI

  constructor(private config: LLMConfig = getLLMConfig()) {
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseUrl,
    })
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
    })
  }
}

// Function-form plugin: (ctx, config?) => disposer?
export function LLMPlugin(ctx: Context) {
  const llm = new LLMService()
  ctx.provide("llm", llm)
  // nothing to release for this service today, but keep the hook:
  return () => {
    // (close an HTTP client / cancel timers here if added later)
  }
}
```

Notes:

- `LLMService` stays constructible for tests — the plugin is an adapter, not
  a rewrite.
- `ctx.provide` returns a disposer, which the fiber collects automatically.
  Returning a function is just extra hygiene; `provide` alone already
  unregisters on teardown.

⸻

## Step 7 — Convert ToolRegistry → ToolPlugin (object form)

`src/plugins/tools.ts`. Keep `ToolDefinition`, `calculatorTool`,
`ToolRegistry`, `toLLMToolDefinition` unchanged, then:

```ts
import { Context, type Plugin } from "cordis"
import { calculator, calculatorSchema } from "../tools/calculator.js"

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: unknown) => Promise<string>
}

export const calculatorTool: ToolDefinition = { /* … as in Part 1 … */ }

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>()
  register(tool: ToolDefinition): void { this.tools.set(tool.name, tool) }
  get(name: string) { return this.tools.get(name) }
  getAll() { return Array.from(this.tools.values()) }
}

export function toLLMToolDefinition(tool: ToolDefinition) { /* … as in Part 1 … */ }

// Object-form plugin: { apply(ctx, config) }
export const ToolPlugin: Plugin.Object = {
  apply(ctx) {
    const registry = new ToolRegistry()
    registry.register(calculatorTool)
    ctx.provide("tools", registry)
    // no disposer needed: provide() self-disposes with the fiber
  },
}
```

Registration now happens *inside the plugin*, not in `index.ts`. Adding a
tool later = editing `ToolPlugin.apply` (or registering more plugins that
`provide` additional registries — Part 3).

⸻

## Step 8 — Convert AgentService → AgentPlugin (class form)

`src/plugins/agent.ts`. Two parts: keep the loop in `AgentService` (it stays
pure — constructor `(llm, tools)` unchanged), then add a class-form plugin
that injects the dependencies and mounts the service:

```ts
import { Context } from "cordis"
import { z } from "zod"
import OpenAI from "openai"
import { LLMService } from "./llms.js"
import { ToolRegistry, toLLMToolDefinition } from "./tools.js"

export class AgentService {
  constructor(
    private llm: LLMService,
    private tools: ToolRegistry,
  ) {}
  async run(userMessage: string): Promise<string> {
    /* … the loop from Part 1, unchanged … */
  }
}

// Class-form plugin: constructor(ctx, config), static inject/Config/provide
export class AgentPlugin {
  static inject = ["llm", "tools"]
  static Config = z
    .object({ maxIterations: z.number().int().min(1).default(3) })
    .default({ maxIterations: 3 })

  constructor(ctx: Context, config: Partial<{ maxIterations: number }> = {}) {
    const { maxIterations = 3 } = config
    const agent = new AgentService(ctx.llm, ctx.tools)  // injected!
    ctx.provide("agents", agent)
    // optional: cap the loop with maxIterations in a later refactor
  }
}
```

What changed emotionally:

| Part 1 (manual) | Part 2 (Cordis) |
| --- | --- |
| `new AgentService(llm, tools)` | `ctx.llm` + `ctx.tools` arrive via `inject` |
| program order in `index.ts` decides wiring | the dependency graph decides startup |
| nothing auto-cleans | plugin removal tears everything down |

`.default({ maxIterations: 3 })` on the schema is what lets
`ctx.plugin(AgentPlugin, {})` validate cleanly — remember Step 4's gotcha.

⸻

## Step 9 — Bootstrap with `ctx.plugin` (`src/index.ts`)

```ts
import { Context } from "cordis"
import "./plugins/context.js"            // typed ctx.llm / ctx.tools / ctx.agents
import { LLMPlugin } from "./plugins/llms.js"
import { ToolPlugin } from "./plugins/tools.js"
import { AgentPlugin } from "./plugins/agent.js"

async function main() {
  const ctx = new Context()

  await ctx.plugin(LLMPlugin)
  await ctx.plugin(ToolPlugin)
  await ctx.plugin(AgentPlugin, {})

  const result = await ctx.agents.run("What is 25 multiplied by 4?")
  console.log("\nFinal answer:")
  console.log(result)
}

main().catch(console.error)
```

`await ctx.plugin(...)` starts each plugin and waits for ACTIVE — replacing
the old `new` + `register` sequence. The import of `./plugins/context.js` is
side-effectful (declaration merging); include it once in the entrypoint.

**Try the order-independence claim yourself** — register the agent *before* its
providers. Order of registration no longer matters, but one nuance from our
probe: `await` resolves even while the fiber is still `PENDING`, and the
reload after `provide` happens on the next tick. So keep a reference and
await it *after* the providers:

```ts
const agent = ctx.plugin(AgentPlugin, {})   // starts PENDING, waits for llm+tools
await ctx.plugin(LLMPlugin)                  // provides ctx.llm
await ctx.plugin(ToolPlugin)                 // provides ctx.tools → agent reloads
await agent                                 // now ACTIVE, body has run
```

(Verified: a fiber whose dependency was missing stayed at state `0`
(PENDING) with its body unrun until the dependency appeared, then moved to
`2` (ACTIVE).)

Expected output — identical to Part 1's, because the agent loop is
unchanged:

```text
→ Calling model...
→ Tool: calculator
→ Arguments: { a: 25, b: 4, operation: "multiply" }
→ Result: 100
→ Calling model...
Final answer:
25 multiplied by 4 is 100.
```

⸻

## Step 10 — What Cordis actually manages now

| Concern | Part 1 (you) | Part 2 (Cordis) |
| --- | --- | --- |
| Service discovery | imports + constructor args | `ctx.get` / `ctx.<key>` via `inject`/`provide` |
| Startup order | order of `new` calls in `index.ts` | dependency graph (inject) |
| Config validation | none | `static Config` (standard-schema) |
| Teardown | none (process exit) | fiber effects, LIFO, cascading |
| Adding a plugin | edit `index.ts` again | register one more `ctx.plugin(...)` |

The next two features (Part 3: more tools, tool errors, retries; Part 5:
MCP/filesystem/shell) will keep needing `index.ts` editing — but only to add
*one line each*: `ctx.plugin(WeatherPlugin)`, `ctx.plugin(MCPServerPlugin)`.
That is what "the container resolves the relationships" buys us.

⸻

## Step 11 — Verify

```sh
pnpm exec tsc --noEmit
pnpm dev
```

- `tsc` must pass with the augmented `context.ts` (declare-module merging is
  type-checked).
- `pnpm dev` must print the same tool-call flow as Part 1.
- Roll the mental model: *who provides `ctx.llm`? who consumes it?* — if you
  can answer that for all three services, service injection is understood.

> **Gotcha — `import { Context } from "cordis"` fails type-check (TS2305).**
> This is a real, verified issue with the installed `cordis@4.0.0-rc.8`:
> its `lib/index.d.ts` re-exports via *extensionless* relative paths
> (`export * from './context'`, `'./events'`, …), which are illegal under
> `moduleResolution: NodeNext` (TS2834). With `skipLibCheck: true` the
> internal error is swallowed but the re-exports never resolve — leaving the
> module looking *empty*, hence TS2305. The runtime works (the compiled
> `index.js` inlines all exports), so `tsx` runs fine while `tsc` fails.
> **The fix:** use bundler-style resolution, which the cordis ecosystem
> itself targets:
>
> ```jsonc
> // tsconfig.json
> { "compilerOptions": { "module": "ESNext", "moduleResolution": "Bundler" } }
> ```
>
> Verified: `tsc --noEmit` passes with exit 0 and a runtime smoke test
> (`new Context()` → `ctx.provide/get`) passes under `tsx`.

⸻

## Step 12 — The north star: how DeepSeek Harness maps the same concepts

The real harness (the project our roadmap imitates) pushes the same five
concepts further. From its architecture reference:

| Package | Responsibility | ctx key |
| --- | --- | --- |
| `core/session` | append-only SessionEvent log + memory store | `ctx.sessions` |
| `core/system-prompt` | prompt fragments + tool schema assembly | `ctx.systemPrompt` |
| `core/tools` | scoped tool registry + gated execution pipeline | `ctx.tools` |
| `core/agent` | Agent interface, active-agent registry, `agent/*` events | `ctx.agents` |
| `core/agent-loop` | the default driver implementing the Agent interface | `ctx.agentLoop` |
| `core/scope` | per-agent scoping primitives | (library, no key) |
| `llm/llm` | message/stream vocab + adapter seam | `ctx.llm` |

Its turn flow is our loop, blown up with events between every stage:

```text
textturn/start → agent/pre-step → step/start
  → agent/request → llm/stream → assistant/message
  → tool/call* → tools/pre-execute → tools/execute → tools/post-execute → tool/result*
  → step/end → agent/turn-stopping → turn/end
```

Every seam is replaceable — swap the model adapter, swap the tool executor,
and the rest of the product is untouched. Our tiny project is the same
shape: `change a provider, not the loop`. That's the destination Part 2 is
aiming at; everything after this lesson extends the same plugin skeleton.

⸻

## Step 13 — Part 2 checklist (now understood)

```text
[x] Understand Context             — Step 2
[x] Understand service injection    — Steps 3, 5-8
[x] Understand plugin lifecycle     — Step 4
[ ] Convert LLMService   → plugin   — Step 6 (code ready)
[ ] Convert ToolRegistry → plugin   — Step 7 (code ready)
[ ] Convert AgentService → plugin   — Step 8 (code ready)
[ ] Bootstrap with ctx.plugin       — Step 9 (code ready)
[ ] Verify tsc + pnpm dev           — Step 11
```

The "convert" boxes are checked by *applying* the code above. The
"understand" boxes were the real goal of Part 2 — and they are verified
facts about your installed version, not an abstraction.

Part 3 will extend the plugin skeleton: multiple tools, parallel tool calls,
tool errors, retries, and a max-iterations guard (our `maxIterations` config
finally gets used).

⸻

## Appendix — Applied: the working Lesson 01 code (as built)

This appendix is the *delta* between the lesson body and the code that
actually compiles and runs in this repo. It documents every fix applied
while following the lesson, so if you hit a wall you can compare against
these files directly.

### A.1 — `tsconfig.json`: bundler resolution (required for `cordis@4.0.0-rc.8`)

`import { Context } from "cordis"` fails type-check with
`TS2305: no exported member 'Context'` under `moduleResolution: NodeNext`.
Root cause: the installed `cordis@4.0.0-rc.8` ships `lib/index.d.ts` with
*extensionless* relative re-exports (`export * from './context'`, …), which
are illegal under NodeNext (TS2834). With `skipLibCheck: true` the internal
error is swallowed but the re-exports never resolve — the module looks
*empty*. Runtime is unaffected (the compiled `lib/index.js` inlines its
exports), which is why `tsx` ran while `tsc` failed.

The cordis ecosystem itself targets bundler-style resolution. Current
`tsconfig.json` core:

```jsonc
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "types": ["node"],
    "lib": ["ES2022"],
    "outDir": "dist"
  },
  "include": ["src"]
}
```

### A.2 — `src/plugins/context.ts`: typed service contracts (the missing file)

The three conversion errors after coding Steps 6–9 were:

```text
src/index.ts(23,30):        Property 'agents' does not exist on type 'Context'
src/plugins/agent.ts(79,44): Property 'llm' does not exist on type 'Context'
src/plugins/agent.ts(79,53): Property 'tools' does not exist on type 'Context'
```

`ctx.llm` / `ctx.tools` / `ctx.agents` work at runtime (inject provides them)
but `Context` doesn't declare them. The fix is the declare-module
augmentation from Step 3 — the one file that makes `ctx.<key>` typed
project-wide:

```ts
// src/plugins/context.ts — the INTERFACE version (contracts, not implementations)
import type { LLM } from "./llms.js";
import type { ToolRegistry } from "./tools.js";
import type { Agent } from "./agent.js";

declare module "cordis" {
    interface Context {
        llm: LLM;
        tools: ToolRegistry;
        agents: Agent;
    }
}
```

**Important:** in its current (final) form this file types the keys with the
**contract interfaces** (`LLM`, `ToolRegistry`, `Agent`), never the concrete
classes — that's the hexagonal seam (Appendix A.2b). The interfaces live
beside their implementations (Step 6–8 files) and the classes `implements`
them.

Notes:

- It is a **side-effect module**: nothing is exported; importing it once (in
  `index.ts`) is enough for the augmentation to apply everywhere.
- `import type { Context } from "cordis"` is **not** needed here — the
  `declare module "cordis" { interface Context { … } }` re-opens the
  ambient interface directly. Adding it produces a `TS6196` unused-import
  warning.

### A.2b — the interface seam: contracts, not implementations

`context.ts` types every `ctx.<key>` with a **contract interface**, not the
concrete class. That's the hexagonal seam (depend on abstractions):

| Interface (contract) | File | Concrete implementation `implements` it |
| --- | --- | --- |
| `LLM` | `src/plugins/llms.ts` | `LLMService implements LLM` |
| `ToolRegistry` | `src/plugins/tools.ts` | `DefaultToolRegistry implements ToolRegistry` |
| `Agent` | `src/plugins/agent.ts` | `AgentService implements Agent` |

```ts
// llms.ts — contract + implementation side by side
/** Contract for a chat-completion provider — resolved via `ctx.llm`. */
export interface LLM {
    chat(
        messages: OpenAI.Chat.ChatCompletionMessageParam[],
        tools?: OpenAI.Chat.ChatCompletionTool[],
    ): Promise<OpenAI.Chat.ChatCompletion>;
}

export class LLMService implements LLM { /* … */ }
```

Consumers (`AgentService`, `AgentPlugin`) depend on the **interfaces**, so any
provider implementing `LLM` / `ToolRegistry` / `Agent` can be swapped in
(one provider per seam) without touching consumers — the same "change a
provider, not the loop" property the production harness relies on. The
implementation class for the registry was renamed
`ToolRegistry` → `DefaultToolRegistry` so the interface can own the name. `tsc`
exit 0 and `pnpm dev` verify the refactor.

### A.3 — `src/index.ts`: final bootstrap (what runs)

```ts
import { LLMPlugin } from "./plugins/llms.js";
import { ToolPlugin } from "./plugins/tools.js";
import { AgentPlugin } from "./plugins/agent.js";
import "./plugins/context.js"; // typed ctx.llm / ctx.tools / ctx.agents
import { Context } from "cordis";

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
```

The old hand-wired block (`new LLMService()` … `new AgentService(llm, tools)`)
is gone from `index.ts` — replaced by three `ctx.plugin(...)` calls and one
service call through the injected `ctx.agents`.

### A.4 — the three plugin forms + the interface seam, as shipped

| Form | File | Contract (interface) | Provides / needs |
| --- | --- | --- | --- |
| **function** | `src/plugins/llms.ts` → `LLMPlugin(ctx)` | `LLM` (`LLMService implements LLM`) | provides `ctx.llm`; returns a disposer |
| **object** | `src/plugins/tools.ts` → `ToolPlugin` (`Plugin.Object` with `apply`) | `ToolRegistry` (`DefaultToolRegistry implements ToolRegistry`) | provides `ctx.tools`; registers calculator inside `apply` |
| **class** | `src/plugins/agent.ts` → `AgentPlugin` (`static inject = ["llm", "tools"]`, `static Config`) | `Agent` (`AgentService implements Agent`) | injects `ctx.llm` + `ctx.tools`; provides `ctx.agents` |

`LLMPlugin`'s body (the function form was truncated mid-edit during coding,
which produced `TS2391`/`TS7010` until completed):

```ts
export function LLMPlugin(ctx: Context) {
    const llm = new LLMService();
    ctx.provide("llm", llm);
    return () => {
        // (close an HTTP client / cancel timers here if added later)
    };
}
```

### A.5 — verified output

```sh
pnpm exec tsc --noEmit   # exit 0
pnpm dev
```

```text
→ Calling model...
→ Tool: calculator
→ Arguments: { a: 100.2, b: 4, operation: 'multiply' }
→ Result: 400.8
→ Calling model...
Final answer: 100.20 × 4 = **400.8**.
```

### A.6 — mental model after the fix

- **Who provides `ctx.llm`?** `LLMPlugin` (function form) → `ctx.provide("llm", new LLMService())`.
- **Who provides `ctx.tools`?** `ToolPlugin` (object form) → `ctx.provide("tools", new DefaultToolRegistry())`.
- **Who provides `ctx.agents`?** `AgentPlugin` (class form) → `ctx.provide("agents", new AgentService(ctx.llm, ctx.tools))`, after `ctx.llm`/`ctx.tools` arrive via `inject`.
- **What type does `ctx.llm` / `ctx.tools` / `ctx.agents` have?** the **contract interfaces** `LLM` / `ToolRegistry` / `Agent` — set in `context.ts` (declaration merging).
- **Why did it fail before?** missing `context.ts` (typing) and NodeNext vs. Bundler (module resolution) — both now fixed and verified. A later pass replaced the concrete-class types with interfaces (the hexagonal seam).

Part 2 — Done

[x] Convert LLMService → Cordis Plugin
[x] Convert ToolRegistry → Cordis Plugin
[x] Convert AgentService → Cordis Plugin
[x] Understand Context
[x] Understand service injection
[x] Understand plugin lifecycle