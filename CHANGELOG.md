# Changelog — mg3-smartbriefs

## 0.3.0-alpha.1 — 2026-12-26 (unreleased — gate pending)

- **In plain terms.** The instruction no longer lives in your agent
  prompts at all. The plugin itself quietly hands it to the model once
  per session — only for the MoE models (qwen4 and nano) — and quietly
  takes it back out of the conversation before the next turn, so the
  model never sees it re-sent. What it asks for also changed: instead of
  a prose summary of its thinking (which, tested head-to-head, made the
  model think *longer* and still re-derive the rule), it asks for a
  short settlement ledger — a few `SETTLED: what I doubted — what I
  concluded` lines, nothing more. Your agent prompts were audited and
  every copy of the old instruction deleted; nothing about model sizes
  or reasoning effort changed. The plugin is still alpha: the
  head-to-head test for the ledger format (qwen4, on vs off) is still
  to run, and a non-alpha release waits for it.
- **Change:** `src/index.js` — new `experimental.step` hook: first step
  per session injects the sentinel-prefixed ledger instruction via
  `ctx.session.synthetic({resume: false, metadata:
  {smartbriefs: {kind: "instruction"}}})` (the mg3-smartcompact
  channel). The step event carries no model, so MoE scoping is decided
  on the first primary `http.request`: MoE models keep the instruction
  for one request, non-MoE models never see it; every later request
  strips it by the content sentinel (a live wire probe proved
  synthetics reach the OpenAI-shaped body as plain `{role:"user",
  content}` with metadata dropped, so the sentinel is the only reliable
  marker). `src/brief.mjs` — prose `Reasoning summary:` extraction
  replaced by ledger extraction: last contiguous block of
  `SETTLED:`/`AVOID:`/`GAP:` lines only, at most 4, cap 240 chars,
  prose before the first ledger line never carried. `ledgerMaxChars`
  option (default 240; legacy `briefMaxChars` honoured as fallback),
  `models` option (default the three morgana MoE ids). `opencode.json`:
  old instruction removed from all 8 morgana agents; plugin option
  `briefMaxChars: 640` → `ledgerMaxChars: 240`. Backups
  `opencode.json.pre-smartbriefs-plugininject-20261226` /
  `CHANGELOG.md.pre-smartbriefs-plugininject-20261226`.
- **Verify:** 40 offline tests pass. Live-proved 2026-12-26 on scratch
  nano `ses_d4d3b36a2ffe0L4z41MoD2rq8P` with no global instruction
  anywhere: injection on the first step, delivery on the first request,
  reasoning stripped on the second; synthetic row retained in the
  record with the smartbriefs tag. The qwen4 OFF-vs-ON gate
  (round() trap) is still pending — see `docs/VERIFICATION.md`.
- **Fix after first gate run.** The first qwen4 ON run re-injected the
  instruction on every turn (the host reloads the plugin per
  `opencode run`), and the model deliberated about the injected
  instruction itself on turn 1. Injection is now guarded by a durable
  marker file (`options.stateDir`, default
  `/var/tmp/mg3-smartbriefs-state`) so exactly one injection happens
  per session across restarts; post-fix runs each produced exactly one
  synthetic row. The first-turn visibility cost of a user-role
  instruction remains unresolved, and the clean ON gate still needs a
  genuinely idle queue.

## Unreleased — all morgana agents instructed (2026-12-26)

- **In plain terms.** The summary instruction was first added only to the
  reasoning-heavy lanes. Live observation caught a nano session running
  under the `plan` agent producing no summaries at all — the instruction
  is per agent, not per model, and a session can run any model under any
  agent. `build`, `plan` and `swarm` now carry it too; all eight morgana
  agents are covered, verified live in the same fantom session
  (`ses_d4da8abb…`: `Reasoning summary:` text parts appearing, raw
  reasoning stripped on following turns).
- **Change:** `opencode.json` only (agent system prompts). No plugin code
  change. Backups `opencode.json.pre-smartbriefs-allagents-20261226` /
  `CHANGELOG.md.pre-smartbriefs-allagents-20261226`.

## 0.2.0-alpha.1 — 2026-12-26 (published to the web as alpha)

- **Published.** Pushed to
  `https://github.com/nextark/mg3-smartbriefs` and tagged
  `v0.2.0-alpha.1` for trial. Published as alpha deliberately: the
  live checks below pass, but the controlled re-doubting and quality
  comparisons against a disabled plugin are still pending, so the
  re-doubting claim is evidence-backed, not yet measured head-to-head.
  The README carries the same caveat at the top.
- **Version:** package `0.2.0-alpha.1` (was stale at 0.1.0).

- **In plain terms.** The first version guessed at a summary by scraping
  the last lines of the model's thinking. That is not good enough: only
  the model knows what it doubted and what it settled. So the
  reasoning-heavy agents (nano, qwen4, seppia) are now instructed to end
  every reasoning with a brief summary of it — what they reasoned about,
  what they doubted, what they tried, and what they concluded. The
  plugin now carries only that summary forward and drops the full
  deliberation; if the model wrote no summary, nothing is carried
  forward rather than a guess. Reasoning still runs at full strength.
- **Change:** `src/brief.mjs` — `extractBrief` now recognises only the
  model's own `Reasoning summary:`: a visible text part beginning with
  the prefix (preferred — live evidence: both models write summaries
  there, not in the hidden reasoning channel), or text after the last
  prefix inside a reasoning field (verbatim, whitespace collapsed, hard
  cap 640 chars); no marker means no brief. The tail sentence-splitting
  heuristics are deleted. Agent system prompts for `local`,
  `swarm-qwen4`, `5090-qwen4`, `4090-seppia-qwen4` and `5090-nano`
  carry the summary instruction, naming the marker (an unmarked
  instruction produced no summaries in qwen4; naming it did). Glimmer
  lanes untouched. Plugin `briefMaxChars` default/config raised
  320 → 640; trace wording corrected to count all reasoning-field
  spellings.
- **Verify:** 31 offline tests pass. Live re-verification 2026-12-26:
  qwen4 (`ses_d4deb577…`) and nano (`ses_d4de5b6f…`) both wrote
  `Reasoning summary:` text parts; the hook stripped raw reasoning on
  the following turns (`4 -> 4, 1`, `6 -> 6, 2`) and the models answered
  turn 2 from the carried summary without re-tooling or re-doubting;
  stored reasoning parts retained; model capacity unchanged. The
  re-doubting/quality comparisons against a disabled plugin are still
  pending — see `docs/VERIFICATION.md`.

## 0.1.0 — 2026-12-26

- **In plain terms.** Reasoning models think out loud in a hidden channel,
  then answer. OpenCode was keeping all of that thinking and sending it
  back to the model on every turn, counting it toward the context budget —
  so the model kept re-thinking questions it had already settled, and
  sessions filled up with thinking instead of work. This plugin keeps the
  full thinking in the session record, where you can still expand and read
  it, but sends the model only a brief of what it concluded. The model
  reasons at full strength exactly as before; it just stops re-doubting
  itself.
- **Change:** new plugin (`src/index.js`, `src/brief.mjs`). One
  `http.request` hook scoped to the `morgana` provider, primary requests
  only. Raw `reasoning_content`/`reasoning`/`reasoning_text` is removed
  from outgoing assistant history and replaced with a capped brief (last
  one or two settled sentences, default 320 chars) appended to the turn's
  visible content. Tool history, user/system messages and all other
  request members are untouched. Fail-open on any error; inert on hosts
  without `session.hook`.
- **Verify:** 24 offline tests pass (`node --test test/*.test.mjs`).
  Smoke-tested live 2026-12-26 on scratch nano (`ses_d4e249eae…`) and
  qwen4 (`ses_d4e22b2b…`) sessions via `opencode run --standalone`:
  every history-bearing request was rewritten (trace file
  `/var/tmp/mg3-smartbriefs-trace.log`), stored reasoning parts were
  retained, tasks completed, and model capacity was unchanged. The
  re-doubting and quality comparisons against a disabled plugin are
  still pending — see `docs/VERIFICATION.md`. Not published.
