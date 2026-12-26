import test from "node:test"
import assert from "node:assert/strict"
import plugin from "../src/index.js"

// The failure class these pin: the plugin must rewrite the OUTGOING request
// (stored reasoning untouched) and must fail OPEN — a hook error, a non-JSON
// body, or a non-primary request must never break a turn. Registration must
// be scoped to the morgana provider only. The brief carried forward is the
// MODEL'S OWN `Reasoning summary:` (reasoning channel or visible text part);
// the plugin never synthesizes one.

function fakeCtx(hooks, options) {
  return {
    options,
    session: {
      hook: async (name, handler, filter) => {
        hooks.push({ name, handler, filter })
        return { dispose: async () => {} }
      },
    },
  }
}

async function setupPlugin(options) {
  const hooks = []
  const cleanup = await plugin.setup(fakeCtx(hooks, options))
  return { hooks, cleanup }
}

function makeEvent({ body, kind = "primary", providerID = "morgana", sessionID = "ses_test" }) {
  return {
    sessionID,
    agent: "build",
    model: { id: "5090-nano", providerID },
    kind,
    request: new Request("http://127.0.0.1:9090/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  }
}

// HISTORY mirrors the live evidence: one turn whose summary is in the
// reasoning channel, one whose summary is a visible text part, one with no
// summary at all, and a reasoning-only turn with no calls.
const HISTORY = {
  model: "5090-nano",
  max_completion_tokens: 262144,
  messages: [
    { role: "user", content: "investigate" },
    {
      role: "assistant",
      content: "Reading HANDOVER.",
      reasoning_content:
        "Should I read HANDOVER first? But wait, maybe grep is faster. The HANDOVER links the plan, so I will read HANDOVER first. Reasoning summary: doubted whether grep or HANDOVER first; tried nothing yet; concluded the HANDOVER links the plan, so I read HANDOVER first.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"HANDOVER.md"}' } },
      ],
    },
    { role: "tool", content: "file body", tool_call_id: "call_1" },
    {
      role: "assistant",
      content: "Reasoning summary: doubted whether the visible channel counts; concluded it does.",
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

test("plugin registers exactly one http.request hook, scoped to morgana", async () => {
  const { hooks, cleanup } = await setupPlugin({})
  assert.equal(hooks.length, 1)
  assert.equal(hooks[0].name, "http.request")
  assert.deepEqual(hooks[0].filter, { providerID: "morgana" })
  await cleanup()
})

test("hook rewrites assistant history: reasoning gone, summaries carried, tool history intact", async () => {
  const { hooks } = await setupPlugin({})
  const event = makeEvent({ body: HISTORY })
  await hooks[0].handler(event)
  const sent = await event.request.json()
  assert.ok(!JSON.stringify(sent).includes("reasoning_content"))
  assert.equal(sent.max_completion_tokens, 262144) // model capacity untouched
  assert.equal(sent.messages.length, 5) // reasoning-only turn dropped
  assert.equal(sent.messages[1].tool_calls[0].id, "call_1")
  assert.match(sent.messages[1].content, /Reading HANDOVER\./)
  assert.match(sent.messages[1].content, /Reasoning summary: doubted whether grep or HANDOVER first/)
  assert.match(sent.messages[1].content, /concluded the HANDOVER links the plan/)
  assert.deepEqual(sent.messages[2], { role: "tool", content: "file body", tool_call_id: "call_1" })
  // Visible-channel summary kept verbatim, no duplication.
  assert.equal(sent.messages[3].content, "Reasoning summary: doubted whether the visible channel counts; concluded it does.")
  // No summary written: content unchanged, reasoning stripped, nothing invented.
  assert.equal(sent.messages[4].content, "Plain answer.")
})

test("hook leaves compaction, title and generate requests alone", async () => {
  const { hooks } = await setupPlugin({})
  for (const kind of ["compaction", "title", "generate"]) {
    const event = makeEvent({ body: HISTORY, kind })
    await hooks[0].handler(event)
    const sent = await event.request.json()
    assert.ok(JSON.stringify(sent).includes("reasoning_content"), `${kind} must not be rewritten`)
  }
})

test("hook leaves other providers alone", async () => {
  const { hooks } = await setupPlugin({})
  const event = makeEvent({ body: HISTORY, providerID: "zen" })
  await hooks[0].handler(event)
  const sent = await event.request.json()
  assert.ok(JSON.stringify(sent).includes("reasoning_content"))
})

test("hook fails open on non-JSON and on a body without messages", async () => {
  const { hooks } = await setupPlugin({})
  const raw = makeEvent({ body: "not json" })
  await hooks[0].handler(raw)
  assert.equal(await raw.request.text(), "not json")

  const noMsgs = makeEvent({ body: { model: "5090-nano" } })
  await hooks[0].handler(noMsgs)
  assert.deepEqual(await noMsgs.request.json(), { model: "5090-nano" })
})

test("hook never throws, even on a malformed event", async () => {
  const { hooks } = await setupPlugin({})
  await hooks[0].handler({})
  await hooks[0].handler({ request: null })
  await hooks[0].handler(null)
})

test("plugin is inert (no hook) when the host has no session.hook surface", async () => {
  const cleanup = await plugin.setup({ options: {}, session: {} })
  assert.equal(typeof cleanup, "function")
  await cleanup()
})

test("plugin honours a configured providerID and brief cap", async () => {
  const { hooks } = await setupPlugin({ providerID: "ps5-parent", briefMaxChars: 60 })
  assert.deepEqual(hooks[0].filter, { providerID: "ps5-parent" })
  const event = makeEvent({ body: HISTORY, providerID: "ps5-parent" })
  await hooks[0].handler(event)
  const sent = await event.request.json()
  assert.ok(!JSON.stringify(sent).includes("reasoning_content"))
  const briefLine = sent.messages[1].content.split("\n")[1]
  assert.ok(briefLine.startsWith("Reasoning summary: "))
  const briefBody = briefLine.slice("Reasoning summary: ".length)
  assert.ok(briefBody.length <= 60, `brief ${briefBody.length} chars exceeds 60: ${briefBody}`)
  // The cap never touches a visible-channel summary's own text (it is already
  // the turn's content, not a plugin construction) — the reasoning-channel
  // brief is the capped one.
  assert.equal(sent.messages[3].content, "Reasoning summary: doubted whether the visible channel counts; concluded it does.")
})
