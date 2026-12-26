/**
 * mg3-smartbriefs — reasoning stays historical, decisions carry forward.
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
 *   The remedy is a summary the MODEL writes, not one scraped from its
 *   trace. The reasoning-heavy agents are instructed to end their reasoning
 *   with a summary of it — what it reasoned about, what it doubted, what it
 *   tried, and what it concluded — opened by `Reasoning summary:`. This
 *   plugin fixes the carrying side at the one seam where it can be fixed:
 *   the outgoing request. On every primary model request it rewrites
 *   assistant history — raw `reasoning_content` (and its sibling spellings)
 *   is removed, and the model's OWN summary (in the reasoning channel or as
 *   a visible text part — live evidence shows qwen4 uses the visible
 *   channel) is carried forward as the turn's visible content. The stored
 *   session record is never touched: the full reasoning stays in the
 *   database, expandable and viewable by the user. The model simply never
 *   sees its own deliberation again, because it has already reasoned it —
 *   it sees its conclusion.
 *
 *   If a turn carries no summary in either channel, nothing is carried
 *   forward: the plugin never invents a brief from the trace. A fabricated
 *   summary would be worse than none, and a tail scraped from deliberation
 *   only knows where the trace happened to stop.
 *
 * WHAT THIS DOES NOT DO
 *   - It does not constrain the model. The summary instruction asks for a
 *     record of the reasoning, never a substitute for it; reasoning runs at
 *     full strength, exactly as designed. No effort level, no sampling
 *     change.
 *   - It does not delete history. Stored reasoning parts remain in the
 *     session record for the user to view.
 *   - It does not touch tool history, user/system messages, or any other
 *     request member. A reasoning-only turn with tool calls keeps its calls;
 *     a reasoning-only turn with no calls is dropped (it says nothing once
 *     the reasoning is gone).
 *   - It is fail-open. Any failure in the rewrite leaves the original
 *     request untouched; a broken plugin must never break a turn.
 *
 * SCOPE
 *   Registered only for the `morgana` provider (the mg3 gateway) by default,
 *   and only for primary agent-loop requests — never for compaction, title
 *   or generate requests, whose inputs are not conversation history. The
 *   gateway independently strips reasoning on admission (INV-gateway-10), so
 *   this plugin is the client-side half of the same invariant: OpenCode no
 *   longer sends what it knows will be discarded, and the model is given its
 *   own conclusion instead of the deliberation.
 *
 * A plain default export (no @opencode/plugin dependency), matching
 * mg3-smartcompact: the surface used here — ctx.session.hook("http.request")
 * — is the promise-style context every recent OpenCode server passes to
 * plugins.
 */

import { briefRequestBody, DEFAULT_BRIEF_MAX_CHARS } from "./brief.mjs"

const DEFAULT_PROVIDER_ID = "morgana"
// The default cap matches brief.mjs; configured caps override it.

function resolveOptions(options) {
  const providerID = typeof options?.providerID === "string" && options.providerID
    ? options.providerID
    : DEFAULT_PROVIDER_ID
  const briefMaxChars = Number.isFinite(options?.briefMaxChars) && options.briefMaxChars > 0
    ? Math.floor(options.briefMaxChars)
    : DEFAULT_BRIEF_MAX_CHARS
  const traceFile = typeof options?.traceFile === "string" && options.traceFile
    ? options.traceFile
    : null
  return { providerID, briefMaxChars, traceFile }
}

export default {
  id: "mg3.smartbriefs",

  setup: async (ctx) => {
    const options = resolveOptions(ctx?.options)
    const { appendFileSync } = await import("node:fs")
    const trace = (msg) => {
      try {
        console.error(`[mg3-smartbriefs] ${msg}`)
      } catch {}
      if (!options.traceFile) return
      try {
        appendFileSync(options.traceFile, `${new Date().toISOString()} ${msg}\n`)
      } catch {}
    }
    trace(
      `setup (providerID=${options.providerID}, briefMaxChars=${options.briefMaxChars})`
    )

    if (!ctx?.session?.hook) {
      trace(
        "host exposes no session.hook surface — mg3-smartbriefs is INERT " +
          "(OpenCode < 2.6.7); reasoning will be sent and counted as before",
        { loud: true },
      )
      return () => {}
    }

    const disposers = []
    try {
      const registration = await ctx.session.hook(
        "http.request",
        async (event) => {
          // NEVER THROW: session hooks are NoFailures on the host — a
          // rejecting callback becomes a defect in the runner fiber. Every
          // failure leaves the original request in place (fail-open).
          try {
            if (!event?.request) return
            // Only the agent loop's own requests carry conversation history.
            // Compaction/title/generate inputs are not history to brief.
            if (event.kind && event.kind !== "primary") return
            if (event.model?.providerID && event.model.providerID !== options.providerID) return

            const text = await event.request.clone().text()
            let body
            try {
              body = JSON.parse(text)
            } catch {
              return // not JSON — leave it alone
            }
            if (!body || typeof body !== "object" || Array.isArray(body)) return
            if (!Array.isArray(body.messages)) return

            const rewritten = briefRequestBody(body, options.briefMaxChars)
            if (rewritten === body) return // nothing to rewrite
            const before = body.messages.length
            const after = rewritten.messages.length
            // Count every stripped reasoning field spelling, not only
            // reasoning_content — the siblings are stripped identically.
            const stripped = body.messages.reduce((n, m) => {
              if (!m || m.role !== "assistant") return n
              return n + ["reasoning_content", "reasoning", "reasoning_text"].filter(
                (f) => typeof m[f] === "string",
              ).length
            }, 0)
            event.request = new Request(event.request, {
              body: JSON.stringify(rewritten),
            })
            if (stripped > 0 || before !== after) {
              trace(
                `briefed ${event.sessionID ?? "?"}: ${before} -> ${after} messages, ` +
                  `${stripped} reasoning field(s) stripped, model summaries carried`,
              )
            }
          } catch (e) {
            trace(`rewrite failed — request sent unchanged: ${e?.message ?? e}`)
          }
        },
        { providerID: options.providerID },
      )
      disposers.push(() => registration?.dispose?.())
      trace(`http.request hook registered for providerID=${options.providerID}`)
    } catch (e) {
      trace(`http.request hook registration FAILED — plugin inert: ${e?.message ?? e}`, {
        loud: true,
      })
    }

    return async () => {
      for (const dispose of disposers) {
        try {
          await dispose()
        } catch {}
      }
    }
  },
}
