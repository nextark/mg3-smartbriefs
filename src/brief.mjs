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
 *   This module makes the deliberation historical and the decision durable:
 *   the raw reasoning is dropped from what the model is sent, and in its
 *   place a brief — what the model doubted, tried, and concluded — is
 *   carried forward in the visible assistant content, where the model can
 *   actually use it.
 *
 * WHAT THIS DOES NOT DO
 *   - It does not touch the stored session record. Reasoning parts stay in
 *     the database; the user can expand and view them. Only the outgoing
 *     request is rewritten.
 *   - It does not touch the model. No prompt, no effort level, no sampling
 *     change. The model reasons exactly as it was designed to.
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
// magnitude, and large enough to hold a decision. 320 chars ≈ 80 tokens.
export const DEFAULT_BRIEF_MAX_CHARS = 320

// A sentence is settled only when it states something the model will act on.
// Deliberation markers (doubt, hedge, self-questioning, a plan to think more)
// mean the sentence is still open, whatever punctuation it ends with.
// "Should I read X?" and "Maybe grep is faster." are doubts, not decisions.
// A bare question is never a decision, however it is phrased.
const UNSETTLED =
  /^\s*(should|might|could|would|maybe|perhaps|probably|likely|hmm|wait|but|so|then|now|if|whether|is it|are they|do i|can i|should i|what|how|why|which|hmm,|okay,|ok,)\b/i

// Trailing connective fragments that mark a sentence as unfinished business
// rather than a settled decision. A brief taken from a sentence that ends
// with one of these is worse than no brief.
const UNFINISHED_TAIL =
  /\b(and|or|but|so|then|now|if|whether|maybe|perhaps|probably|likely|should|could|might|need to|want to|going to|trying to|considering|thinking about|looking at|checking|reading|investigating|searching|planning|deciding|figuring out|with|for|to|of|on|in|at|from|by|the|a|an)\s*$/i

/**
 * Split text into sentences on terminal punctuation, keeping the terminator.
 * Newline-separated fragments count as sentences too: reasoning traces are
 * usually written as one thought per line.
 */
function sentencesOf(text) {
  const out = []
  for (const line of String(text ?? "").split(/\n+/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    // Split on . ! ? followed by whitespace or end, keeping the mark. A
    // period with no space after it is not a sentence end ("file.md,").
    // One-thought-per-line lines stay whole: splitting them on "." would
    // shred dotted identifiers, and the line IS the sentence.
    if (trimmed.includes(".")) {
      const parts = trimmed.match(/[^.!?]+[.!?]+["')\]]*(?=\s|$)|[^.!?]+$/g) ?? []
      // A split is only trusted when every piece it PRODUCES is a complete
      // sentence OR the trailing piece is the only non-terminating one: a
      // trailing fragment is kept as its own (unfinished) sentence so the
      // settled sentences before it can still form a brief. The split is
      // REJECTED only when an INTERIOR piece does not terminate — that is
      // the signature of a shredded dotted identifier ("file.md,").
      const interior = parts.slice(0, -1)
      if (parts.length > 1 && interior.every((p) => /[.!?]["')\]]*\s*$/.test(p))) {
        for (const p of parts) {
          const s = p.trim()
          if (s) out.push(s)
        }
        continue
      }
    }
    out.push(trimmed)
  }
  return out
}

function isUnfinished(sentence) {
  if (sentence.trimEnd().endsWith("?")) return true
  if (UNSETTLED.test(sentence)) return true
  return UNFINISHED_TAIL.test(sentence.replace(/[.!?]+["')\]]*\s*$/, ""))
}

/**
 * Extract a brief from one reasoning trace.
 *
 * The deliberation is ordered: doubt first, decision last. The decision is
 * therefore taken from the END of the trace — the last one or two settled
 * sentences. A trailing fragment that reads as unfinished business ("I'll
 * check the…") is skipped in favour of the settled sentence before it; if
 * nothing settled remains, no brief is produced rather than a misleading
 * one. The brief is hard-capped at `maxChars` (truncation at a sentence
 * boundary when possible) so a verbose trace can never leak through as a
 * verbose brief.
 *
 * @param {string} reasoning the raw reasoning text
 * @param {number} [maxChars]
 * @returns {string} the brief, or "" when the trace holds no settled decision
 */
export function extractBrief(reasoning, maxChars = DEFAULT_BRIEF_MAX_CHARS) {
  if (typeof reasoning !== "string" || !reasoning.trim()) return ""
  const limit = Math.max(1, Math.floor(maxChars))
  const sentences = sentencesOf(reasoning)
  const settled = sentences.filter((s) => !isUnfinished(s))
  if (settled.length === 0) return ""

  // Prefer the last two settled sentences (a decision plus its reason), but
  // never exceed the cap: drop from the front until it fits. The LAST
  // sentence is the decision itself and is never dropped to make room for
  // an earlier one — a brief without the decision is not a brief.
  const picked = []
  for (let i = settled.length - 1; i >= 0 && picked.length < 2; i--) {
    const candidate = [settled[i], ...picked].join(" ")
    if (picked.length > 0 && candidate.length > limit) break
    picked.unshift(settled[i])
  }
  let brief = picked.join(" ")
  if (brief.length > limit) {
    // Last resort: keep only the final (decision) sentence, truncated on a
    // word edge at the cap — reserving room for the ellipsis so the result
    // never exceeds the cap itself.
    brief = settled[settled.length - 1].slice(0, limit - 1).replace(/\s+\S*$/, "").trim()
    if (brief) brief += "…"
  }
  return brief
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

/** Append a brief to an assistant message's visible content, without mutating. */
function appendBrief(message, brief) {
  const tag = `Reasoning brief (from prior deliberation, for continuity): ${brief}`
  const content = message.content
  if (typeof content === "string") {
    const base = content.trim() ? `${content}\n\n${tag}` : tag
    return { ...message, content: base }
  }
  if (Array.isArray(content)) {
    const parts = [...content]
    const last = parts[parts.length - 1]
    if (last && last.type === "text" && typeof last.text === "string" && last.text.trim()) {
      parts[parts.length - 1] = { ...last, text: `${last.text}\n\n${tag}` }
    } else {
      parts.push({ type: "text", text: tag })
    }
    return { ...message, content: parts }
  }
  return { ...message, content: tag }
}

/**
 * Rewrite one assistant history message for the outgoing request:
 * raw reasoning fields are removed; when the message carried reasoning and
 * has visible content or tool calls, a brief of its conclusion is appended
 * to the visible content. Non-assistant messages pass through untouched.
 *
 * A reasoning-only message with no tool calls is DROPPED (it says nothing to
 * the model once the reasoning is gone — the same rule the mg3 gateway's
 * INV-gateway-10 applies on the backend side). A reasoning-only message WITH
 * tool calls is kept with its tool calls and gains a brief as its content,
 * so the tool result that follows still has its call to attach to.
 *
 * @param {object} message one wire message
 * @param {number} [briefMaxChars]
 * @returns {object|null} the rewritten message, or null to drop it
 */
export function briefMessage(message, briefMaxChars = DEFAULT_BRIEF_MAX_CHARS) {
  if (!message || typeof message !== "object" || message.role !== "assistant") return message
  const reasoning = reasoningTextOf(message)
  const hasReasoning = reasoning !== ""
  const stripped = {}
  for (const [key, value] of Object.entries(message)) {
    if (REASONING_FIELDS.includes(key)) continue
    stripped[key] = value
  }
  const brief = hasReasoning ? extractBrief(reasoning, briefMaxChars) : ""
  if (!brief) {
    // No settled decision to carry forward: drop the reasoning, keep the rest
    // exactly as it was. A turn with neither content nor tool calls is empty
    // and is dropped rather than sent as a no-op.
    if (isEmptyContent(stripped.content) && !hasToolCalls(stripped)) return null
    return stripped
  }
  if (isEmptyContent(stripped.content) && !hasToolCalls(stripped)) return null
  return appendBrief(stripped, brief)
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
