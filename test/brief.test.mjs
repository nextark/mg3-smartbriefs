import test from "node:test"
import assert from "node:assert/strict"
import {
  extractBrief,
  briefMessage,
  briefMessages,
  briefRequestBody,
  BRIEF_PREFIX,
  DEFAULT_BRIEF_MAX_CHARS,
} from "../src/brief.mjs"

// The failure class these pin: raw deliberation ("but wait… should I…?")
// must never be carried forward as history, while the DECISION it produced
// must survive — in visible content, small, and attached to the turn that
// made it. Tool history and non-assistant messages must be byte-identical.
// The brief is the MODEL'S OWN summary (opened by BRIEF_PREFIX, in the
// reasoning channel or as a visible text part); the plugin never invents
// one from the trace.

const TOOL_CALLS = [
  { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.go"}' } },
]

const SUMMARY =
  "Reasoning summary: doubted whether HANDOVER or the plan held the prior attempt; tried both; concluded the plan file LOAD_ADAPTIVE_COMPACTION_DEFERRED.md holds the failure evidence, so I read it first."
const SUMMARY_BODY = SUMMARY.slice(BRIEF_PREFIX.length + 1)

test("extractBrief carries the model's own end-of-reasoning summary (string form)", () => {
  const trace = "Should I read HANDOVER first? But wait, maybe grep is faster. I doubt the plan file exists. " + SUMMARY
  assert.equal(extractBrief(trace), SUMMARY_BODY)
})

test("extractBrief carries a visible text-part summary (message form)", () => {
  assert.equal(extractBrief({ role: "assistant", content: SUMMARY }), SUMMARY_BODY)
  assert.equal(
    extractBrief({ role: "assistant", content: [{ type: "text", text: SUMMARY }] }),
    SUMMARY_BODY,
  )
})

test("extractBrief prefers a visible summary over a reasoning-channel one", () => {
  const msg = {
    role: "assistant",
    content: "Reasoning summary: visible one.",
    reasoning_content: "Deliberation. Reasoning summary: reasoning one.",
  }
  assert.equal(extractBrief(msg), "visible one.")
})

test("extractBrief falls back to a summary inside a reasoning field", () => {
  const msg = {
    role: "assistant",
    content: "Reading.",
    reasoning_content: "Deliberation. Reasoning summary: reasoning one.",
  }
  assert.equal(extractBrief(msg), "reasoning one.")
})

test("extractBrief returns empty when the model wrote no summary", () => {
  assert.equal(extractBrief("Should I read HANDOVER first? I doubt the plan exists. I will read HANDOVER."), "")
  assert.equal(extractBrief(""), "")
  assert.equal(extractBrief("   \n  "), "")
  assert.equal(extractBrief(null), "")
  assert.equal(extractBrief(undefined), "")
  assert.equal(extractBrief(42), "")
  assert.equal(extractBrief("Deliberation. Reasoning summary:"), "") // marker, no summary
  assert.equal(extractBrief({ role: "assistant", content: "Plain answer." }), "")
  assert.equal(extractBrief({ role: "assistant", content: "Plain answer.", reasoning_content: "Plain deliberation." }), "")
  // Text after the LAST marker is the summary by definition — even when it
  // records a residual doubt. The marker is the boundary; nothing after it
  // is deliberation.
  assert.equal(
    extractBrief({ role: "assistant", content: "x", reasoning_content: "Reasoning summary: draft. Then I doubted again." }),
    "draft. Then I doubted again.",
  )
})

test("extractBrief takes only the LAST marker — earlier drafts are superseded", () => {
  const trace = "Reasoning summary: early draft, read HANDOVER. More doubt. Reasoning summary: final: the plan file holds the evidence."
  assert.equal(extractBrief(trace), "final: the plan file holds the evidence.")
})

test("extractBrief collapses whitespace and is hard-capped on a word edge", () => {
  const long = "Reasoning summary: " + Array.from({ length: 40 }, (_, i) => `doubted candidate ${i} and tried it`).join(" ")
  const brief = extractBrief(long, 160)
  assert.ok(brief.length <= 160, `brief ${brief.length} chars exceeds cap`)
  assert.ok(!brief.includes("\n"), "whitespace collapsed")
  // The cap applies to the summary body alone (the prefix is re-added by briefMessage).
  assert.ok(brief.length <= 160)
})

test("extractBrief keeps a summary that fits the default cap verbatim", () => {
  assert.equal(DEFAULT_BRIEF_MAX_CHARS, 640)
  assert.equal(extractBrief(SUMMARY), SUMMARY_BODY)
})

test("briefMessage moves a reasoning-channel summary into visible content", () => {
  const msg = {
    role: "assistant",
    content: "The prior attempt failed on RAM.",
    reasoning_content: "Hmm, was it RAM or throttling? But wait, the changelog says both. Reasoning summary: doubted whether the failure was RAM or throttling; tried the changelog and git log; concluded RAM exhaustion is the first failure, so I report that.",
  }
  const out = briefMessage(msg)
  assert.ok(!("reasoning_content" in out))
  assert.match(out.content, /The prior attempt failed on RAM\./)
  assert.match(out.content, /^Reasoning summary: doubted whether the failure was RAM or throttling/m)
  assert.match(out.content, /concluded RAM exhaustion is the first failure/)
  assert.ok(!out.content.includes("Hmm, was it RAM"), "deliberation must not leak forward")
  // input untouched
  assert.equal(msg.reasoning_content.includes("Hmm"), true)
})

test("briefMessage keeps a visible summary verbatim and never duplicates it", () => {
  const msg = {
    role: "assistant",
    content: "Reasoning summary: doubted X; concluded Z.",
    reasoning_content: "raw deliberation, but wait…",
  }
  const out = briefMessage(msg)
  assert.equal(out.content, "Reasoning summary: doubted X; concluded Z.")
  assert.ok(!("reasoning_content" in out))
  // Array form: summary part kept, no second summary appended.
  const arr = briefMessage({
    role: "assistant",
    content: [{ type: "text", text: "Reasoning summary: doubted X; concluded Z." }],
    reasoning_content: "raw",
  })
  assert.equal(arr.content.length, 1)
  assert.equal(arr.content[0].text, "Reasoning summary: doubted X; concluded Z.")
})

test("briefMessage carries NO brief when the model wrote no summary", () => {
  const out = briefMessage({
    role: "assistant",
    content: "Answer.",
    reasoning_content: "Should I? Maybe. Perhaps. Then I decided on this.",
  })
  assert.equal(out.content, "Answer.")
  assert.ok(!("reasoning_content" in out))
  assert.ok(!out.content.includes("Reasoning summary"))
})

test("briefMessage strips reasoning from tool-call turns and keeps the calls verbatim", () => {
  const msg = {
    role: "assistant",
    content: "",
    reasoning_content: "I doubt the file exists. I will read it to check. Reasoning summary: doubted the file exists; tried a read to check; concluded it exists, so I read it.",
    tool_calls: TOOL_CALLS,
  }
  const out = briefMessage(msg)
  assert.ok(!("reasoning_content" in out))
  assert.deepEqual(out.tool_calls, TOOL_CALLS)
  assert.equal(out.content, "Reasoning summary: doubted the file exists; tried a read to check; concluded it exists, so I read it.")
})

test("briefMessage keeps a reasoning-only turn WITH tool calls (never breaks tool history)", () => {
  const msg = { role: "assistant", reasoning_content: "Start with the docs. Reasoning summary: doubted where to start; concluded the docs first, so I read them.", tool_calls: TOOL_CALLS }
  const out = briefMessage(msg)
  assert.notEqual(out, null)
  assert.deepEqual(out.tool_calls, TOOL_CALLS)
  assert.match(out.content, /^Reasoning summary: doubted where to start/)
})

test("briefMessage turns a reasoning-only turn with a summary into a summary turn", () => {
  const out = briefMessage({ role: "assistant", reasoning_content: "Thinking only. Reasoning summary: concluded Q." })
  assert.deepEqual(out, { role: "assistant", content: "Reasoning summary: concluded Q." })
})

test("briefMessage drops a reasoning-only turn with no tool calls and no summary", () => {
  assert.equal(briefMessage({ role: "assistant", reasoning_content: "Thinking only." }), null)
  assert.equal(briefMessage({ role: "assistant", reasoning_content: "Thinking only.", content: "" }), null)
})

test("briefMessage drops the reasoning but keeps content when no summary was written", () => {
  const out = briefMessage({
    role: "assistant",
    content: "Answer.",
    reasoning_content: "Should I? Maybe. Perhaps.",
  })
  assert.equal(out.content, "Answer.")
  assert.ok(!("reasoning_content" in out))
})

test("briefMessage handles sibling reasoning spellings", () => {
  const out = briefMessage({ role: "assistant", content: "X.", reasoning: "Decided to proceed. Reasoning summary: concluded proceeding is right." })
  assert.ok(!("reasoning" in out))
  assert.match(out.content, /Reasoning summary: concluded proceeding is right\./)
  const out2 = briefMessage({ role: "assistant", content: "X.", reasoning_text: "Decided to proceed. Reasoning summary: concluded proceeding is right." })
  assert.ok(!("reasoning_text" in out2))
  assert.match(out2.content, /Reasoning summary: concluded proceeding is right\./)
})

test("briefMessage handles array content", () => {
  const msg = {
    role: "assistant",
    content: [{ type: "text", text: "Visible answer." }],
    reasoning_content: "I doubted the path, then concluded it is right. Reasoning summary: doubted the path; concluded it is right.",
  }
  const out = briefMessage(msg)
  assert.equal(out.content[0].text, "Visible answer.")
  assert.equal(out.content[1].text, "Reasoning summary: doubted the path; concluded it is right.")
  assert.ok(!("reasoning_content" in out))
})

test("briefMessage caps a reasoning-channel summary on a word edge", () => {
  const out = briefMessage(
    { role: "assistant", content: "A.", reasoning_content: "Reasoning summary: " + "word ".repeat(40) },
    60,
  )
  const brief = out.content.split("\n")[1]
  assert.ok(brief.startsWith("Reasoning summary: "))
  assert.ok(brief.slice("Reasoning summary: ".length).length <= 60, `brief exceeds cap: ${brief}`)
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
    { role: "assistant", content: "Reading.", reasoning_content: "Should read HANDOVER first. I will read HANDOVER. Reasoning summary: doubted whether to grep first; concluded HANDOVER links the plan, so I read it first.", tool_calls: TOOL_CALLS },
    { role: "tool", content: "file body", tool_call_id: "call_1" },
    { role: "assistant", reasoning_content: "Thinking only, no calls." },
    { role: "assistant", content: "Done.", reasoning_content: "I doubted it, then concluded the work is done. Reasoning summary: doubted the work was done; concluded it was, so I reported done." },
  ]
  const out = briefMessages(messages)
  assert.equal(out.length, 4) // reasoning-only turn dropped
  assert.equal(out[0], messages[0])
  assert.equal(out[2], messages[2]) // tool history untouched
  assert.ok(!JSON.stringify(out).includes("reasoning_content"))
  assert.match(out[1].content, /Reasoning summary: doubted whether to grep first/)
  assert.deepEqual(out[1].tool_calls, TOOL_CALLS)
  assert.match(out[3].content, /Reasoning summary: doubted the work was done/)
})

test("briefRequestBody preserves every other member verbatim", () => {
  const body = {
    model: "5090-nano",
    max_completion_tokens: 262144,
    temperature: 1.0,
    tools: [{ type: "function", function: { name: "read" } }],
    messages: [{ role: "assistant", content: "A.", reasoning_content: "Decided A. Reasoning summary: concluded A." }],
  }
  const out = briefRequestBody(body)
  assert.equal(out.max_completion_tokens, 262144)
  assert.equal(out.temperature, 1.0)
  assert.deepEqual(out.tools, body.tools)
  assert.equal(out.model, "5090-nano")
  assert.ok(!("reasoning_content" in out.messages[0]))
  assert.match(out.messages[0].content, /Reasoning summary: concluded A\./)
  const noMessages = { model: "x" }
  assert.equal(briefRequestBody(noMessages), noMessages) // untouched when nothing to rewrite
  assert.deepEqual(briefRequestBody("not an object"), "not an object")
})

test("briefMessages is pure: input array and messages are never mutated", () => {
  const messages = [
    { role: "assistant", content: "A.", reasoning_content: "Decided A. Reasoning summary: concluded A." },
  ]
  const snapshot = JSON.stringify(messages)
  briefMessages(messages)
  assert.equal(JSON.stringify(messages), snapshot)
})
