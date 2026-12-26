# mg3-smartbriefs

**Reasoning stays historical. Decisions carry forward.**

An OpenCode 2 plugin that stops a reasoning model from re-thinking what it
has already decided — without constraining how much it thinks.

![status](https://img.shields.io/badge/status-alpha-orange)

> **Alpha.** Published for trial on 2026-12-26. Verified live on local
> reasoning models (qwen4 and nano) — see
> [Verified live](#verified-live) — but the controlled re-doubting /
> quality comparison against a disabled plugin is still pending. If you
> adopt it, keep the trace file on and report what you see.
>
> 0.3.0-alpha.1 (2026-12-26): the instruction is now injected by the
> plugin itself — invisibly, for MoE models only — and stripped again
> from the request. No global/agent prompt. The model-written brief is
> now a settlement ledger (`SETTLED:` / `AVOID:` / `GAP:`, at most
> four lines), not a prose summary.

## At a glance

| | |
|---|---|
| **What it is** | An OpenCode plugin (two `session.hook` hooks: `experimental.step` to inject the instruction once, `http.request` to carry ledgers forward and strip the injection again). Zero dependencies. No global/agent prompt. |
| **What it solves** | A reasoning model re-reasons the same doubt on every turn, because OpenCode re-sends its full hidden deliberation as history — and counts it toward the context budget. |
| **How it works** | The plugin injects — invisibly, for MoE models only — an instruction to end reasoning with a settlement ledger (at most four `SETTLED:` / `AVOID:` / `GAP:` lines). The plugin strips the raw deliberation from outgoing requests, carries only that ledger forward, and strips the injected instruction again. The full reasoning stays in the session record, expandable by you. |
| **What it does not do** | It does not cap output, lower effort, or change sampling. The model reasons at full strength, exactly as designed. |

## The problem, in one picture

Reasoning models work as designed: they deliberate in a hidden channel
(`reasoning_content`), then answer. OpenCode, however, treats that
deliberation as ordinary history. It stores every reasoning part, counts
it toward the session's context usage, and **re-sends it on every turn**.

The deliberation is ephemeral by design — the model has already acted on
it. Carrying it forward buys nothing and costs everything:

1. **The model re-reasons the same doubt every turn.** A model that doubted
   something on turn 3 doubts it again on turn 4, because the only thing it
   ever saw was the doubt, never the decision. The trace records the
   deliberation; nothing records the settlement.
2. **Context fills with thinking the model has already done.** Verbose
   reasoning traces — hundreds of lines of "but wait…" — crowd out tool
   results and conversation, driving sessions toward hard compaction long
   before the real work would require it.
3. **The request carries what the gateway discards.** On mg3 lanes the
   gateway independently strips reasoning on admission
   (INV-gateway-10), so OpenCode sends bytes it knows will be thrown away.
   On other providers there is no such strip, and the deliberation is paid
   for in full on every turn.

The fix is not to constrain the model. The model works as designed, and
reasoning at full strength is what makes it good. The fix is in how
OpenCode handles what the model produced.

## How it works

The plugin owns both halves of the carrying side:

1. **Injection.** On the first step of a session the plugin admits a
   synthetic message (`ctx.session.synthetic`, `resume: false`) carrying
   the ledger instruction — the same invisible channel mg3-smartcompact
   uses. The `experimental.step` hook fires before `inbox.promote` and is
   awaited, so the instruction reaches the same step's request. Scope is
   per **model**: MoE ids only (`morgana/5090-qwen4`,
   `morgana/4090-seppia-qwen4`, `morgana/5090-nano`, configurable via
   `options.models`). A non-MoE model never sees the instruction — it is
   stripped before the first request. The instruction is not a global or
   agent prompt.
2. **The model writes its own ledger.** At most four terse lines, each
   `SETTLED: <doubt> — <decision>`, `AVOID: <step not to redo>` or
   `GAP: <unsettled doubt>`, written at the end of the reasoning — a
   record of settlements, never a substitute for reasoning, and never a
   prose narration of what was done (prose summaries were tried first and
   rejected on live evidence: they lengthened deliberation and still
   re-derived the rule on recall turns).
3. **Raw reasoning is removed** from the outgoing request
   (`reasoning_content`, `reasoning`, `reasoning_text`), and the injected
   instruction is stripped again from every request after the delivering
   one.
4. **The model's own ledger is carried forward instead.** Where the model
   writes it — inside the reasoning or as a visible text part (live
   evidence shows both models use the visible channel) — does not matter:
   the plugin takes only the last contiguous ledger block, as the turn's
   visible content, capped at 240 characters (~60 tokens) when it moves
   one from the reasoning channel, so an over-written ledger still cannot
   leak a verbose trace forward. If the model wrote no ledger, nothing is
   carried forward: **the plugin never invents one from the
   deliberation.** Only the model knows what it doubted and what it
   settled.
5. **Tool history is byte-identical.** A reasoning-only turn that carries
   tool calls keeps its calls and gains a ledger as its content, so the
   tool result that follows still has its call. A reasoning-only turn
   with no calls is dropped — it says nothing once the reasoning is
   gone.
6. **The stored session record is never touched.** Reasoning parts stay
   in the database, expandable and viewable by the user. The model simply
   never sees its own deliberation again, because it has already
   reasoned it. (The injected instruction stays in the record too — as a
   synthetic message — but never re-enters a request.)

The result: the next turn sees *the decision*, stated plainly, instead of
the deliberation that produced it. The model stops re-doubting settled
questions, and the context it is sent holds conclusions, not commentary.

## Verified live

Tested with `opencode run --standalone --auto` in a scratch directory on
2026-12-26, plugin wired into the local config. Full method and evidence
in [`docs/VERIFICATION.md`](docs/VERIFICATION.md).

The two sessions below used the superseded prose-summary design
(0.2.0-alpha.1, instruction in agent prompts). They are kept because they
proved the two facts 0.3.0 still relies on: both models write settlement
text as a visible text part, and raw reasoning is stripped while the
stored record is retained. The controlled gate for the ledger design is
still pending (see below).

**qwen4** — session `ses_d4deb5770ffe5HKiFduemu11Ma`
(`morgana/5090-qwen4`), 2 turns:

- Turn 1 (read `sb_marker.py` without the shell tool): the model wrote a
  visible text part — `Reasoning summary: The user wants me to read
  sb_marker.py and describe its output; shell is forbidden, so I'll use
  the read tool directly.` The next request was rewritten
  (`4 -> 4 messages, 1 reasoning field(s) stripped`).
- Turn 2 (recall from memory, no new tools): the model answered from the
  carried summary — no re-read, no re-doubt — and wrote its own summary
  again (`No new tool work needed; recalling the earlier read result and
  the explicit constraint the user set.`). Trace: `6 -> 6, 2 stripped`.

**nano** — session `ses_d4de5b6f6ffezZTSc6XBAI2B7D`
(`morgana/5090-nano`), 2 turns:

- Turn 1 (shell tool): visible text part `Reasoning summary: The user
  requested one exact shell command and an exact success reply; …`, then
  `SB-V2-NANO-OK`. Trace: `4 -> 4, 1 stripped`. Stored reasoning parts
  retained.
- Turn 2 (confirm from memory, no tools): `Reasoning summary: I'm
  recalling the prior shell result only and will not run any tool. …`,
  then the correct output `SB-TOOL-OK /tmp/opencode/sb-test`. Trace:
  `6 -> 6, 2 stripped`.

**38/38 offline tests pass** (`node --test test/*.test.mjs`): both
ledger channels, last-block-wins, 4-line and 240-char caps, all three
reasoning-field spellings, tool-history byte-identity, purity, hook
scoping, injection once-and-only-once, MoE/non-MoE strip, fail-open.

**Injection/strip, live-proved 2026-12-26** (scratch nano
`ses_d4d3b36a2ffe0L4z41MoD2rq8P`, no global instruction anywhere): the
step hook injected the sentinel-prefixed instruction as a no-wake
synthetic; the first request delivered it (`instruction delivered once
to morgana/5090-nano`); the second request was briefed with reasoning
stripped and the instruction stripped again. A wire probe first proved
synthetics reach the OpenAI-shaped body as plain `{role:"user",
content}` with metadata dropped — hence the sentinel in the content, not
a metadata tag, is the strip marker.

**Not yet proved (the alpha caveat):** a controlled comparison against a
disabled plugin on a multi-turn doubt-settling task (does re-doubting
measurably stop?), and whether OpenCode's own context/compaction counting
reflects the rewritten request or still counts stored reasoning parts.
See the publish gate in [`docs/VERIFICATION.md`](docs/VERIFICATION.md).
The plugin is published as alpha, not as a finished guarantee.

## Install

From git:

```sh
opencode plugin add github:nextark/mg3-smartbriefs
```

Or as a local directory: clone the repo and point `plugins` at it
(`"/absolute/path/to/mg3-smartbriefs"`).

Nothing else to configure. The instruction is injected by the plugin,
once per session, for MoE models only — there is no prompt to add to
any agent, and no downside to leaving non-MoE models untouched: they
never see it. (Older versions of this plugin required the instruction
in agent system prompts; 0.3.0 removes that requirement — the live
config was audited and every agent prompt's copy deleted.)

## Configuration

```json
{
  "plugins": [
    {
      "package": "/path/to/mg3-smartbriefs",
      "options": {
        "providerID": "morgana",
        "ledgerMaxChars": 240,
        "traceFile": "/var/tmp/mg3-smartbriefs-trace.log"
      }
    }
  ]
}
```

- `providerID` — the only provider whose requests are rewritten
  (default `"morgana"`).
- `ledgerMaxChars` — hard cap on a ledger moved from the reasoning channel
  (default `240`, ≈ 60 tokens). The legacy `briefMaxChars` option is still
  honoured as a fallback.
- `models` — provider-qualified model ids eligible for the injected
  instruction (default the three morgana MoE models).
- `traceFile` — optional append-only log of rewrites. Recommended while
  trialling an alpha.

Hosts without the `session.hook` surface (OpenCode < 2.6.7) see an inert
plugin: it registers nothing and reasoning is handled exactly as before.

## What this plugin does not do

- **It does not constrain the model.** The injected instruction asks for a
  record of settlements, never a substitute for reasoning. No effort
  level, no sampling change. Reasoning runs at full strength, exactly as
  designed.
- **It does not delete history.** Stored reasoning remains in the session
  record for the user to view.
- **It does not touch tool history, user/system messages, or any other
  request member.** Model, `max_tokens`, tools, sampling — all verbatim.
- **It does not touch compaction, title or generate requests** — only
  primary agent-loop requests carry conversation history.
- **It is fail-open.** Any failure in the rewrite leaves the original
  request untouched; a broken plugin must never break a turn.

## How it works, under the hood

Two `session.hook` hooks. `experimental.step` injects the instruction
once per session (first step, `resume: false`, tagged
`metadata.smartbriefs.kind="instruction"`); the `http.request` hook,
registered for the configured provider by default, clones the request,
parses the JSON body, strips injected-instruction messages by the
content sentinel (synthetics reach the body as plain user content with
metadata dropped — proved by a live wire probe), rewrites `messages`
with the pure transform in `src/brief.mjs`, and replaces
`event.request` only when a rewrite actually happened. The pure
transform is dependency-free and unit-tested against recorded request
shapes; the plugin layer is tested against a fake host context.

The gateway's own reasoning strip (INV-gateway-10) stays as a backstop
for non-OpenCode clients. This plugin is the client-side half of the same
invariant: OpenCode stops sending what it knows will be discarded, and
the model is given its own conclusion instead of its deliberation.

## Status

`0.3.0-alpha.1` (2026-12-26) — plugin-injected settlement ledger, MoE
only, stripped again from the request; no global/agent prompt.
Live-proved for injection and stripping (see above); the controlled
re-doubting and quality comparisons are the remaining gate before a
non-alpha release. See [`docs/VERIFICATION.md`](docs/VERIFICATION.md)
and [`CHANGELOG.md`](CHANGELOG.md).

## License

Apache-2.0. See `LICENSE` and `NOTICE`.
