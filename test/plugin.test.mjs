import test from "node:test"
import assert from "node:assert/strict"
import plugin from "../src/index.js"

// The failure class these pin: the plugin must rewrite the OUTGOING request
// (stored reasoning untouched) and must fail OPEN — a hook error, a non-JSON
// body, or a non-primary request must never break a turn. Registration must
// be scoped to the morgana provider only.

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

const HISTORY = {
  model: "5090-nano",
  max_completion_tokens: 262144,
  messages: [
    { role: "user", content: "investigate" },
    {
      role: "assistant",
      content: "Reading HANDOVER.",
      reasoning_content:
        "Should I read HANDOVER first? But wait, maybe grep is faster. The HANDOVER links the plan, so I will read HANDOVER first.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"HANDOVER.md"}' } },
      ],
    },
    { role: "tool", content: "file body", tool_call_id: "call_1" },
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

test("hook rewrites assistant history: reasoning gone, brief carried, tool history intact", async () => {
  const { hooks } = await setupPlugin({})
  const event = makeEvent({ body: HISTORY })
  await hooks[0].handler(event)
  const sent = await event.request.json()
  assert.ok(!JSON.stringify(sent).includes("reasoning_content"))
  assert.equal(sent.max_completion_tokens, 262144) // model capacity untouched
  assert.equal(sent.messages.length, 3) // reasoning-only turn dropped
  assert.equal(sent.messages[1].tool_calls[0].id, "call_1")
  assert.match(sent.messages[1].content, /Reading HANDOVER\./)
  assert.match(sent.messages[1].content, /Reasoning brief/)
  assert.match(sent.messages[1].content, /HANDOVER links the plan/)
  assert.deepEqual(sent.messages[2], { role: "tool", content: "file body", tool_call_id: "call_1" })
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
  const afterTag = sent.messages[1].content.split("Reasoning brief (from prior deliberation, for continuity): ")[1].trim()
  // The cap bounds the brief itself (the visible content precedes it).
  assert.ok(afterTag.length <= 60, `brief ${afterTag.length} chars exceeds 60: ${afterTag}`)
})
