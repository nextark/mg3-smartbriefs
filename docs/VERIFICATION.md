# Verification — mg3-smartbriefs

What must be proved before this plugin is called good, and how. Offline
proof first; live proof before any publish claim. Nothing here is
assumed from code inspection alone.

## Offline (done, 2026-12-26)

`node --test test/*.test.mjs` — 24 tests, all passing.

- **Brief extraction** (`test/brief.test.mjs`): the decision is taken from
  the END of the trace; doubts, hedges, questions and unfinished fragments
  are never briefed; no settled sentence means no brief; the cap is hard
  (a 40-sentence trace yields at most two sentences, ≤ cap); dotted
  identifiers (`LOAD_ADAPTIVE_COMPACTION_DEFERRED.md`) are not shredded.
- **Message rewrite**: reasoning stripped from all three spellings;
  tool-call turns keep calls verbatim; reasoning-only turns with calls are
  kept, without calls are dropped; non-assistant messages pass through by
  reference; array content handled; inputs never mutated.
- **Plugin layer** (`test/plugin.test.mjs`): exactly one `http.request`
  hook, scoped to the configured provider; compaction/title/generate and
  other providers untouched; fail-open on non-JSON, missing `messages`,
  malformed events; inert without `session.hook`.

## Live — scratch sessions (pending)

Run against a private server (`opencode run --standalone`) in a scratch
directory, with the plugin wired into a scratch config only — never the
operator's live sessions. For each of `morgana/5090-nano` and
`morgana/5090-qwen4`:

1. **Outgoing requests are briefed.** Inspect the admitted queue payloads
   for the scratch session (`/var/lib/mg3/queue.sqlite3`, `jobs.payload`):
   no `reasoning_content` anywhere in `messages`; assistant turns that had
   reasoning carry a `Reasoning brief` in their visible content; tool
   history and user/system messages intact; `max_completion_tokens`,
   model, effort and sampling unchanged.
2. **Stored reasoning is retained.** The scratch session's rows in
   `~/.local/share/opencode/opencode.db` still contain the full `reasoning`
   parts — the plugin rewrites the request, not the record.
3. **No re-doubting.** A multi-turn task where the model settles a doubt
   on turn 1 (e.g. "which file holds X?") must not re-litigate it on
   turns 2–3. Compare against a control run with the plugin disabled.
4. **No quality regression.** The same task completes with the same
   findings/answers as the control run; briefs state conclusions, not
   doubts.
5. **Fail-open under load.** With the plugin enabled, a normal
   multi-tool session completes without a single `http.request` hook
   error in the opencode log.

Evidence to record here: session IDs, queue job IDs, payload excerpts,
DB counts, and the control-vs-plugin comparison. If any check fails, the
plugin is not published; the failure goes in `docs/CHANGELOG.md` with the
fix or the rollback.

## Publish gate

Publish only when all five live checks pass for both models. The README's
WHY wording is the publish wording; it is written from the diagnosis
above and must not be weakened to fit a result.
