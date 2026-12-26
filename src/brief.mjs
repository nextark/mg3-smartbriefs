/**
 * brief.mjs — the pure reasoning-brief transform (mg3-smartbriefs).
 *
 * WHY THIS EXISTS
 *   Reasoning models work as designed: they deliberate in a hidden channel
 *   (`reasoning_content`) and then answer. OpenCode, however, treats that
 *   deliberation as ordinary history. It stores every reasoning part, counts
 *   it toward the session's context usage, and re-sends it on every turn. The
 *   deliberation is ephemeral by design — the model has already acted on it.
 *   Carrying it forward buys nothing and costs everything: a model that
 *   doubted the same thing on turn 3 doubts it again on turn 4, because the
 *   only thing it ever saw was the doubt, never the decision.
 *
 *   The remedy is a summary the MODEL writes, not one scraped from its
 *   trace. The reasoning-heavy agents are instructed to end each reasoning
 *   with a brief summary of it — what it reasoned about, what it doubted,
 *   what it tried, and what it concluded. This module carries THAT summary
 *   forward and drops the raw deliberation.
 *
 *   Where the model writes the summary is its choice: live evidence
 *   (2026-12-26, qwen4 scratch sessions) showed it writes the summary as a
 *   VISIBLE text part even when instructed to end its reasoning with it —
 *   the instruction is obeyed, just in the visible channel. So the
 *   carry-forward source is both channels: a visible text part beginning
 *   `Reasoning summary:` is carried as the turn's visible content, and a
 *   summary inside the hidden reasoning is carried by moving it into the
 *   visible content. The raw deliberation behind either is always dropped.
 *   If a turn carries no summary in either channel, nothing is carried
 *   forward — the plugin never invents one.
 *
 * WHAT THIS DOES NOT DO
 *   - It does not touch the stored session record. Reasoning parts stay in
 *     the database; the user can expand and view them. Only the outgoing
 *     request is rewritten.
 *   - It does not invent a brief. A turn with no `Reasoning summary:` in
 *     either channel is sent exactly as it was (minus reasoning fields). A
 *     fabricated summary would be worse than none.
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

// A brief is a carry-forward, not a transcript. It must be small enough that
// keeping one per turn costs less than the reasoning it replaces by orders of
// magnitude, and large enough to hold a doubt, what was tried, and a
// conclusion. 640 chars ≈ 160 tokens.
export const DEFAULT_BRIEF_MAX_CHARS = 640

// The prefix the reasoning-heavy agents are instructed to open their summary
// with. A visible text part beginning with it, or the text after its LAST
// occurrence inside a reasoning field, is the model's own brief. Anything
// else is ordinary answer text / deliberation and is never carried forward.
export const BRIEF_PREFIX = "Reasoning summary:"

/**
 * Extract the model's own brief from an assistant message's visible content.
 *
 * The reasoning-heavy agents write their summary as a visible text part
 * beginning `Reasoning summary:` (live evidence: qwen4 does this even when
 * instructed to write it in the reasoning). The brief is that text, verbatim,
 * whitespace-collapsed and hard-capped at `maxChars` on a word edge.
 * Content that is not a string or array, or carries no summary part, yields
 * "" — the plugin carries nothing forward rather than inventing a brief.
 *
 * @param {object} message one wire assistant message
 * @param {number} [maxChars]
 * @returns {string} the model's summary, or "" when it wrote none
 */
export function extractBrief(message, maxChars = DEFAULT_BRIEF_MAX_CHARS) {
  const limit = Math.max(1, Math.floor(maxChars))
  const cap = (summary) => {
    if (!summary) return ""
    if (summary.length <= limit) return summary
    const cut = summary.slice(0, limit - 1).replace(/\s+\S*$/, "").trim()
    return cut ? `${cut}…` : ""
  }
  const clean = (summary) => cap(summary.replace(/\s+/g, " ").trim())

  if (typeof message === "string") {
    // Reasoning channel: only text after the LAST marker is the summary —
    // earlier markers belong to superseded deliberation.
    const at = message.lastIndexOf(BRIEF_PREFIX)
    if (at < 0) return ""
    return clean(message.slice(at + BRIEF_PREFIX.length))
  }
  if (!message || typeof message !== "object") return ""
  // Visible channel first: the model may have written the summary as a
  // text part (live evidence: qwen4 does). A summary part is the model's
  // brief; ordinary answer text is never treated as one.
  if (typeof message.content === "string" && message.content.trim().startsWith(BRIEF_PREFIX)) {
    return clean(message.content.trim().slice(BRIEF_PREFIX.length))
  }
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part && part.type === "text" && typeof part.text === "string" && part.text.trim().startsWith(BRIEF_PREFIX)) {
        return clean(part.text.trim().slice(BRIEF_PREFIX.length))
      }
    }
  }
  // Reasoning channel: a summary the model wrote inside its deliberation.
  // Only a summary AFTER the last marker counts — the whole field must not
  // be mistaken for a summary when it merely quotes the marker.
  const reasoning = reasoningTextOf(message)
  if (reasoning) {
    const at = reasoning.lastIndexOf(BRIEF_PREFIX)
    if (at >= 0) return clean(reasoning.slice(at + BRIEF_PREFIX.length))
  }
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

/**
 * Rewrite one assistant history message for the outgoing request: hidden
 * reasoning fields are removed. The model's own summary — a visible text
 * part beginning `Reasoning summary:` — is already visible content, so it
 * is kept as the turn's content and the deliberation behind it is dropped.
 * Non-assistant messages pass through untouched.
 *
 * A turn whose only content is reasoning with no tool calls is DROPPED (it
 * says nothing once the reasoning is gone). A turn with tool calls always
 * keeps its calls, whether or not it carried a summary.
 *
 * @param {object} message one wire message
 * @returns {object|null} the rewritten message, or null to drop it
 */
export function briefMessage(message, briefMaxChars = DEFAULT_BRIEF_MAX_CHARS) {
  if (!message || typeof message !== "object" || message.role !== "assistant") return message
  const brief = extractBrief(message, briefMaxChars)
  const stripped = {}
  for (const [key, value] of Object.entries(message)) {
    if (REASONING_FIELDS.includes(key)) continue
    stripped[key] = value
  }
  if (!brief) {
    // No model-written summary in either channel: drop the reasoning, keep
    // the rest exactly as it was. A turn with neither content nor tool calls
    // is empty and is dropped rather than sent as a no-op.
    if (isEmptyContent(stripped.content) && !hasToolCalls(stripped)) return null
    return stripped
  }
  if (isEmptyContent(stripped.content) && !hasToolCalls(stripped)) {
    // Reasoning-only turn whose only content was its deliberation: the
    // summary becomes the turn's visible content, so the turn still says
    // something. Without a summary this branch drops the turn above.
    return appendSummaryTo(stripped, brief)
  }
  // Visible-channel summary: already the turn's content — keep verbatim.
  // Reasoning-channel summary: move it into the visible content, capped.
  return appendSummaryTo(stripped, brief)
}

/**
 * Append the model's summary to a message's visible content, as a new text
 * part (array content) or a new line (string content). A summary already
 * present as a leading `Reasoning summary:` part is returned unchanged —
 * never duplicated.
 */
function appendSummaryTo(message, brief) {
  // A turn with no visible content gets the summary as its content alone —
  // no leading newline, whether or not it carries tool calls.
  if (isEmptyContent(message.content)) {
    return { ...message, content: `${BRIEF_PREFIX} ${brief}` }
  }
  if (typeof message.content === "string") {
    if (message.content.trim().startsWith(BRIEF_PREFIX)) return message
    return { ...message, content: `${message.content}\n${BRIEF_PREFIX} ${brief}` }
  }
  if (Array.isArray(message.content)) {
    const parts = message.content
    if (parts.some((part) => part && part.type === "text" && typeof part.text === "string" && part.text.trim().startsWith(BRIEF_PREFIX))) {
      return message
    }
    return {
      ...message,
      content: [...parts, { type: "text", text: `${BRIEF_PREFIX} ${brief}` }],
    }
  }
  return { ...message, content: `${BRIEF_PREFIX} ${brief}` }
}

/**
 * Rewrite a whole `messages` array for the outgoing request. Every assistant
 * message is briefed; user/system/tool history is byte-identical. Pure: the
 * input array and its messages are never mutated.
 *
 * @param {Array<object>} messages
 * @param {number} [briefMaxChars]
 * @returns {Array<object>}
 */
export function briefMessages(messages, briefMaxChars = DEFAULT_BRIEF_MAX_CHARS) {
  if (!Array.isArray(messages)) return messages
  const out = []
  for (const message of messages) {
    const rewritten = briefMessage(message, briefMaxChars)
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
 * @param {number} [briefMaxChars]
 * @returns {object}
 */
export function briefRequestBody(body, briefMaxChars = DEFAULT_BRIEF_MAX_CHARS) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  if (!Array.isArray(body.messages)) return body
  return { ...body, messages: briefMessages(body.messages, briefMaxChars) }
}
