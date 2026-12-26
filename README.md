# mg3-smartbriefs

**Reasoning stays historical, decisions carry forward** — an OpenCode 2
plugin that keeps the model's full reasoning in the session record for the
user to view, but replaces raw deliberation in outgoing requests with a
brief of what was doubted, tried, and concluded.

## The problem

Reasoning models work as designed: they deliberate in a hidden channel
(`reasoning_content`) and then answer. OpenCode, however, treats that
deliberation as ordinary history. It stores every reasoning part, counts it
toward the session's context usage, and re-sends it on every turn. The
deliberation is ephemeral by design — the model has already acted on it.

Carrying it forward buys nothing and costs everything:

- **The model re-reasons the same doubt every turn.** A model that doubted
  something on turn 3 doubts it again on turn 4, because the only thing it
  ever saw was the doubt, never the decision. The trace records the
  deliberation; nothing records the settlement.
- **Context fills with thinking the model has already done.** Verbose
  reasoning traces — hundreds of lines of "but wait…" — crowd out tool
  results and conversation, driving sessions toward hard compaction long
  before the real work would require it.
- **The request carries what the gateway discards.** On mg3 lanes the
  gateway independently strips reasoning on admission (INV-gateway-10), so
  OpenCode sends bytes it knows will be thrown away. On other providers
  there is no such strip, and the deliberation is paid for in full on every
  turn.

The fix is not to constrain the model. The model works as designed, and
reasoning at full strength is what makes it good. The fix is in how
OpenCode handles what the model produced.

## What this plugin does

On every primary model request, it rewrites assistant history — and
**only** assistant history:

1. **Raw reasoning is removed** from the outgoing request
   (`reasoning_content`, `reasoning`, `reasoning_text`).
2. **A brief is carried forward instead.** From the end of each turn's
   reasoning trace — where the decision lives — the last one or two
   *settled* sentences are taken: what was doubted, tried, and concluded.
   Doubt, hedges, questions and unfinished fragments are never briefed.
   The brief is appended to the turn's visible assistant content, capped
   (default 320 characters, ~80 tokens), so a verbose trace can never leak
   through as a verbose brief.
3. **Tool history is byte-identical.** A reasoning-only turn that carries
   tool calls keeps its calls and gains a brief as its content, so the tool
   result that follows still has its call. A reasoning-only turn with no
   calls is dropped — it says nothing once the reasoning is gone.
4. **The stored session record is never touched.** Reasoning parts stay in
   the database, expandable and viewable by the user. The model simply
   never sees its own deliberation again, because it has already reasoned
   it.

The result: the next turn sees *the decision*, stated plainly, instead of
the deliberation that produced it. The model stops re-doubting settled
questions, and the context it is sent holds conclusions, not commentary.

## What this plugin does not do

- **It does not constrain the model.** No prompt change, no effort level,
  no sampling change. Reasoning runs at full strength, exactly as
  designed.
- **It does not delete history.** Stored reasoning remains in the session
  record for the user to view.
- **It does not touch tool history, user/system messages, or any other
  request member.** Model, `max_tokens`, tools, sampling — all verbatim.
- **It does not touch compaction, title or generate requests** — only
  primary agent-loop requests carry conversation history.
- **It is fail-open.** Any failure in the rewrite leaves the original
  request untouched; a broken plugin must never break a turn.

## How it works

A single `http.request` hook, registered for the `morgana` provider by
default (configurable). The hook clones the request, parses the JSON body,
rewrites `messages` with the pure transform in `src/brief.mjs`, and
replaces `event.request` only when a rewrite actually happened. The pure
transform is dependency-free and unit-tested against recorded request
shapes; the plugin layer is tested against a fake host context.

The gateway's own reasoning strip (INV-gateway-10) stays as a backstop for
non-OpenCode clients. This plugin is the client-side half of the same
invariant: OpenCode stops sending what it knows will be discarded, and the
model is given the conclusion instead of the deliberation.

## Configuration

```json
{
  "plugins": [
    {
      "package": "/path/to/mg3-smartbriefs",
      "options": {
        "providerID": "morgana",
        "briefMaxChars": 320,
        "traceFile": "/var/tmp/mg3-smartbriefs-trace.log"
      }
    }
  ]
}
```

- `providerID` — the only provider whose requests are rewritten
  (default `"morgana"`).
- `briefMaxChars` — hard cap on each carried-forward brief
  (default `320`).
- `traceFile` — optional append-only log of rewrites.

Hosts without the `session.hook` surface (OpenCode < 2.6.7) see an inert
plugin: it registers nothing and reasoning is handled exactly as before.

## Status

`0.1.0` — built and unit-tested offline (24 tests), and smoke-tested live
on scratch nano and qwen4 sessions: outgoing history is rewritten with
briefs, stored reasoning is retained, tasks complete, model capacity is
unchanged. The re-doubting and quality comparisons against a disabled
plugin are still pending (see `docs/VERIFICATION.md`). This plugin is
not published until those pass: a brief that misstates a decision is
worse than no brief.

## License

Apache-2.0. See `LICENSE` and `NOTICE`.
