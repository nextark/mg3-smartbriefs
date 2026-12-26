import test from "node:test"
import assert from "node:assert/strict"
import {
  extractBrief,
  briefMessage,
  briefMessages,
  briefRequestBody,
  DEFAULT_BRIEF_MAX_CHARS,
} from "../src/brief.mjs"

// The failure class these pin: raw deliberation ("but wait… should I…?")
// must never be carried forward as history, while the DECISION it produced
// must survive — in visible content, small, and attached to the turn that
// made it. Tool history and non-assistant messages must be byte-identical.

const TOOL_CALLS = [
  { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.go"}' } },
]

test("extractBrief takes the settled decision from the END of the trace", () => {
  const trace =
    "Should I read HANDOVER first? But wait, the user asked about the plan, not the docs. " +
    "I doubt the plan file exists. Hmm, maybe I should grep first instead. " +
    "The HANDOVER links the plan, so I will read HANDOVER and then the plan."
  const brief = extractBrief(trace)
  assert.match(brief, /HANDOVER and then the plan/)
  assert.ok(!brief.includes("grep first"), `brief kept the doubt: ${brief}`)
  assert.ok(brief.length <= DEFAULT_BRIEF_MAX_CHARS)
})

test("extractBrief skips an unfinished trailing fragment for the settled sentence before it", () => {
  const trace =
    "I need to investigate read-only. The prior attempt failed on RAM. I will start with the"
  const brief = extractBrief(trace)
  // The unfinished fragment is dropped; the last two settled sentences are
  // carried (a decision plus its context).
  assert.equal(brief, "I need to investigate read-only. The prior attempt failed on RAM.")
})

test("extractBrief returns empty when nothing settled remains", () => {
  assert.equal(extractBrief("Should I check? Maybe. Perhaps grep first."), "")
  assert.equal(extractBrief(""), "")
  assert.equal(extractBrief("   \n  "), "")
  assert.equal(extractBrief(null), "")
})

test("extractBrief is hard-capped and never leaks a verbose trace", () => {
  const trace = Array.from({ length: 40 }, (_, i) => `Consideration ${i} about the elastic KV budget and memory.`).join(" ")
  const brief = extractBrief(trace, 160)
  assert.ok(brief.length <= 160, `brief ${brief.length} chars exceeds cap`)
  assert.ok(brief.split("Consideration").length - 1 <= 2, "at most two sentences carried")
})

test("extractBrief handles one-thought-per-line traces", () => {
  const trace = "I need continue investigation robustly.\nShould obey plan mode.\nThe plan file is LOAD_ADAPTIVE_COMPACTION_DEFERRED.md, so I will read it first."
  const brief = extractBrief(trace)
  assert.match(brief, /LOAD_ADAPTIVE_COMPACTION_DEFERRED\.md/)
})

test("briefMessage strips reasoning and appends a brief to visible content", () => {
  const msg = {
    role: "assistant",
    content: "The prior attempt failed on RAM.",
    reasoning_content: "Hmm, was it RAM or throttling? But wait, the changelog says both. The RAM exhaustion is the first failure, so I will report that.",
  }
  const out = briefMessage(msg)
  assert.ok(!("reasoning_content" in out))
  assert.match(out.content, /The prior attempt failed on RAM\./)
  assert.match(out.content, /Reasoning brief/)
  assert.match(out.content, /RAM exhaustion is the first failure/)
  // input untouched
  assert.equal(msg.reasoning_content.includes("Hmm"), true)
})

test("briefMessage strips reasoning from tool-call turns and keeps the calls verbatim", () => {
  const msg = {
    role: "assistant",
    content: "",
    reasoning_content: "I doubt the file exists. I will read it to check.",
    tool_calls: TOOL_CALLS,
  }
  const out = briefMessage(msg)
  assert.ok(!("reasoning_content" in out))
  assert.deepEqual(out.tool_calls, TOOL_CALLS)
  assert.match(out.content, /Reasoning brief/)
})

test("briefMessage keeps a reasoning-only turn WITH tool calls (never breaks tool history)", () => {
  const msg = { role: "assistant", reasoning_content: "Start with the docs.", tool_calls: TOOL_CALLS }
  const out = briefMessage(msg)
  assert.notEqual(out, null)
  assert.deepEqual(out.tool_calls, TOOL_CALLS)
  assert.match(out.content, /Reasoning brief/)
})

test("briefMessage drops a reasoning-only turn with no tool calls", () => {
  assert.equal(briefMessage({ role: "assistant", reasoning_content: "Thinking only." }), null)
  assert.equal(briefMessage({ role: "assistant", reasoning_content: "Thinking only.", content: "" }), null)
})

test("briefMessage drops the reasoning but keeps content when no brief can be formed", () => {
  const out = briefMessage({
    role: "assistant",
    content: "Answer.",
    reasoning_content: "Should I? Maybe. Perhaps.",
  })
  assert.equal(out.content, "Answer.")
  assert.ok(!("reasoning_content" in out))
})

test("briefMessage handles sibling reasoning spellings", () => {
  const out = briefMessage({ role: "assistant", content: "X.", reasoning: "Decided to proceed." })
  assert.ok(!("reasoning" in out))
  assert.match(out.content, /Reasoning brief/)
  const out2 = briefMessage({ role: "assistant", content: "X.", reasoning_text: "Decided to proceed." })
  assert.ok(!("reasoning_text" in out2))
  assert.match(out2.content, /Reasoning brief/)
})

test("briefMessage handles array content", () => {
  const msg = {
    role: "assistant",
    content: [{ type: "text", text: "Visible answer." }],
    reasoning_content: "I doubted the path, then concluded it is right.",
  }
  const out = briefMessage(msg)
  assert.equal(out.content[0].text.startsWith("Visible answer."), true)
  assert.match(out.content[0].text, /Reasoning brief/)
  assert.ok(!("reasoning_content" in out))
})

test("briefMessage passes non-assistant messages through by reference", () => {
  const user = { role: "user", content: "hi" }
  const tool = { role: "tool", content: "file body", tool_call_id: "call_1" }
  const system = { role: "system", content: "sys" }
  assert.equal(briefMessage(user), user)
  assert.equal(briefMessage(tool), tool)
  assert.equal(briefMessage(system), system)
})

test("briefMessages rewrites only assistant history and preserves tool history byte-identical", () => {
  const messages = [
    { role: "user", content: "investigate" },
    { role: "assistant", content: "Reading.", reasoning_content: "Should read HANDOVER first. I will read HANDOVER.", tool_calls: TOOL_CALLS },
    { role: "tool", content: "file body", tool_call_id: "call_1" },
    { role: "assistant", reasoning_content: "Thinking only, no calls." },
    { role: "assistant", content: "Done.", reasoning_content: "I doubted it, then concluded the work is done." },
  ]
  const out = briefMessages(messages)
  assert.equal(out.length, 4) // reasoning-only turn dropped
  assert.equal(out[0], messages[0])
  assert.equal(out[2], messages[2]) // tool history untouched
  assert.ok(!JSON.stringify(out).includes("reasoning_content"))
  assert.match(out[1].content, /Reasoning brief/)
  assert.deepEqual(out[1].tool_calls, TOOL_CALLS)
  assert.match(out[3].content, /Reasoning brief/)
})

test("briefRequestBody preserves every other member verbatim", () => {
  const body = {
    model: "5090-nano",
    max_completion_tokens: 262144,
    temperature: 1.0,
    tools: [{ type: "function", function: { name: "read" } }],
    messages: [{ role: "assistant", content: "A.", reasoning_content: "Decided A." }],
  }
  const out = briefRequestBody(body)
  assert.equal(out.max_completion_tokens, 262144)
  assert.equal(out.temperature, 1.0)
  assert.deepEqual(out.tools, body.tools)
  assert.equal(out.model, "5090-nano")
  assert.ok(!("reasoning_content" in out.messages[0]))
  const noMessages = { model: "x" }
  assert.equal(briefRequestBody(noMessages), noMessages) // untouched when nothing to rewrite
  assert.deepEqual(briefRequestBody("not an object"), "not an object")
})

test("briefMessages is pure: input array and messages are never mutated", () => {
  const messages = [
    { role: "assistant", content: "A.", reasoning_content: "Decided A." },
  ]
  const snapshot = JSON.stringify(messages)
  briefMessages(messages)
  assert.equal(JSON.stringify(messages), snapshot)
})
