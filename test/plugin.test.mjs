import test from "node:test"
import assert from "node:assert/strict"
import plugin, {
  LEDGER_INSTRUCTION,
  INSTRUCTION_SENTINEL,
  isInstructionMessage,
  stripInstructionMessages,
} from "../src/index.js"

// The failure class these pin: the plugin must rewrite the OUTGOING request
// (stored reasoning untouched) and must fail OPEN — a hook error, a non-JSON
// body, or a non-primary request must never break a turn. Registration must
// be scoped to the morgana provider only. The ledger carried forward is the
// MODEL'S OWN SETTLED:/AVOID:/GAP: block (reasoning channel or visible text
// part); the plugin never synthesizes one. The instruction itself is
// injected by the plugin on the first step (MoE models only) and stripped
// again from the ctx — never a global/agent prompt.

function fakeCtx(hooks, options) {
  return {
    options,
    session: {
      hook: async (name, handler, filter) => {
        hooks.push({ name, handler, filter })
        return { dispose: async () => {} }
      },
      synthetic: async (input) => {
        fakeCtx.syntheticCalls.push(input)
        return { id: `msg_${fakeCtx.syntheticCalls.length}`, type: "synthetic", ...input }
      },
    },
  }
}
fakeCtx.syntheticCalls = []

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

async function setupPlugin(options = {}) {
  fakeCtx.syntheticCalls = []
  const hooks = []
  // Isolated durable marker dir per setup so once-only markers never leak
  // between tests (the production default is /var/tmp/mg3-smartbriefs-state).
  const stateDir = mkdtempSync(join(tmpdir(), "mg3-sb-state-"))
  const cleanup0 = await plugin.setup(fakeCtx(hooks, { ...options, stateDir }))
  const cleanup = async () => {
    await cleanup0()
    try { rmSync(stateDir, { recursive: true, force: true }) } catch {}
  }
  return { hooks, cleanup, stateDir }
}

function hookOf(hooks, name) {
  return hooks.find((h) => h.name === name)?.handler
}

function makeEvent({ body, kind = "primary", providerID = "morgana", modelId = "5090-nano", sessionID = "ses_test" }) {
  return {
    sessionID,
    agent: "build",
    model: { id: modelId, providerID },
    kind,
    request: new Request("http://127.0.0.1:9090/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  }
}

// HISTORY mirrors the live evidence: one turn whose ledger is in the
// reasoning channel, one whose ledger is a visible text part, one with no
// ledger at all, and a reasoning-only turn with no calls.
const HISTORY = {
  model: "5090-nano",
  max_completion_tokens: 262144,
  messages: [
    { role: "user", content: "investigate" },
    {
      role: "assistant",
      content: "Reading HANDOVER.",
      reasoning_content:
        "Should I read HANDOVER first? But wait, maybe grep is faster. The HANDOVER links the plan, so I will read HANDOVER first.\nSETTLED: doubted whether grep or HANDOVER first — concluded the HANDOVER links the plan, so I read HANDOVER first",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"HANDOVER.md"}' } },
      ],
    },
    { role: "tool", content: "file body", tool_call_id: "call_1" },
    {
      role: "assistant",
      content: "SETTLED: doubted whether the visible channel counts — concluded it does",
      reasoning_content: "raw deliberation, but wait…",
    },
    {
      role: "assistant",
      content: "Plain answer.",
      reasoning_content: "Should I? Maybe. Perhaps.",
    },
    { role: "assistant", reasoning_content: "Thinking only, no calls." },
  ],
}

test("plugin registers http.request and experimental.step hooks, http.request scoped to morgana", async () => {
  const { hooks, cleanup } = await setupPlugin({})
  assert.deepEqual(hooks.map((h) => h.name).sort(), ["experimental.step", "http.request"])
  assert.deepEqual(hooks.find((h) => h.name === "http.request").filter, { providerID: "morgana" })
  await cleanup()
})

test("hook rewrites assistant history: reasoning gone, ledgers carried, tool history intact", async () => {
  const { hooks } = await setupPlugin({})
  const event = makeEvent({ body: HISTORY })
  await hookOf(hooks, "http.request")(event)
  const sent = await event.request.json()
  assert.ok(!JSON.stringify(sent).includes("reasoning_content"))
  assert.equal(sent.max_completion_tokens, 262144) // model capacity untouched
  assert.equal(sent.messages.length, 5) // reasoning-only turn dropped
  assert.equal(sent.messages[1].tool_calls[0].id, "call_1")
  assert.match(sent.messages[1].content, /Reading HANDOVER\./)
  assert.match(sent.messages[1].content, /SETTLED: doubted whether grep or HANDOVER first/)
  assert.match(sent.messages[1].content, /concluded the HANDOVER links the plan/)
  assert.deepEqual(sent.messages[2], { role: "tool", content: "file body", tool_call_id: "call_1" })
  // Visible-channel ledger kept verbatim, no duplication.
  assert.equal(sent.messages[3].content, "SETTLED: doubted whether the visible channel counts — concluded it does")
  // No ledger written: content unchanged, reasoning stripped, nothing invented.
  assert.equal(sent.messages[4].content, "Plain answer.")
})

test("hook leaves compaction, title and generate requests alone", async () => {
  const { hooks } = await setupPlugin({})
  for (const kind of ["compaction", "title", "generate"]) {
    const event = makeEvent({ body: HISTORY, kind })
    await hookOf(hooks, "http.request")(event)
    const sent = await event.request.json()
    assert.ok(JSON.stringify(sent).includes("reasoning_content"), `${kind} must not be rewritten`)
  }
})

test("hook leaves other providers alone", async () => {
  const { hooks } = await setupPlugin({})
  const event = makeEvent({ body: HISTORY, providerID: "zen" })
  await hookOf(hooks, "http.request")(event)
  const sent = await event.request.json()
  assert.ok(JSON.stringify(sent).includes("reasoning_content"))
})

test("hook fails open on non-JSON and on a body without messages", async () => {
  const { hooks } = await setupPlugin({})
  const raw = makeEvent({ body: "not json" })
  await hookOf(hooks, "http.request")(raw)
  assert.equal(await raw.request.text(), "not json")

  const noMsgs = makeEvent({ body: { model: "5090-nano" } })
  await hookOf(hooks, "http.request")(noMsgs)
  assert.deepEqual(await noMsgs.request.json(), { model: "5090-nano" })
})

test("hook never throws, even on a malformed event", async () => {
  const { hooks } = await setupPlugin({})
  await hookOf(hooks, "http.request")({})
  await hookOf(hooks, "http.request")({ request: null })
  await hookOf(hooks, "http.request")(null)
})

test("plugin is inert (no hook) when the host has no session.hook surface", async () => {
  const cleanup = await plugin.setup({ options: {}, session: {} })
  assert.equal(typeof cleanup, "function")
  await cleanup()
})

test("plugin honours a configured providerID and ledger cap", async () => {
  const { hooks } = await setupPlugin({ providerID: "ps5-parent", ledgerMaxChars: 60 })
  assert.deepEqual(hooks.find((h) => h.name === "http.request").filter, { providerID: "ps5-parent" })
  const event = makeEvent({ body: HISTORY, providerID: "ps5-parent" })
  await hookOf(hooks, "http.request")(event)
  const sent = await event.request.json()
  assert.ok(!JSON.stringify(sent).includes("reasoning_content"))
  const ledgerLine = sent.messages[1].content.split("\n")[1]
  assert.ok(ledgerLine.startsWith("SETTLED: "))
  assert.ok(ledgerLine.length <= 60, `ledger ${ledgerLine.length} chars exceeds 60: ${ledgerLine}`)
  // A visible-channel ledger's own text is the turn's content, not a plugin
  // construction — the cap does not rewrite it.
  assert.equal(sent.messages[3].content, "SETTLED: doubted whether the visible channel counts — concluded it does")
})

test("step hook injects the instruction exactly once, on the first step, as a no-wake synthetic", async () => {
  const { hooks } = await setupPlugin({})
  const step = hookOf(hooks, "experimental.step")
  await step({ sessionID: "ses_inject", first: false })
  assert.equal(fakeCtx.syntheticCalls.length, 0, "non-first steps inject nothing")
  await step({ sessionID: "ses_inject", first: true })
  assert.equal(fakeCtx.syntheticCalls.length, 1)
  const call = fakeCtx.syntheticCalls[0]
  assert.equal(call.sessionID, "ses_inject")
  assert.equal(call.text, LEDGER_INSTRUCTION)
  assert.equal(call.resume, false, "invisible pickup — no runner wake")
  assert.deepEqual(call.metadata, { smartbriefs: { kind: "instruction" } })
  await step({ sessionID: "ses_inject", first: true })
  assert.equal(fakeCtx.syntheticCalls.length, 1, "re-fire injects nothing twice")
  assert.ok(LEDGER_INSTRUCTION.startsWith(INSTRUCTION_SENTINEL))
  assert.match(LEDGER_INSTRUCTION, /SETTLED:/)
  assert.match(LEDGER_INSTRUCTION, /never a summary/)
})

test("step hook does not re-inject on a resumed session after the decision is recorded", async () => {
  // Live gate 2026-12-26: `first` re-fires on every resumed turn, so a
  // guard keyed only on the step would re-inject once per turn. The
  // decision is recorded on the first primary request; a later first-step
  // must inject nothing.
  const { hooks, cleanup } = await setupPlugin({})
  await hookOf(hooks, "experimental.step")({ sessionID: "ses_resume", first: true })
  assert.equal(fakeCtx.syntheticCalls.length, 1)
  const withInstruction = { ...HISTORY, messages: [{ role: "user", content: LEDGER_INSTRUCTION }, ...HISTORY.messages] }
  await hookOf(hooks, "http.request")(makeEvent({ body: withInstruction, modelId: "5090-qwen4", sessionID: "ses_resume" }))
  await hookOf(hooks, "experimental.step")({ sessionID: "ses_resume", first: true })
  assert.equal(fakeCtx.syntheticCalls.length, 1, "resumed first-step must not re-inject")
  await hookOf(hooks, "experimental.step")({ sessionID: "ses_resume", first: true })
  assert.equal(fakeCtx.syntheticCalls.length, 1)
  await cleanup()
})

test("once-only injection survives a plugin restart: durable marker blocks re-injection", async () => {
  // The host loads the plugin fresh per `opencode run` invocation, so
  // in-memory state cannot be the once-only barrier. A second setup()
  // (simulating the next process) sharing the same stateDir must inject
  // nothing for a session already marked.
  const stateDir = mkdtempSync(join(tmpdir(), "mg3-sb-restart-"))
  fakeCtx.syntheticCalls = []
  const hooks1 = []
  const cleanup1 = await plugin.setup(fakeCtx(hooks1, { stateDir }))
  await hookOf(hooks1, "experimental.step")({ sessionID: "ses_restart", first: true })
  assert.equal(fakeCtx.syntheticCalls.length, 1)
  await cleanup1()
  fakeCtx.syntheticCalls = []
  // A fresh setup() is a fresh process: empty in-memory state, same marker.
  const hooks2 = []
  const cleanup2 = await plugin.setup(fakeCtx(hooks2, { stateDir }))
  await hookOf(hooks2, "experimental.step")({ sessionID: "ses_restart", first: true })
  assert.equal(fakeCtx.syntheticCalls.length, 0, "restarted plugin must not re-inject a marked session")
  await cleanup2()
  rmSync(stateDir, { recursive: true, force: true })
})

test("step hook never throws on a malformed event or a failing synthetic", async () => {
  const { hooks } = await setupPlugin({})
  const step = hookOf(hooks, "experimental.step")
  await step(null)
  await step({})
  await step({ first: true })
})

test("isInstructionMessage / stripInstructionMessages match the live wire shape", () => {
  // Live probe 2026-12-26: synthetics reach the OpenAI-shaped body as plain
  // {role:"user", content} — metadata is dropped. The sentinel in the
  // content is the only reliable marker.
  const injected = { role: "user", content: LEDGER_INSTRUCTION }
  assert.equal(isInstructionMessage(injected), true)
  assert.equal(isInstructionMessage({ role: "user", content: "   " + LEDGER_INSTRUCTION }), true)
  assert.equal(isInstructionMessage({ role: "user", content: [{ type: "text", text: LEDGER_INSTRUCTION }] }), true)
  assert.equal(isInstructionMessage({ role: "user", content: "ordinary prompt" }), false)
  assert.equal(isInstructionMessage({ role: "assistant", content: LEDGER_INSTRUCTION }), true, "shape, not role, decides")
  assert.equal(isInstructionMessage(null), false)
  const user = { role: "user", content: "hi" }
  assert.deepEqual(stripInstructionMessages([injected, user]), [user])
  assert.deepEqual(stripInstructionMessages("nope"), "nope")
})

test("MoE first request keeps the instruction once, then strips it from every later request", async () => {
  const { hooks } = await setupPlugin({})
  await hookOf(hooks, "experimental.step")({ sessionID: "ses_moe", first: true })
  const withInstruction = { ...HISTORY, messages: [{ role: "user", content: LEDGER_INSTRUCTION }, ...HISTORY.messages] }
  const first = makeEvent({ body: withInstruction, modelId: "5090-nano", sessionID: "ses_moe" })
  await hookOf(hooks, "http.request")(first)
  const firstSent = await first.request.json()
  assert.ok(firstSent.messages.some((m) => isInstructionMessage(m)), "delivering request keeps the instruction")
  assert.ok(!JSON.stringify(firstSent).includes("reasoning_content"), "reasoning still stripped")
  const second = makeEvent({ body: withInstruction, modelId: "5090-nano", sessionID: "ses_moe" })
  await hookOf(hooks, "http.request")(second)
  const secondSent = await second.request.json()
  assert.ok(!secondSent.messages.some((m) => isInstructionMessage(m)), "later requests strip the instruction")
})

test("non-MoE model never sees the instruction: stripped from the first request", async () => {
  const { hooks } = await setupPlugin({})
  await hookOf(hooks, "experimental.step")({ sessionID: "ses_glim", first: true })
  const withInstruction = { ...HISTORY, messages: [{ role: "user", content: LEDGER_INSTRUCTION }, ...HISTORY.messages] }
  const event = makeEvent({ body: withInstruction, modelId: "4090-glimmer", sessionID: "ses_glim" })
  await hookOf(hooks, "http.request")(event)
  const sent = await event.request.json()
  assert.ok(!sent.messages.some((m) => isInstructionMessage(m)), "glimmer request carries no instruction")
  // And no later request re-adds it.
  const again = makeEvent({ body: withInstruction, modelId: "4090-glimmer", sessionID: "ses_glim" })
  await hookOf(hooks, "http.request")(again)
  assert.ok(!(await again.request.json()).messages.some((m) => isInstructionMessage(m)))
})

test("a session the step hook never injected keeps working: no injection, normal briefing", async () => {
  const { hooks } = await setupPlugin({})
  const event = makeEvent({ body: HISTORY, modelId: "5090-qwen4", sessionID: "ses_plain" })
  await hookOf(hooks, "http.request")(event)
  const sent = await event.request.json()
  assert.ok(!JSON.stringify(sent).includes("reasoning_content"))
  assert.equal(fakeCtx.syntheticCalls.length, 0)
})

test("configured models list re-scopes injection eligibility", async () => {
  const { hooks } = await setupPlugin({ models: ["morgana/5090-nano"] })
  await hookOf(hooks, "experimental.step")({ sessionID: "ses_scope", first: true })
  const withInstruction = { ...HISTORY, messages: [{ role: "user", content: LEDGER_INSTRUCTION }, ...HISTORY.messages] }
  const event = makeEvent({ body: withInstruction, modelId: "5090-qwen4", sessionID: "ses_scope" })
  await hookOf(hooks, "http.request")(event)
  assert.ok(!(await event.request.json()).messages.some((m) => isInstructionMessage(m)), "qwen4 excluded by config")
})
