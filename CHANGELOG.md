# Changelog — mg3-smartbriefs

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
