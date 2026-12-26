/**
 * brief.mjs — the pure reasoning-ledger transform (mg3-smartbriefs).
 *
 * WHY THIS EXISTS
 *   Reasoning models work as designed: they deliberate in a hidden channel
 *   (`reasoning_content`) and then answer. OpenCode, however, treats that
 *   deliberation as ordinary history. It stores every reasoning part, counts
 *   it toward the session's context usage, and re-sends it on every turn. The
 *   deliberation is ephemeral by design — the model has already acted on it.
 *   Carrying it forward buys nothing and costs everything: a model that
 *   doubted the same thing on one turn doubts it again on the next, because
 *   the only thing it ever saw was the doubt, never the decision.
 *
 *   The remedy is a settlement ledger the MODEL writes, not one scraped from
 *   its trace. The plugin injects the instruction (see index.js); the model
 *   ends its reasoning with at most four terse lines, each opened by
 *   `SETTLED:`, `AVOID:` or `GAP:` — what was doubted and what was concluded,
 *   what not to redo, what was deliberately left open. This module carries
 *   THAT ledger forward and drops the raw deliberation.
 *
 *   Why a ledger and not a prose summary: live evidence (2026-12-26, nano
 *   gate) showed a prose `Reasoning summary:` both lengthened turn-1
 *   deliberation and still re-derived the rule on recall turns — prose
 *   narrates what was done, which the history already shows. A ledger
 *   records only settlements: the doubt and the decision. Nothing else is
 *   carried forward, ever.
 *
 *   Where the model writes the ledger is its choice: live evidence
 *   (2026-12-26, qwen4 scratch sessions) showed it writes settlement text as
 *   a VISIBLE text part even when instructed to end its reasoning with it —
 *   the instruction is obeyed, just in the visible channel. So the
 *   carry-forward source is both channels: a ledger block in visible text
 *   is carried as the turn's visible content, and a ledger block inside the
 *   hidden reasoning is carried by moving it into the visible content. The
 *   raw deliberation behind either is always dropped. If a turn carries no
 *   ledger in either channel, nothing is carried forward — the plugin never
 *   invents one.
 *
 * WHAT THIS DOES NOT DO
 *   - It does not touch the stored session record. Reasoning parts stay in
 *     the database; the user can expand and view them. Only the outgoing
 *     request is rewritten.
 *   - It does not invent a ledger. A turn with no ledger line in either
 *     channel is sent exactly as it was (minus reasoning fields). A
 *     fabricated settlement would be worse than none.
 *   - It never drops a turn that carries tool calls, and never drops a turn
 *     whose only content is reasoning with no tool call: an assistant turn
 *     with neither content nor tool_calls is an empty turn, and dropping it
 *     would break the tool history that follows it.
 *
 * The transform is pure and dependency-free so it can be unit-tested against
 * recorded requests without a host.
 */

/** The fields that carry a reasoning trace in a wire assistant message. */
export const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"]

// A ledger is a carry-forward, not a transcript. Four short lines ≈ 240
// chars ≈ 60 tokens: small enough that keeping one per turn costs far less
// than the reasoning it replaces by orders of magnitude, large enough to
// hold a doubt, a decision, and what not to redo.
export const DEFAULT_LEDGER_MAX_CHARS = 240
export const LEDGER_MAX_LINES = 4

/** One ledger line: an uppercase tag, a colon, and non-empty text. */
const LEDGER_LINE = /^(SETTLED|AVOID|GAP):[ \t]*\S.*$/u

/**
 * The last contiguous block of ledger lines in a text, or "" when the text
 * carries none. Only the LAST block counts — earlier blocks belong to
 * superseded deliberation. A block longer than LEDGER_MAX_LINES keeps its
 * last lines (the most recent settlements); a block over `maxChars` drops
 * its earliest lines, then truncates the final line on a word edge.
 *
 * @param {string} text reasoning-channel or visible text
 * @param {number} [maxChars]
 * @returns {string} the ledger block, lines joined by "\n", or ""
 */
export function ledgerBlock(text, maxChars = DEFAULT_LEDGER_MAX_CHARS) {
  if (typeof text !== "string") return ""
  const limit = Math.max(1, Math.floor(maxChars))
  let lastBlock = []
  let current = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/[ \t]+/g, " ")
    if (LEDGER_LINE.test(line)) {
      current.push(line)
    } else if (current.length) {
      lastBlock = current
      current = []
    }
  }
  if (current.length) lastBlock = current
  if (!lastBlock.length) return ""
  let lines = lastBlock.slice(-LEDGER_MAX_LINES)
  const total = (ls) => ls.join("\n").length
  while (lines.length > 1 && total(lines) > limit) lines = lines.slice(1)
  if (total(lines) > limit) {
    const cut = lines[0].slice(0, limit - 1).replace(/\s+\S*$/, "").trim()
    lines = [cut ? `${cut}…` : ""].filter(Boolean)
  }
  return lines.join("\n")
}

/**
 * Extract the model's own settlement ledger from an assistant message.
 * Visible text parts are scanned first (live evidence: models write the
 * ledger visibly even when told to end their reasoning with it); reasoning
 * fields are the fallback. "" when the model wrote no ledger — the plugin
 * carries nothing forward rather than inventing one.
 *
 * @param {object} message one wire assistant message (or a bare string)
 * @param {number} [maxChars]
 * @returns {string} the ledger block, or "" when none was written
 */
export function extractLedger(message, maxChars = DEFAULT_LEDGER_MAX_CHARS) {
  if (typeof message === "string") return ledgerBlock(message, maxChars)
  if (!message || typeof message !== "object") return ""
  if (typeof message.content === "string") {
    const found = ledgerBlock(message.content, maxChars)
    if (found) return found
  }
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part && part.type === "text" && typeof part.text === "string") {
        const found = ledgerBlock(part.text, maxChars)
        if (found) return found
      }
    }
  }
  const reasoning = reasoningTextOf(message)
  if (reasoning) return ledgerBlock(reasoning, maxChars)
  return ""
}

/** The reasoning text of a wire assistant message, from any known field. */
export function reasoningTextOf(message) {
  if (!message || typeof message !== "object") return ""
  for (const field of REASONING_FIELDS) {
    const value = message[field]
    if (typeof value === "string" && value.trim()) return value
  }
  return ""
}

function hasToolCalls(message) {
  return Array.isArray(message?.tool_calls) && message.tool_calls.length > 0
}

function isEmptyContent(content) {
  if (content === undefined || content === null) return true
  if (typeof content === "string") return content.trim() === ""
  if (Array.isArray(content)) {
    return content.every((part) => {
      if (!part || typeof part !== "object") return true
      if (part.type === "text") return typeof part.text !== "string" || part.text.trim() === ""
      return false // any non-text part (media, file) counts as content
    })
  }
  return false
}

function contentHasLedger(content) {
  if (typeof content === "string") return Boolean(ledgerBlock(content))
  if (Array.isArray(content)) {
    return content.some(
      (part) => part && part.type === "text" && typeof part.text === "string" && Boolean(ledgerBlock(part.text)),
    )
  }
  return false
}

/**
 * Rewrite one assistant history message for the outgoing request: hidden
 * reasoning fields are removed. The model's own settlement ledger — in
 * visible text or in a reasoning field — is carried as the turn's visible
 * content, and the deliberation behind it is dropped. A visible ledger is
 * kept verbatim; a reasoning-channel ledger is moved into the visible
 * content. Non-assistant messages pass through untouched.
 *
 * A turn whose only content is reasoning with no tool calls is DROPPED
 * unless it carries a ledger, in which case the ledger becomes the turn's
 * content. A turn with tool calls always keeps its calls.
 *
 * @param {object} message one wire message
 * @param {number} [ledgerMaxChars] cap for reasoning-channel ledgers
 * @returns {object|null} the rewritten message, or null to drop it
 */
export function briefMessage(message, ledgerMaxChars = DEFAULT_LEDGER_MAX_CHARS) {
  if (!message || typeof message !== "object" || message.role !== "assistant") return message
  const ledger = extractLedger(message, ledgerMaxChars)
  const stripped = {}
  for (const [key, value] of Object.entries(message)) {
    if (REASONING_FIELDS.includes(key)) continue
    stripped[key] = value
  }
  if (!ledger) {
    // No model-written ledger in either channel: drop the reasoning, keep
    // the rest exactly as it was. A turn with neither content nor tool calls
    // is empty and is dropped rather than sent as a no-op.
    if (isEmptyContent(stripped.content) && !hasToolCalls(stripped)) return null
    return stripped
  }
  // Visible-channel ledger: already the turn's content — keep verbatim.
  if (contentHasLedger(stripped.content)) return stripped
  // Reasoning-channel ledger: move it into the visible content.
  if (isEmptyContent(stripped.content)) {
    return { ...stripped, content: ledger }
  }
  if (typeof stripped.content === "string") {
    return { ...stripped, content: `${stripped.content}\n${ledger}` }
  }
  if (Array.isArray(stripped.content)) {
    return { ...stripped, content: [...stripped.content, { type: "text", text: ledger }] }
  }
  return { ...stripped, content: ledger }
}

/**
 * Rewrite a whole `messages` array for the outgoing request. Every assistant
 * message is briefed; user/system/tool history is byte-identical. Pure: the
 * input array and its messages are never mutated.
 *
 * @param {Array<object>} messages
 * @param {number} [ledgerMaxChars]
 * @returns {Array<object>}
 */
export function briefMessages(messages, ledgerMaxChars = DEFAULT_LEDGER_MAX_CHARS) {
  if (!Array.isArray(messages)) return messages
  const out = []
  for (const message of messages) {
    const rewritten = briefMessage(message, ledgerMaxChars)
    if (rewritten !== null && rewritten !== undefined) out.push(rewritten)
  }
  return out
}

/**
 * Rewrite an OpenAI-shaped request body (parsed JSON) for sending: assistant
 * history is briefed, every other member (model, max_tokens, tools, …) is
 * preserved verbatim. Returns the original body when there is no `messages`
 * array to rewrite. Pure.
 *
 * @param {object} body parsed request JSON
 * @param {number} [ledgerMaxChars]
 * @returns {object}
 */
export function briefRequestBody(body, ledgerMaxChars = DEFAULT_LEDGER_MAX_CHARS) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  if (!Array.isArray(body.messages)) return body
  return { ...body, messages: briefMessages(body.messages, ledgerMaxChars) }
}
