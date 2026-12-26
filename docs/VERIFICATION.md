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

## Live — scratch sessions (2026-12-26)

Run with `opencode run --standalone --auto` in `/tmp/opencode/sb-test`
(plugin wired in the operator's `opencode.json`; no live session was
driven by the test). The plugin's trace file
(`/var/tmp/mg3-smartbriefs-trace.log`) is the request-side evidence; the
queue DB prunes `jobs.payload` on completion, so payload bytes are not
retained for inspection after the fact — the trace line is emitted only
after a successful rewrite, and the offline tests pin the exact rewrite
shape against recorded request bodies.

**nano** — session `ses_d4e249eaeffeIr8tQLedq5mA9a`, `morgana/5090-nano`,
3 turns (plain answer, second turn, shell tool call):

- Hook rewrote every history-bearing request: `4 -> 4 messages, 1
  reasoning field(s) replaced by briefs`, then `6 -> 6, 2`, then
  `8 -> 8, 3`. Message counts preserved (no turn dropped in these
  sessions — every assistant turn carried visible text or a tool call).
- Stored reasoning retained in `opencode.db`: 4 `reasoning` parts,
  3 `text`, 1 `tool`. The record was not touched.
- Task completed: `SB-TEST-NANO-OK`, `SB-TEST-NANO-TURN2-OK`,
  `SB-TEST-NANO-TOOL-OK` (tool output `SB-TOOL-OK /tmp/opencode/sb-test`).
- Model capacity unchanged: `max_completion_tokens` 249900 on the turn-2
  job (full 262144 window, `high` effort default intact).

**qwen4** — session `ses_d4e22b2b0ffen7n7sT5uLMlQT8`,
`morgana/5090-qwen4`, 2 turns (plain answer, shell tool call):

- Hook rewrote both history-bearing requests: `4 -> 4, 1` then
  `6 -> 6, 2`.
- Stored reasoning retained: 3 `reasoning` parts, 2 `text`, 1 `tool`.
- Task completed: `SB-TEST-QWEN4-OK`, `SB-TEST-QWEN4-TOOL-OK`.

**Also observed on the live server:** the operator's active session
`ses_d4e453761ffeQ71BFSzVPHw59F` was briefed in place
(`287 -> 287 messages, 114 reasoning field(s) replaced by briefs`) with
its stored reasoning parts intact (31 `reasoning` parts in the DB). This
is the intended behaviour, not a side effect: the plugin is wired for
all morgana sessions.

**Not yet proved:** checks 3 and 4 above (no re-doubting, no quality
regression vs a disabled-plugin control on a multi-turn doubt-settling
task). These need a designed comparison task, not a smoke test; do them
before any publish claim. Check 5 is partially covered: no hook errors
appeared in the opencode log during the smoke runs.

## Remaining live work

1. **Re-doubting comparison.** Design a multi-turn task where the model
   settles a genuine doubt on turn 1 (e.g. which of two files holds a
   fact, with a plausible wrong candidate), run it with the plugin on and
   off, and record whether the doubt is re-litigated on turns 2–3.
2. **Quality comparison.** Same task, same prompts: findings/answers
   must match between on/off runs; briefs must state conclusions, not
   doubts.
3. **Long-session proof.** A session that previously burned 256k
   (nano-era `ses_d5063e35…` shape) should, with the plugin on, show a
   materially lower outgoing-request size at the same turn count.

## Publish gate

Publish only when the re-doubting and quality comparisons pass for both
models (the smoke checks above are necessary, not sufficient). The
README's WHY wording is the publish wording; it is written from the
diagnosis above and must not be weakened to fit a result.
