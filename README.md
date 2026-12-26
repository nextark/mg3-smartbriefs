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

## At a glance

| | |
|---|---|
| **What it is** | An OpenCode plugin (one `http.request` hook) plus one instruction added to every morgana agent. Zero dependencies. |
| **What it solves** | A reasoning model re-reasons the same doubt on every turn, because OpenCode re-sends its full hidden deliberation as history — and counts it toward the context budget. |
| **How it works** | The model writes a short `Reasoning summary:` of its own reasoning (what it reasoned about, doubted, tried, concluded). The plugin strips the raw deliberation from outgoing requests and carries only that summary forward. The full reasoning stays in the session record, expandable by you. |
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

On every primary model request, the plugin rewrites assistant history —
and **only** assistant history:

1. **The model writes its own summary.** Reasoning-heavy agents are
   instructed to end their reasoning with a summary, opened by the line
   `Reasoning summary:`, in a few short lines: what they reasoned about,
   what they doubted, what they tried, and what they concluded — written
   every time, even for a trivial task. This is a record of the
   reasoning, never a substitute for it.
2. **Raw reasoning is removed** from the outgoing request
   (`reasoning_content`, `reasoning`, `reasoning_text`).
3. **The model's own summary is carried forward instead.** Where the model
   writes it — inside the reasoning or as a visible text part (live
   evidence shows both models use the visible channel) — does not matter:
   the plugin takes only that summary, as the turn's visible content,
   capped when it moves one from the reasoning channel (default 640
   characters, ~160 tokens) so an over-written summary still cannot leak
   a verbose trace forward. If the model wrote no summary, nothing is
   carried forward: **the plugin never invents a brief from the
   deliberation.** Only the model knows what it doubted and what it
   settled.
4. **Tool history is byte-identical.** A reasoning-only turn that carries
   tool calls keeps its calls and gains a brief as its content, so the
   tool result that follows still has its call. A reasoning-only turn
   with no calls is dropped — it says nothing once the reasoning is
   gone.
5. **The stored session record is never touched.** Reasoning parts stay
   in the database, expandable and viewable by the user. The model simply
   never sees its own deliberation again, because it has already
   reasoned it.

The result: the next turn sees *the decision*, stated plainly, instead of
the deliberation that produced it. The model stops re-doubting settled
questions, and the context it is sent holds conclusions, not commentary.

## Verified live

Tested with `opencode run --standalone --auto` in a scratch directory on
2026-12-26, plugin wired into the local config. Full method and evidence
in [`docs/VERIFICATION.md`](docs/VERIFICATION.md).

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

**31/31 offline tests pass** (`node --test test/*.test.mjs`): both
summary channels, last-marker-wins, hard cap, all three reasoning-field
spellings, tool-history byte-identity, purity, hook scoping, fail-open.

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

Then add the summary instruction to your agents' system prompts
(one line, appended) — in the author's setup, to every agent whose
model runs on the morgana provider (build, plan, swarm, local,
swarm-qwen4, 5090-qwen4, 4090-seppia-qwen4, 5090-nano). Coverage is
per agent, not per model: a session can run any morgana model under
any agent (e.g. nano under `plan`), so model-keyed coverage leaves
gaps.

```text
Before you answer or call a tool, end your reasoning with a summary of it, opened by the line `Reasoning summary:`, in a few short lines: what you reasoned about, what you doubted, what you tried, and what you concluded. Write it every time, even for a trivial task — the summary is what survives: the full deliberation stays in the session record for the user to view, but only your summary is carried forward into later turns, so a settled doubt is never re-reasoned. Reason as fully as you need to first; the summary is a record of the reasoning, not a substitute for it.
```

The plugin alone (without the instruction) still strips raw reasoning,
but carries nothing forward — the instruction is what makes briefs
exist. Agents that rarely produce long deliberation do not strictly
need it, but there is no downside to adding it everywhere: the summary
is a record, not a substitute.

## Configuration

```json
{
  "plugins": [
    {
      "package": "/path/to/mg3-smartbriefs",
      "options": {
        "providerID": "morgana",
        "briefMaxChars": 640,
        "traceFile": "/var/tmp/mg3-smartbriefs-trace.log"
      }
    }
  ]
}
```

- `providerID` — the only provider whose requests are rewritten
  (default `"morgana"`).
- `briefMaxChars` — hard cap on a brief moved from the reasoning channel
  (default `640`).
- `traceFile` — optional append-only log of rewrites. Recommended while
  trialling an alpha.

Hosts without the `session.hook` surface (OpenCode < 2.6.7) see an inert
plugin: it registers nothing and reasoning is handled exactly as before.

## What this plugin does not do

- **It does not constrain the model.** The summary instruction asks for a
  record of the reasoning, never a substitute for it. No effort level, no
  sampling change. Reasoning runs at full strength, exactly as designed.
- **It does not delete history.** Stored reasoning remains in the session
  record for the user to view.
- **It does not touch tool history, user/system messages, or any other
  request member.** Model, `max_tokens`, tools, sampling — all verbatim.
- **It does not touch compaction, title or generate requests** — only
  primary agent-loop requests carry conversation history.
- **It is fail-open.** Any failure in the rewrite leaves the original
  request untouched; a broken plugin must never break a turn.

## How it works, under the hood

A single `http.request` hook, registered for the configured provider by
default. The hook clones the request, parses the JSON body, rewrites
`messages` with the pure transform in `src/brief.mjs`, and replaces
`event.request` only when a rewrite actually happened. The pure
transform is dependency-free and unit-tested against recorded request
shapes; the plugin layer is tested against a fake host context.

The gateway's own reasoning strip (INV-gateway-10) stays as a backstop
for non-OpenCode clients. This plugin is the client-side half of the same
invariant: OpenCode stops sending what it knows will be discarded, and
the model is given its own conclusion instead of its deliberation.

## Status

`0.2.0-alpha.1` (2026-12-26) — briefs are model-written, not scraped.
Live-verified on scratch nano and qwen4 sessions (see above); the
controlled re-doubting and quality comparisons are the remaining gate
before a non-alpha release. See
[`docs/VERIFICATION.md`](docs/VERIFICATION.md) and
[`CHANGELOG.md`](CHANGELOG.md).

## License

Apache-2.0. See `LICENSE` and `NOTICE`.
