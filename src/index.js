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
 *   The remedy is a settlement ledger the MODEL writes, not one scraped from
 *   its trace: at most four terse lines, each `SETTLED: <doubt> — <decision>`,
 *   `AVOID: <step not to redo>` or `GAP: <unsettled doubt>`. Prose summaries
 *   were tried first and rejected on live evidence (2026-12-26, nano gate):
 *   they lengthened deliberation and still re-derived the rule on recall
 *   turns — prose narrates what was done, which history already shows; a
 *   ledger records only settlements. This plugin owns both halves of the
 *   carrying side:
 *
 *   1. INJECTION. The instruction is NOT a global or agent prompt. On the
 *      first step of a session the plugin admits a synthetic message
 *      (ctx.session.synthetic, resume:false — the same invisible channel
 *      mg3-smartcompact uses) carrying the ledger instruction, tagged
 *      metadata.smartbriefs.kind="instruction" for provenance. The
 *      experimental.step hook fires before inbox.promote and is awaited, so
 *      the instruction reaches the same step's request. Scope is per MODEL:
 *      MoE ids only (options.models, default the three morgana MoE models).
 *      The step event carries no model, so the decision is deferred to the
 *      first primary http.request: an injected session on a non-MoE model
 *      has its instruction stripped before the model ever sees it.
 *   2. CARRY-FORWARD + STRIPPING. On every primary model request the plugin
 *      rewrites assistant history — raw `reasoning_content` (and its sibling
 *      spellings) is removed, and the model's OWN ledger (in the reasoning
 *      channel or as a visible text part — live evidence shows qwen4 uses
 *      the visible channel) is carried forward as the turn's visible
 *      content. The injected instruction itself is stripped again in the
 *      same rewrite (sentinel-prefixed content; live probe 2026-12-26
 *      proved synthetics reach the OpenAI-shaped body as plain
 *      {role:"user", content} with metadata dropped, so the sentinel in the
 *      content is the only reliable marker). The stored session record is
 *      never touched: the full reasoning stays in the database, expandable
 *      and viewable by the user. The model simply never sees its own
 *      deliberation again, because it has already reasoned it — it sees
 *      its conclusions.
 *
 *   If a turn carries no ledger in either channel, nothing is carried
 *   forward: the plugin never invents one from the trace.
 *
 * WHAT THIS DOES NOT DO
 *   - It does not constrain the model. The instruction asks for a record of
 *     settlements, never a substitute for reasoning; reasoning runs at full
 *     strength, exactly as designed. No effort level, no sampling change.
 *   - It does not delete history. Stored reasoning parts remain in the
 *     session record for the user to view.
 *   - It does not touch tool history, user/system messages, or any other
 *     request member. A reasoning-only turn with tool calls keeps its calls;
 *     a reasoning-only turn with no calls is dropped (it says nothing once
 *     the reasoning is gone).
 *   - It is fail-open. Any failure in either hook leaves the original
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
 * and ctx.session.hook("experimental.step") + ctx.session.synthetic — is the
 * promise-style context every recent OpenCode server passes to plugins.
 */

import { briefRequestBody, DEFAULT_LEDGER_MAX_CHARS } from "./brief.mjs"

const DEFAULT_PROVIDER_ID = "morgana"

/** MoE model ids (provider-qualified) that carry the ledger instruction. */
const DEFAULT_MODELS = [
  "morgana/5090-qwen4",
  "morgana/4090-seppia-qwen4",
  "morgana/5090-nano",
]

/**
 * The instruction injected once per session. The sentinel prefix is the
 * strip marker: synthetics reach the request body as plain user content
 * with metadata dropped (live probe 2026-12-26), so the strip matches on
 * this prefix in the content. The rest is instruction only — no prose
 * narration, no summary template.
 */
export const INSTRUCTION_SENTINEL = "<<<mg3-smartbriefs>>>"
export const LEDGER_INSTRUCTION =
  `${INSTRUCTION_SENTINEL} Before you answer or call a tool, end your reasoning with a ` +
  `settlement ledger — never a summary. One line per item, at most four lines, each under ` +
  `about 60 characters, and nothing else: SETTLED: <what you doubted> — <what you concluded>. ` +
  `Add AVOID: <what not to redo> only for a step that would waste the next turn if repeated, and ` +
  `GAP: <doubt you deliberately left open> only for something you could not settle. If nothing was ` +
  `genuinely in doubt, write no ledger. The ledger is the only part of your reasoning carried ` +
  `forward — the deliberation stays in the session record for the user to view, and a doubt ` +
  `recorded as SETTLED is never re-reasoned. Reason as fully as you need to first; the ledger ` +
  `records settlements, it is not the reasoning.`

function resolveOptions(options) {
  const providerID = typeof options?.providerID === "string" && options.providerID
    ? options.providerID
    : DEFAULT_PROVIDER_ID
  const ledgerMaxChars = Number.isFinite(options?.ledgerMaxChars) && options.ledgerMaxChars > 0
    ? Math.floor(options.ledgerMaxChars)
    : Number.isFinite(options?.briefMaxChars) && options.briefMaxChars > 0
      ? Math.floor(options.briefMaxChars)
      : DEFAULT_LEDGER_MAX_CHARS
  const models = Array.isArray(options?.models) && options.models.length
    ? options.models.filter((m) => typeof m === "string" && m)
    : DEFAULT_MODELS
  const traceFile = typeof options?.traceFile === "string" && options.traceFile
    ? options.traceFile
    : null
  const stateDir = typeof options?.stateDir === "string" && options.stateDir
    ? options.stateDir
    : "/var/tmp/mg3-smartbriefs-state"
  return { providerID, ledgerMaxChars, models, traceFile, stateDir }
}

/**
 * A message carries the plugin's injected instruction when any of its
 * content forms starts with the sentinel. Pure, exported for tests.
 */
export function isInstructionMessage(message) {
  if (!message || typeof message !== "object") return false
  const check = (v) => typeof v === "string" && v.trimStart().startsWith(INSTRUCTION_SENTINEL)
  if (check(message.content)) return true
  if (Array.isArray(message.content)) {
    return message.content.some((p) => p && p.type === "text" && check(p.text))
  }
  return false
}

/**
 * Drop injected-instruction messages from a messages array, preserving
 * everything else by reference. Pure, exported for tests.
 */
export function stripInstructionMessages(messages) {
  if (!Array.isArray(messages)) return messages
  return messages.filter((m) => !isInstructionMessage(m))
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
      `setup (providerID=${options.providerID}, ledgerMaxChars=${options.ledgerMaxChars}, ` +
        `models=${options.models.join(",")}, stateDir=${options.stateDir})`,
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
    // Injected/decided state is DURABLE, not process memory. The host
    // loads the plugin fresh per `opencode run` invocation (the gate
    // proves it: each turn starts a new process, and a fresh process has
    // an empty in-memory set, so an in-memory once-only guard re-injects
    // on every turn). The marker file is the once-only barrier; the
    // in-memory sets are a fast path only.
    const { mkdirSync, existsSync, writeFileSync } = await import("node:fs")
    const markerPath = (sessionID) => `${options.stateDir}/${sessionID}.injected`
    const markerExists = (sessionID) => {
      try {
        return existsSync(markerPath(sessionID))
      } catch {
        return false
      }
    }
    const markerWrite = (sessionID) => {
      try {
        mkdirSync(options.stateDir, { recursive: true })
        writeFileSync(markerPath(sessionID), `${new Date().toISOString()}\n`)
      } catch (e) {
        trace(`injection marker write failed for ${sessionID}: ${e?.message ?? e} — once-only across restarts may fail`)
      }
    }
    const injected = new Set()
    const decided = new Map() // sessionID -> decided model key (string) or null
    const modelKey = (event) =>
      event?.model?.providerID && event?.model?.id
        ? `${event.model.providerID}/${event.model.id}`
        : null

    // --- Inject: first step per session -------------------------------------
    try {
      const registration = await ctx.session.hook(
        "experimental.step",
        async (event) => {
          // NEVER THROW: session hooks are NoFailures on the host — a
          // rejecting callback becomes a defect in the runner fiber.
          try {
            const sessionID = event?.sessionID
            if (!sessionID || injected.has(sessionID) || decided.has(sessionID) || markerExists(sessionID)) return
            // First step only: the instruction needs one delivery; repeat
            // steps would re-inject it into every request. `first` re-fires
            // on resumed sessions too, so the injected/decided/marker
            // guards above are the real once-only barrier, not this check.
            if (!event.first) return
            if (typeof ctx.session?.synthetic !== "function") {
              trace("host has no session.synthetic — instruction injection unavailable", {
                loud: true,
              })
              return
            }
            await ctx.session.synthetic({
              sessionID,
              text: LEDGER_INSTRUCTION,
              metadata: { smartbriefs: { kind: "instruction" } },
              resume: false,
            })
            injected.add(sessionID)
            markerWrite(sessionID)
            trace(`injected ledger instruction into ${sessionID} (model decided on first request)`)
          } catch (e) {
            trace(`instruction injection failed — request proceeds without it: ${e?.message ?? e}`)
          }
        },
      )
      disposers.push(() => registration?.dispose?.())
      trace("experimental.step hook registered — instruction injection on first step")
    } catch (e) {
      trace(`experimental.step hook registration FAILED — no instruction injection: ${e?.message ?? e}`, {
        loud: true,
      })
    }

    // --- Carry forward + strip: http.request --------------------------------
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

            const sid = event.sessionID ?? null
            // Decide MoE scoping once, on the first primary request of an
            // injected session. A non-MoE model never sees the instruction;
            // a MoE model keeps it for this one request (the model needs
            // it once) and it is stripped from every subsequent request.
            // Sessions the step hook never injected are untouched. Once
            // decided, isMoE stays false for every later request.
            let isMoE = false
            // The marker is the durable record of injection; a fresh
            // process cannot see the in-memory set, but it can see the
            // marker. A request carrying the instruction from a session
            // whose marker exists is a decided session only once decided
            // is set in this process — so decide on the first such
            // request, exactly as for an in-process injection.
            const wasInjected = sid && (injected.has(sid) || markerExists(sid))
            if (wasInjected && !decided.has(sid)) {
              const key = modelKey(event)
              isMoE = key !== null && options.models.includes(key)
              decided.set(sid, key)
              if (!isMoE) {
                trace(`instruction stripped before first ${key ?? "unknown-model"} request (not MoE)`)
              } else {
                trace(`instruction delivered once to ${key} (${sid})`)
              }
            }

            // Never strip the instruction from the one request that
            // delivers it to a MoE model.
            const messages = isMoE ? body.messages : stripInstructionMessages(body.messages)
            const rewritten = briefRequestBody({ ...body, messages }, options.ledgerMaxChars)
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
            const instructionDropped =
              body.messages.filter(isInstructionMessage).length -
              rewritten.messages.filter(isInstructionMessage).length
            event.request = new Request(event.request, {
              body: JSON.stringify(rewritten),
            })
            if (stripped > 0 || before !== after || instructionDropped > 0) {
              trace(
                `briefed ${sid ?? "?"}: ${before} -> ${after} messages, ` +
                  `${stripped} reasoning field(s) stripped, model ledgers carried` +
                  (instructionDropped ? `, ${instructionDropped} instruction message(s) stripped` : ""),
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
