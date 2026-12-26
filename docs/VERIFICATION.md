# Verification — mg3-smartbriefs

What must be proved before this plugin is called good, and how. Offline
proof first; live proof before any publish claim. Nothing here is
assumed from code inspection alone.

## Offline (done, 2026-12-26, 0.3.0-alpha.1)

`node --test test/*.test.mjs` — 38 tests, all passing.

- **Ledger extraction** (`test/brief.test.mjs`): the ledger is the
  MODEL'S OWN `SETTLED:`/`AVOID:`/`GAP:` block, never a scrape. Both
  channels are recognised: a visible text part and the last contiguous
  ledger block inside a reasoning field (earlier blocks are superseded;
  a non-ledger line ends a block). Prose before the first ledger line is
  never carried. No ledger in either channel means nothing is carried;
  at most 4 lines (earliest dropped); the 240-char cap drops earliest
  lines then truncates on a word edge; a visible ledger is preferred
  over a reasoning-channel one.
- **Message rewrite**: reasoning stripped from all three spellings
  (`reasoning_content`, `reasoning`, `reasoning_text`); a
  reasoning-channel ledger is moved into visible content (string or
  array form), a visible ledger is kept verbatim and never duplicated;
  tool-call turns keep calls verbatim; reasoning-only turns with calls
  are kept, without calls are dropped, with a ledger become a ledger
  turn; non-assistant messages pass through by reference; inputs never
  mutated.
- **Plugin layer** (`test/plugin.test.mjs`): `http.request` hook scoped
  to the configured provider plus `experimental.step` injection hook;
  compaction/title/generate and other providers untouched; fail-open on
  non-JSON, missing `messages`, malformed events; inert without
  `session.hook`; configured providerID, ledger cap and `models` list
  honoured. Injection fires exactly once (first step only, `resume:
  false`, `metadata.smartbriefs.kind="instruction"`). MoE first request
  keeps the instruction once, later requests strip it; non-MoE first
  request strips it immediately.

## Live — wire probe: how synthetics reach the request body (2026-12-26)

A throwaway probe plugin (`/tmp/opencode/sb-probe`) injected a tagged
synthetic (`resume: false`, `metadata.smartbriefs`) into a scratch nano
session and observed both hooks:

- `experimental.step` fires with `{sessionID, first, messages}` only —
  **no model**. MoE scoping therefore cannot be decided at injection;
  it is decided on the first primary `http.request` (see below).
- `ctx.session.synthetic` admitted immediately; the receipt carried the
  payload (text + metadata) and `delivery: "steer"`.
- The `http.request` body contained the injection as a plain
  `{role: "user", content: "<sentinel> …"}` — **metadata dropped**. The
  `http.request` event carries `model: {id, providerID, variant}` and
  `kind`, which the plugin uses for MoE scoping.

Consequence: the strip matches the **sentinel prefix in content**, not a
metadata tag. The synthetic still lands in the stored record (DB row
`type='synthetic'`, with metadata), where it is visible but inert.

## Live — injection + strip, ledger design (2026-12-26)

Scratch nano session `ses_d4d3b36a2ffe0L4z41MoD2rq8P`, config with the
0.3.0 plugin and **no instruction in any agent prompt**:

- First step: `injected ledger instruction into ses_d4d3b36a…`.
- First request: `instruction delivered once to morgana/5090-nano`.
- DB: synthetic row `type='synthetic'`,
  `metadata: {"smartbriefs": {"kind": "instruction"}}`, text
  `<<<mg3-smartbriefs>>> Before you answer or call a tool, end your
  reasoning with a settlement ledger — …`.
- Second turn (same session): `briefed ses_d4d3b36a…: 6 -> 6 messages,
  1 reasoning field(s) stripped` — the instruction was stripped from
  the request (the trace's `instructionDropped` accounting counts it;
  the visible brief line above is the reasoning-strip evidence and the
  offline tests pin the strip shape).
- The trivial arithmetic task produced no ledger (nothing in doubt) —
  the instruction is honoured; the gate below is where ledger behaviour
  is measured.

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
   match between on/off runs; ledgers must state conclusions, not doubts.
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

## Gate (in progress, 2026-12-26)

Head-to-head harness in `/tmp/opencode/sb-gate`: 3-turn script on a
`round()` trap — `round_to_int(2.5)` (turn 1, must settle halves-to-even
from the code), `round_to_int(0.5)` (turn 2, tool-free recall),
`round_to_int(3.5)` (turn 3, tool-free recall). Correct: `2, 0, 4`.
Scored by `score.py` from stored parts: correctness, deliberation
chars, ledger/summary-marker presence, tool calls, hedges, re-doubt
phrases, queue `prompt_estimate` growth, trace lines.

Results so far (prose design, 0.2.0-alpha.1):

- nano OFF (`ses_d4d6d87c0ffeOgOqrWGFpfMlF7`): all correct; deliberation
  2825 / 346 / 287 chars; no trace lines.
- nano ON (`ses_d4d6cb2b2ffek0RRpBOLGPsRvY`): all correct; deliberation
  4396 / 160 / 105 chars; markers on every turn. The operator judged
  this a fail: turn 1 deliberated *longer* with the instruction, and
  recall turns still re-derived the rule in prose — the prose format
  narrates what was done, which history already shows.
- qwen4 arms were killed incomplete (no results).

The 0.3.0 ledger gate re-runs qwen4 OFF vs ON only (nano already shown
non-discriminating under the prose design; the ledger design is judged
on qwen4). A non-alpha release requires the ledger gate to pass.

Ledger-gate results (2026-12-26):

- qwen4 OFF (`ses_d4d378d75ffe2sqbfZ21L5fKLg`): all correct
  (2, 0, 4); deliberation 322 / 184 / 0 chars; no hedges, no re-doubt
  phrases; queue prompt_estimate growth 47.
- qwen4 ON, pre-fix (`ses_d4ce629bcffeyaJaOSx1FjHBFa`): all correct,
  but turn 1 deliberation was 1333 chars vs OFF 322 — the model
  deliberated *about the injected instruction* (it arrives as a
  user-role message and the model weighed whether it was prompt
  injection). Recall turns were fine (134 / 0 vs OFF 184 / 0) and
  no ledgers were written at all. Two defects were found and fixed:
  the host reloads the plugin per `opencode run` invocation, so the
  in-memory once-only guard re-injected on every turn (3 synthetic
  rows in one session) — now a durable marker in
  `/var/tmp/mg3-smartbriefs-state` (40/40 tests, incl. a
  restart-simulation test).
- qwen4 ON, post-fix: two attempts (`ses_d4cdeb661…`,
  `ses_d4cd48216…`) each got exactly **one** synthetic row — the
  marker works — but turns 2–3 stalled behind the operator's fantom
  session (prompt_estimate ~195k) and other queued jobs; both runs
  were killed after ~20 minutes. **The clean ON gate is still
  pending**: it needs a genuinely idle queue. The first-turn
  deliberation cost of a user-role instruction is also unresolved —
  no system-role delivery surface was found in the host.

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
