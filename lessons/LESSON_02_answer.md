# LESSON_02 — Step 8 Self-Test Answers (Part 3)

Reference answers for the five questions in LESSON_02 Step 8. Read these the
way you'd read the flipped cards — understand each, then close the file and
say it out loud in your own words.

## Q1 — Why is dispatch split into exclusive-barriers and parallel pools?

**The one-liner:** only calls the *tool's own contract* says may overlap are
parallelized; everything else runs alone as an ordering barrier, because the
loop cannot see inside a tool body.

- **Unsafe** calls run **alone** (exclusive) — they form an *ordering
  barrier*: nothing may interleave with them, and they split the batch into
  groups around them.
- **Safe** calls are batched into **maximal runs of consecutive**
  parallel-safe calls, dispatched together with `Promise.all` up to a
  `maxParallelToolCalls` cap. Results re-emit in original call order.
- **What makes a call unsafe:** shared *writable* state — two calls at the
  same instant could mutate the same thing and change each other's outcome.
  Not "heavy I/O" — read-only I/O (`readFile`, `weather`) is fine to
  overlap; writing the same file, mutating a module counter, double-spending
  a billed API via a cache miss, consuming an ambient cursor is not.
- **Who decides:** the *tool author*, via `isConcurrencySafe` on the
  `ToolDefinition` (harness: `isConcurrencySafe(args)` — a pure synchronous
  classifier). The loop never guesses — only `true` opts in; missing,
  unknown, hidden, invalid, or throwing classifiers are **exclusive**
  (fail-closed).

## Q2 — Where does a tool error go?

**The one-liner:** a throwing tool is *captured at the dispatch edge* and
repackaged into a normal tool *result* — it never flies through the loop as
an exception.

- The flow: `tool.execute()` throws → the edge (`runToolWithRetry` /
  registry pipeline) **catches** it → becomes a **value**:
  `{ toolCallId, content: "[error] <tool>: <message>" }` (harness:
  structured `{ isError: true, error: { message, info } }`) → delivered via
  **`emit()`** → pushed into chat as a **`role: "tool"` message tied to its
  `tool_call_id`** → the **next** model request reads the `[error]` text and
  chooses the recovery (e.g. Atlantis → call `weather("Paris")`).
- **Why it must never throw:** an uncaught error aborts the **whole turn** —
  the remaining sibling calls never run, the `tool_calls` message is left
  dangling with no `tool` responses (breaking the API contract), and no
  final answer reaches the user.
- Harness rule (verbatim): *"unknown tools and throwing tools become
  structured errors … the call fails but does not terminate the current
  turn."* → **an error is data flowing to the model, not control flow out
  of the loop.**

## Q3 — Who owns retry, and how are the two edges different?

**The one-liner:** the **loop** owns retry — the capabilities know nothing
about it — and the two edges differ by *what the failure can attach to*.

- **Owner is the loop, not config, not the tool body.** Config
  (`toolRetries`, `llmRetries`) only supplies the counts. The wrappers live
  in `agent.ts`: `runToolWithRetry` (wraps the tool body) and
  `llmWithRetry` (wraps the model request). `flaky()` just *throws*; the
  loop catches and is the one that retries. A tool retrying itself would be
  the anti-pattern — it could never report a final error, and no policy
  could control it.
- **Model-request retry — retry the same request, eventually throw:**
  transient provider/network failure → retry up to `llmRetries` → final
  failure **throws**, the turn aborts. Why throwing is OK here: there is no
  completion, no `tool_calls`, no message identity — **nothing to attach the
  error to**, so recovery must happen outside the turn.
- **Tool-dispatch retry — retry the same call, never throw:** e.g. flaky's
  first call → retry up to `toolRetries` → final failure is **repackaged**
  as an `[error]` result attached to the `tool_call_id`, handed back as a
  `role: "tool"` message, and the **model decides the next call**. The
  failure has a handle, so it becomes the model's next *input*.
- **Why retry the tool body at all:** to save a model round-trip on
  *transient* tool failures (flaky demonstrates it — retry succeeds, no
  second model call needed).
- **Why bounded:** tool failures can be deterministic (Atlantis — never
  succeeds); unbounded retry would spin the loop. `maxIterations` = outer
  bound for the turn; `toolRetries` = inner bound for one call.
- **Harness architecture:** model retry is **provider-owned**
  (`packages/llm/llm-retry`, a `retryPolicy`); tool retry is a
  `tools/execute` **around-dispatch waterfall** wrapper. Our project ports
  both into the loop — the correct simplification.

## Q4 — How does the max-iterations guard make turn-close unconditional?

**The one-liner:** the loop stops *depending on the model to close* and
replaces it with arithmetic — after `maxIterations` model calls the turn
ends, no matter what the model does.

- The loop's only *normal* close is conditional: the model must eventually
  return a plain answer without `tool_calls`. That can't be trusted (long
  tasks, buggy/stub models like the `loopForever` demo, provider glitches).
- The guard sits at the **top of the `while` loop, before the next model
  call** — `if (iterations >= max)` → so `maxIterations: 3` means *3 model
  calls max, ever*; you never make a call you're not entitled to.
- The guard message is the **return value** of the turn —
  `return "Reached max iterations (3)"`. It doesn't just stop; it closes
  *gracefully*, returning a defined answer. Turn "owes no work" and ends
  clean.
- Side benefit: each iteration is a **paid model request**, so the cap is a
  budget/rate governor.
- **Where it lives in the harness:** the agent-loop driver's `Config`
  (`packages/core/agent-loop/src/index.ts` — "maxIterations-style
  turn-closing logic"), surfaced as `ctx.agentLoop` config — a turn-closing
  *policy*, not loop-baked imperative code. It is complemented by the normal
  close path: a successful tool result may carry `concludesTurn: true`
  ("the agent loop stops after committing this successful result batch").
  Normal close or forced close — **always closes**.

## Q5 — Name the seam each of the five items sits at

**The one-liner:** the *tool machine* (`ctx.tools` + `tools/*`) handles
everything about one call; the *turn machine* (`ctx.agentLoop`) decides how
the loop iterates and closes.

| Item | Seam | What lives there |
| --- | --- | --- |
| Multiple tools | `ctx.tools` | the **registry** — `register()` / `schemas()`, one registry, many `ToolDefinition`s |
| Parallel tool calls | `ctx.tools` | the classifier: `executionMode()` reads `isConcurrencySafe`, and the loop then builds exclusive barriers + rolling parallel pools |
| Tool errors | `tools/*` events | the **pipeline** normalizes throws/unknowns into structured `{ isError: true, error }` results (`tools/execute`, `tools/post-execute`) — "fails but does not terminate the turn" |
| Retry | `tools/execute` **waterfall** + `ctx.agentLoop` | tool retry = around-dispatch waterfall wrapper on `tools/execute`; model retry = provider-owned `retryPolicy` (config lives on the loop) |
| Max iterations | `ctx.agentLoop` config | the agent-loop driver's `Config` — a turn-closing policy |

- **Why max iterations gets its own seam:** ending a *turn* is the loop's
  job, not any single tool's — that boundary is the point of the question.
- **Trap 1:** "parallel" is *not* a seam — there is no `ctx.scheduler`; the
  loop computes parallelism from `ctx.tools.executionMode()` + the
  per-definition metadata.
- **Trap 2:** "retry" is *not* one seam — tool retry and model retry are
  deliberately different mechanisms (waterfall wrapper vs provider-owned
  policy), exactly what Q3 made you name.

---

## Before you say it out loud — the two verification caveats

- Demos 5 (max-iterations guard) and 6 (parallel scheduler) were verified
  **deterministically** (scripted looping LLM → `Reached max iterations (3)`;
  5-call batch → `elapsed ~454ms`, original order, `Running 2 calls in
  parallel` twice).
- Demos 1–4 (multiple tools, error recovery, retry, calculator regression)
  need a **live model** — run `pnpm dev` once to watch `[error] No weather
  data for Atlantis`, `→ Tool failed (attempt 1/2), retrying…` →
  `→ Retry succeeded`, and the parallel tool-call groups print in the log.
