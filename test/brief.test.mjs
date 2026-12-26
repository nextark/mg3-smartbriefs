import test from "node:test"
import assert from "node:assert/strict"
import {
  extractLedger,
  ledgerBlock,
  briefMessage,
  briefMessages,
  briefRequestBody,
  DEFAULT_LEDGER_MAX_CHARS,
  LEDGER_MAX_LINES,
} from "../src/brief.mjs"

// The failure class these pin: raw deliberation ("but wait… should I…?")
// must never be carried forward as history, while the DECISION it produced
// must survive — as a terse SETTLED:/AVOID:/GAP: ledger, attached to the
// turn that made it. Tool history and non-assistant messages must be
// byte-identical. The ledger is the MODEL'S OWN; the plugin never invents
// one from the trace, and prose before the first ledger line is never
// carried (live evidence: prose summaries narrate what history already
// shows and still re-derive the rule on recall turns).

const TOOL_CALLS = [
  { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.go"}' } },
]

const LEDGER =
  "SETTLED: doubted whether HANDOVER or the plan held the prior attempt — the plan file holds it\n" +
  "AVOID: re-grepping the whole tree for the plan path"
const LEDGER_REASONING =
  "Should I read HANDOVER first? But wait, maybe grep is faster. I doubt the plan file exists. " +
  "It is in the plan file, so I read it first.\n" + LEDGER

test("ledgerBlock extracts the last contiguous ledger block", () => {
  assert.equal(ledgerBlock(LEDGER_REASONING), LEDGER)
  assert.equal(ledgerBlock("no ledger here\njust deliberation"), "")
  assert.equal(ledgerBlock(""), "")
  assert.equal(ledgerBlock(null), "")
  assert.equal(ledgerBlock("SETTLED:"), "") // tag with no text is not a line
  assert.equal(ledgerBlock("settled: lowercase tag"), "") // tags are uppercase
})

test("ledgerBlock keeps only the LAST block — earlier drafts are superseded", () => {
  const text = "SETTLED: early draft — read HANDOVER first\nMore doubt, then I change my mind.\n" + LEDGER
  assert.equal(ledgerBlock(text), LEDGER)
})

test("ledgerBlock stops the block at the first non-ledger line", () => {
  // A non-ledger line ends the block; only the LAST block is kept.
  assert.equal(ledgerBlock("SETTLED: doubted X — concluded Y\nprose after the ledger\nSETTLED: no\n"), "SETTLED: no")
  assert.equal(ledgerBlock("SETTLED: doubted X — concluded Y\ntrailing prose"), "SETTLED: doubted X — concluded Y")
})

test("ledgerBlock keeps at most 4 lines, dropping the earliest", () => {
  const six = ["SETTLED: one", "SETTLED: two", "SETTLED: three", "SETTLED: four", "SETTLED: five", "SETTLED: six"].join("\n")
  assert.equal(LEDGER_MAX_LINES, 4)
  assert.equal(ledgerBlock(six), "SETTLED: three\nSETTLED: four\nSETTLED: five\nSETTLED: six")
})

test("ledgerBlock caps at 240 chars by dropping earliest lines, then truncating on a word edge", () => {
  assert.equal(DEFAULT_LEDGER_MAX_CHARS, 240)
  const longLine = "SETTLED: " + "word ".repeat(60).trim()
  const block = ledgerBlock(`AVOID: short\n${longLine}`, 60)
  assert.ok(block.length <= 60, `block ${block.length} exceeds cap: ${block}`)
  assert.ok(block.startsWith("SETTLED:"), "earliest line dropped, longest kept")
  assert.ok(!block.includes("\n"), "single line after earliest-line drop")
})

test("extractLedger carries a reasoning-channel ledger, never the deliberation", () => {
  assert.equal(extractLedger(LEDGER_REASONING), LEDGER)
  const msg = { role: "assistant", content: "Reading.", reasoning_content: LEDGER_REASONING }
  assert.equal(extractLedger(msg), LEDGER)
})

test("extractLedger prefers a visible text-part ledger over a reasoning-channel one", () => {
  const msg = {
    role: "assistant",
    content: "SETTLED: visible — concluded Y",
    reasoning_content: "Deliberation.\nSETTLED: reasoning — concluded Z",
  }
  assert.equal(extractLedger(msg), "SETTLED: visible — concluded Y")
  assert.equal(
    extractLedger({ role: "assistant", content: [{ type: "text", text: LEDGER }] }),
    LEDGER,
  )
})

test("extractLedger returns empty when the model wrote no ledger", () => {
  assert.equal(extractLedger("Should I read HANDOVER first? I doubt the plan exists. I will read HANDOVER."), "")
  assert.equal(extractLedger(""), "")
  assert.equal(extractLedger("   \n  "), "")
  assert.equal(extractLedger(null), "")
  assert.equal(extractLedger(undefined), "")
  assert.equal(extractLedger(42), "")
  assert.equal(extractLedger({ role: "assistant", content: "Plain answer." }), "")
  assert.equal(
    extractLedger({ role: "assistant", content: "Plain answer.", reasoning_content: "Plain deliberation." }),
    "",
  )
  // Prose that merely quotes the tag words is not a ledger line.
  assert.equal(extractLedger("I settled on reading HANDOVER, and avoided grep."), "")
})

test("briefMessage moves a reasoning-channel ledger into visible content", () => {
  const msg = {
    role: "assistant",
    content: "The prior attempt failed on RAM.",
    reasoning_content:
      "Hmm, was it RAM or throttling? But wait, the changelog says both. " +
      "\nSETTLED: doubted whether the failure was RAM or throttling — concluded RAM exhaustion first",
  }
  const out = briefMessage(msg)
  assert.ok(!("reasoning_content" in out))
  assert.match(out.content, /The prior attempt failed on RAM\./)
  assert.match(out.content, /SETTLED: doubted whether the failure was RAM or throttling — concluded RAM exhaustion first/)
  assert.ok(!out.content.includes("Hmm, was it RAM"), "deliberation must not leak forward")
  assert.ok(!out.content.includes("but wait"), "deliberation must not leak forward")
  assert.equal(msg.reasoning_content.includes("Hmm"), true) // input untouched
})

test("briefMessage keeps a visible ledger verbatim and never duplicates it", () => {
  const msg = {
    role: "assistant",
    content: "SETTLED: doubted X — concluded Z.",
    reasoning_content: "raw deliberation, but wait…",
  }
  const out = briefMessage(msg)
  assert.equal(out.content, "SETTLED: doubted X — concluded Z.")
  assert.ok(!("reasoning_content" in out))
  const arr = briefMessage({
    role: "assistant",
    content: [{ type: "text", text: "SETTLED: doubted X — concluded Z." }],
    reasoning_content: "raw",
  })
  assert.equal(arr.content.length, 1)
  assert.equal(arr.content[0].text, "SETTLED: doubted X — concluded Z.")
})

test("briefMessage carries NO ledger when the model wrote none", () => {
  const out = briefMessage({
    role: "assistant",
    content: "Answer.",
    reasoning_content: "Should I? Maybe. Perhaps. Then I decided on this.",
  })
  assert.equal(out.content, "Answer.")
  assert.ok(!("reasoning_content" in out))
  assert.ok(!out.content.includes("SETTLED"))
})

test("briefMessage strips reasoning from tool-call turns and keeps the calls verbatim", () => {
  const msg = {
    role: "assistant",
    content: "",
    reasoning_content:
      "I doubt the file exists. I will read it to check.\nSETTLED: doubted the file exists — concluded it exists, so I read it",
    tool_calls: TOOL_CALLS,
  }
  const out = briefMessage(msg)
  assert.ok(!("reasoning_content" in out))
  assert.deepEqual(out.tool_calls, TOOL_CALLS)
  assert.equal(out.content, "SETTLED: doubted the file exists — concluded it exists, so I read it")
})

test("briefMessage keeps a reasoning-only turn WITH tool calls (never breaks tool history)", () => {
  const msg = {
    role: "assistant",
    reasoning_content: "Start with the docs.\nSETTLED: doubted where to start — concluded the docs first, so I read them",
    tool_calls: TOOL_CALLS,
  }
  const out = briefMessage(msg)
  assert.notEqual(out, null)
  assert.deepEqual(out.tool_calls, TOOL_CALLS)
  assert.match(out.content, /^SETTLED: doubted where to start/)
})

test("briefMessage turns a reasoning-only turn with a ledger into a ledger turn", () => {
  const out = briefMessage({ role: "assistant", reasoning_content: "Thinking only.\nSETTLED: concluded Q." })
  assert.deepEqual(out, { role: "assistant", content: "SETTLED: concluded Q." })
})

test("briefMessage drops a reasoning-only turn with no tool calls and no ledger", () => {
  assert.equal(briefMessage({ role: "assistant", reasoning_content: "Thinking only." }), null)
  assert.equal(briefMessage({ role: "assistant", reasoning_content: "Thinking only.", content: "" }), null)
})

test("briefMessage drops the reasoning but keeps content when no ledger was written", () => {
  const out = briefMessage({
    role: "assistant",
    content: "Answer.",
    reasoning_content: "Should I? Maybe. Perhaps.",
  })
  assert.equal(out.content, "Answer.")
  assert.ok(!("reasoning_content" in out))
})

test("briefMessage handles sibling reasoning spellings", () => {
  const out = briefMessage({
    role: "assistant",
    content: "X.",
    reasoning: "Decided to proceed.\nSETTLED: concluded proceeding is right",
  })
  assert.ok(!("reasoning" in out))
  assert.match(out.content, /SETTLED: concluded proceeding is right/)
  const out2 = briefMessage({
    role: "assistant",
    content: "X.",
    reasoning_text: "Decided to proceed.\nSETTLED: concluded proceeding is right",
  })
  assert.ok(!("reasoning_text" in out2))
  assert.match(out2.content, /SETTLED: concluded proceeding is right/)
})

test("briefMessage handles array content", () => {
  const msg = {
    role: "assistant",
    content: [{ type: "text", text: "Visible answer." }],
    reasoning_content: "I doubted the path, then concluded it is right.\nSETTLED: doubted the path — concluded it is right",
  }
  const out = briefMessage(msg)
  assert.equal(out.content[0].text, "Visible answer.")
  assert.equal(out.content[1].text, "SETTLED: doubted the path — concluded it is right")
  assert.ok(!("reasoning_content" in out))
})

test("briefMessage caps a reasoning-channel ledger on a word edge", () => {
  const out = briefMessage(
    { role: "assistant", content: "A.", reasoning_content: "SETTLED: " + "word ".repeat(40) },
    60,
  )
  const ledgerLine = out.content.split("\n")[1]
  assert.ok(ledgerLine.startsWith("SETTLED: "))
  assert.ok(ledgerLine.length <= 60, `ledger exceeds cap: ${ledgerLine}`)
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
    {
      role: "assistant",
      content: "Reading.",
      reasoning_content:
        "Should read HANDOVER first. I will read HANDOVER.\nSETTLED: doubted whether to grep first — concluded HANDOVER links the plan, so I read it first",
      tool_calls: TOOL_CALLS,
    },
    { role: "tool", content: "file body", tool_call_id: "call_1" },
    { role: "assistant", reasoning_content: "Thinking only, no calls." },
    {
      role: "assistant",
      content: "Done.",
      reasoning_content: "I doubted it, then concluded the work is done.\nSETTLED: doubted the work was done — concluded it was, so I reported done",
    },
  ]
  const out = briefMessages(messages)
  assert.equal(out.length, 4) // reasoning-only turn dropped
  assert.equal(out[0], messages[0])
  assert.equal(out[2], messages[2]) // tool history untouched
  assert.ok(!JSON.stringify(out).includes("reasoning_content"))
  assert.match(out[1].content, /SETTLED: doubted whether to grep first/)
  assert.deepEqual(out[1].tool_calls, TOOL_CALLS)
  assert.match(out[3].content, /SETTLED: doubted the work was done/)
})

test("briefRequestBody preserves every other member verbatim", () => {
  const body = {
    model: "5090-nano",
    max_completion_tokens: 262144,
    temperature: 1.0,
    tools: [{ type: "function", function: { name: "read" } }],
    messages: [{ role: "assistant", content: "A.", reasoning_content: "Decided A.\nSETTLED: concluded A" }],
  }
  const out = briefRequestBody(body)
  assert.equal(out.max_completion_tokens, 262144)
  assert.equal(out.temperature, 1.0)
  assert.deepEqual(out.tools, body.tools)
  assert.equal(out.model, "5090-nano")
  assert.ok(!("reasoning_content" in out.messages[0]))
  assert.match(out.messages[0].content, /SETTLED: concluded A/)
  const noMessages = { model: "x" }
  assert.equal(briefRequestBody(noMessages), noMessages) // untouched when nothing to rewrite
  assert.deepEqual(briefRequestBody("not an object"), "not an object")
})

test("briefMessages is pure: input array and messages are never mutated", () => {
  const messages = [
    { role: "assistant", content: "A.", reasoning_content: "Decided A.\nSETTLED: concluded A" },
  ]
  const snapshot = JSON.stringify(messages)
  briefMessages(messages)
  assert.equal(JSON.stringify(messages), snapshot)
})
