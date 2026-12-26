# Verification — mg3-smartbriefs

What must be proved before this plugin is called good, and how. Offline
proof first; live proof before any publish claim. Nothing here is
assumed from code inspection alone.

## Offline (done, 2026-12-26, v2)

`node --test test/*.test.mjs` — 31 tests, all passing.

- **Brief extraction** (`test/brief.test.mjs`): the brief is the MODEL'S
  OWN `Reasoning summary:`, never a scrape. Both channels are recognised:
  a visible text part beginning with the prefix, and text after the LAST
  prefix inside a reasoning field (earlier drafts are superseded).
  No summary in either channel means no brief; the cap is hard (word-edge
  truncation); whitespace is collapsed; a visible summary is preferred
  over a reasoning-channel one.
- **Message rewrite**: reasoning stripped from all three spellings
  (`reasoning_content`, `reasoning`, `reasoning_text`); a
  reasoning-channel summary is moved into visible content (string or
  array form), a visible summary is kept verbatim and never duplicated;
  tool-call turns keep calls verbatim; reasoning-only turns with calls
  are kept, without calls are dropped, with a summary become a summary
  turn; non-assistant messages pass through by reference; inputs never
  mutated.
- **Plugin layer** (`test/plugin.test.mjs`): exactly one `http.request`
  hook, scoped to the configured provider; compaction/title/generate and
  other providers untouched; fail-open on non-JSON, missing `messages`,
  malformed events; inert without `session.hook`; configured providerID
  and brief cap honoured (cap applies to reasoning-channel briefs).

## Live — v1 smoke sessions (2026-12-26, superseded design)

Run with `opencode run --standalone --auto` in `/tmp/opencode/sb-test`.
The plugin's trace file (`/var/tmp/mg3-smartbriefs-trace.log`) is the
request-side evidence; the queue DB prunes `jobs.payload` on completion,
so payload bytes are not retained for inspection after the fact — the
trace line is emitted only after a successful rewrite, and the offline
tests pin the exact rewrite shape against recorded request bodies.

- **nano** `ses_d4e249eaeffeIr8tQLedq5mA9a`: 3 turns; hook rewrote every
  history-bearing request (`4 -> 4, 1`, `6 -> 6, 2`, `8 -> 8, 3`); stored
  reasoning retained (4 `reasoning` parts); tasks completed; capacity
  unchanged (`max_completion_tokens` 249900, full 262144 window).
- **qwen4** `ses_d4e22b2b0ffen7n7sT5uLMlQT8`: 2 turns; rewrites
  `4 -> 4, 1` then `6 -> 6, 2`; stored reasoning retained (3 parts);
  tasks completed.
- The operator's active session `ses_d4e453761ffeQ71BFSzVPHw59F` was
  briefed in place (114 reasoning fields, record intact) — intended
  behaviour: the plugin is wired for all morgana sessions.

v1 extracted briefs from the reasoning tail. That design was rejected by
the operator (2026-12-26): only the model knows what it doubted and
what it settled. v2 (below) is the current design.

## Live — v2, model-written summaries (2026-12-26)

All eight morgana agents carry the instruction: `local`, `swarm-qwen4`,
`5090-qwen4`, `4090-seppia-qwen4`, `5090-nano` from 0.2.0, plus `build`,
`plan` and `swarm` (2026-12-26, after live observation showed a nano
session running under `plan` produced no summaries — coverage is per
agent, not per model). The instruction: end the reasoning with a
summary, opened by the line `Reasoning summary:`, in a few short lines —
what was reasoned about, doubted, tried and concluded, written every
time. No model settings (limits, effort) were changed.

**Key finding:** both models write the summary as a VISIBLE text part,
not inside the hidden reasoning channel (qwen4 did this even when the
instruction told it to end its reasoning with the summary). The plugin
therefore sources summaries from visible text first, with the reasoning
channel as a fallback. An earlier instruction that did not name the
marker produced no summaries at all in qwen4 (3 sessions); naming the
marker made it. This is now part of the instruction above.

**qwen4** — session `ses_d4deb5770ffe5HKiFduemu11Ma`, `morgana/5090-qwen4`,
agent `5090-qwen4`, 2 turns:

- Turn 1 (read `sb_marker.py` without shell): the model wrote a visible
  text part `Reasoning summary: The user wants me to read sb_marker.py
  and describe its output; shell is forbidden, so I'll use the read tool
  directly.` The next request was rewritten (`4 -> 4, 1 reasoning
  field(s) stripped`). Stored reasoning (2 parts) retained; task
  completed.
- Turn 2 (recall from memory, no new tools): the model answered from
  the carried summary — no re-read, no re-doubt — and wrote its own
  summary again (`No new tool work needed; recalling the earlier read
  result and the explicit constraint the user set.`). Trace:
  `6 -> 6, 2 stripped`.

**nano** — session `ses_d4de5b6f6ffezZTSc6XBAI2B7D`, `morgana/5090-nano`
agent `5090-nano`, 2 turns:

- Turn 1 (shell tool): visible text part `Reasoning summary: The user
  requested one exact shell command and an exact success reply; …`
  then `SB-V2-NANO-OK`. Trace: `4 -> 4, 1 stripped`. Stored reasoning
  (2 parts) retained.
- Turn 2 (confirm from memory, no tools): `Reasoning summary: I'm
  recalling the prior shell result only and will not run any tool. …`
  then the correct output `SB-TOOL-OK /tmp/opencode/sb-test`. Trace:
  `6 -> 6, 2 stripped`.
- Note: three earlier nano attempts on this task hung (aborted after
  120–200s, `Step interrupted`, no queue job started) while other
  sessions were running on the 5090 — a capacity/contention effect, not
  a plugin failure: the same task then completed in seconds once the
  card freed. The hung sessions produced no parts and no trace lines.

**Not yet proved:**

1. **Re-doubting comparison vs a disabled plugin** on a multi-turn
   task with a genuine, plausible-wrong-candidate doubt settled on
   turn 1. The v2 sessions above show the summary carries and the
   model does not re-litigate, but there is no control run yet.
2. **Quality comparison** on the same task: findings/answers must
   match between on/off runs; briefs must state conclusions, not doubts.
3. **Long-session proof.** A session that previously burned 256k
   (nano-era `ses_d5063e35…` shape) should, with the plugin on, show a
   materially lower outgoing-request size at the same turn count. The
   live trace shows the operator's long sessions being rewritten in
   place (`241 -> 241, 113 stripped`), but outgoing byte counts have
   not been measured before/after.
4. **Context/compaction counting.** Whether OpenCode's own context
   usage / hard-compaction counting reflects the rewritten request or
   still counts stored reasoning parts is unverified. The gateway
   strip (INV-gateway-10) is unaffected either way.

## Publish gate

Published as **alpha** on 2026-12-26 (`v0.2.0-alpha.1`) at the operator's
explicit direction, before checks 1 and 2 (re-doubting and quality
comparisons vs a disabled plugin) were run. The alpha caveat is stated
in the README header, the Status section and this file — the
re-doubting claim rests on the live sessions above, not on a
head-to-head measurement. A non-alpha release requires checks 1 and 2
to pass for both models. The README's WHY wording is the publish
wording; it is written from the diagnosis above and must not be
weakened to fit a result.
