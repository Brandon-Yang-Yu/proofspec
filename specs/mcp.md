# mcp

Serves the queue's tool surface to the Claude Code harness: the five tools the `pi`
extensions register — `enqueue_task` and `census_in_flight` (`specs/handoff.md`), and
`report_task_state`, `report_task_phase`, and `settle_task` (`specs/progress.md`) — over a
stdio MCP server. The harness's hooks call two CLI entries beside it: the heartbeat, and
the provider-error entry the `StopFailure` hook calls to park the TASK for a human.
One tool surface, two transports, one core: every rule a tool answers by lives in that
core, and neither transport decides anything, so the tools answer the same whichever
harness a session runs in.

### Requirement: The MCP server exposes the same five tools, answering from one core

The MCP server SHALL expose `enqueue_task`, `census_in_flight`, `report_task_state`,
`report_task_phase`, and `settle_task` under the same names, with the same parameters, and
answering the same values the `pi` extensions answer. The server and the extensions SHALL
both hand every call to one core, and each tool's behavior SHALL live in that core: a
change to a tool's behavior lands in the core and reaches both harnesses, and is written
nowhere else.

Both harnesses serve the same product, and a tool answered one way inside `pi` and another
way through the server is the same product disagreeing with itself. The tools are written
once; the transports only carry calls to them.

<!-- scenarios: generated -->
- "A change to each tool's behavior reaches both transports together" → tests/mcp/server.test.ts
- "A tool answers the same values whichever transport carries its call" → tests/mcp/server.test.ts
- "Each tool is registered under the same parameters on both transports" → tests/mcp/server.test.ts
- "The server exposes the same five tools under the same names, and no others" → tests/mcp/server.test.ts
<!-- /scenarios -->

### Requirement: An adapter carries transport only, never a rule

Each transport adapter SHALL carry transport only — the parameter schemas its tools are
registered under and the process wiring that starts and serves it — and SHALL NOT validate
an argument, decide a policy, or hold a second copy of any rule the core already keeps. Two
surfaces answering one tool differently is the failure this rule exists to prevent.

Two surfaces that share a rule by each holding a copy of it do not share it for long: one
copy gets edited, the other stands, and the two harnesses drift apart with no single change
to point at. One core with two thin adapters is the shape that keeps that from starting.

<!-- scenarios: generated -->
- "The MCP adapter carries calls to the core unchanged, and answers back unchanged" → tests/mcp/adapter.test.ts
- "The pi adapter carries calls to the core unchanged, and answers back unchanged" → tests/mcp/adapter.test.ts
<!-- /scenarios -->

### Requirement: The MCP server is the ProofSpec copy the queue root holds, never the TASK's worktree's

The MCP server a session loads SHALL be the copy of ProofSpec that the queue root holds.
When the queue root is ProofSpec's own checkout, the server SHALL be that checkout's own
`src/mcp/serve.ts`. When the queue root is a project that installed ProofSpec, the server
SHALL be the installed package's built server, `node_modules/proofspec/dist/mcp/serve.js`
under the queue root. The server SHALL NOT be any copy inside the TASK's own worktree.

A TASK's worktree holds the tools as its branch had them when the branch was cut, and
that copy may be out of date. The queue root holds the current tools. A session needs the
current tools to report its state and settle its TASK.

<!-- scenarios: generated -->
- "When the queue root is ProofSpec's own checkout, the MCP server a session loads runs from that checkout's own src/mcp/serve.ts, never the TASK's worktree's" → tests/mcp/checkout.test.ts
- "When the queue root is a project that installed ProofSpec, the MCP server a session loads runs from the installed package's built server, never the TASK's worktree's" → tests/mcp/checkout.test.ts
<!-- /scenarios -->

### Requirement: A heartbeat CLI entry performs the same heartbeat write, called by the Claude Code hooks

The CLI SHALL offer a heartbeat entry that resolves `PROOFSPEC_QUEUE_ROOT` and
`PROOFSPEC_TASK` from the environment the same way the report tools do — writing nothing
when either is unset — and performs the same heartbeat write the `pi` events trigger. It
SHALL do nothing else. The Claude Code harness's hooks call it.

The hooks a dispatched session wires SHALL run the entry the queue root holds: that
checkout's own `src/mcp/heartbeat.ts` when the queue root is ProofSpec's own checkout,
the installed package's built `node_modules/proofspec/dist/mcp/heartbeat.js` when it is
a project that installed ProofSpec — the same two-kind rule the MCP server entry
carries, and for the same freshness reason: run from the queue root, never the TASK's
own worktree's possibly stale copy.

One write, two triggers: the `pi` transport fires the write from its own events, and the
Claude Code transport fires it from hooks that run this entry. The write is the one shared
thing, so the `heartbeat` file means the same whichever harness the session runs in.

<!-- scenarios: generated -->
- "The heartbeat CLI entry does nothing else" → tests/mcp/heartbeat.test.ts
- "The heartbeat CLI entry performs the same heartbeat write the pi events trigger" → tests/mcp/heartbeat.test.ts
- "The heartbeat CLI entry writes nothing when either PROOFSPEC_QUEUE_ROOT or PROOFSPEC_TASK is unset" → tests/mcp/heartbeat.test.ts
- "When the queue root is ProofSpec's own checkout, the hooks run that checkout's own src/mcp/heartbeat.ts" → tests/mcp/heartbeat.test.ts
- "When the queue root is a project that installed ProofSpec, the hooks run the installed package's built heartbeat entry, refreshing the TASK's heartbeat on a reported move" → tests/mcp/heartbeat.test.ts
<!-- /scenarios -->

### Requirement: A provider-error CLI entry parks the TASK, called by the Claude Code hook for a turn that stopped on a provider error

The CLI SHALL offer a provider-error entry. A dispatched Claude Code session's hook on the
`StopFailure` event calls it, for a turn that ended on an error from the model provider.
The entry SHALL resolve `PROOFSPEC_QUEUE_ROOT` and `PROOFSPEC_TASK` from the environment the same way the
heartbeat entry does, and SHALL write nothing when either is unset. With both set, it
SHALL write the TASK's queue entry's `QUESTION` file, carrying the provider error the hook
hands it, verbatim. It SHALL then write the state word `blocked-on-question`.

The hook a dispatched session wires SHALL run the entry the queue root holds: that
checkout's own source when the queue root is ProofSpec's own checkout, and the installed
package's built copy when the queue root is a project that installed ProofSpec. It SHALL
NOT run any copy inside the TASK's own worktree.

A session in the Claude Code harness has no other harness left to move to, so a provider
error there is handed to a human. Parking writes the error where a human reads it. The
state word then shows the TASK as waiting on a human, instead of leaving it stuck at
`building` with nothing moving.

<!-- scenarios: generated -->
- "A TASK moved to claude by its executor record gets the StopFailure hook on every start" → tests/mcp/provider-error.test.ts
- "The QUESTION file is written before the state word" → tests/mcp/provider-error.test.ts
- "The provider-error entry writes nothing when either PROOFSPEC_QUEUE_ROOT or PROOFSPEC_TASK is unset" → tests/mcp/provider-error.test.ts
- "The provider-error entry writes the provider error verbatim into the TASK's QUESTION file and parks the TASK at blocked-on-question" → tests/mcp/provider-error.test.ts
- "When the queue root is ProofSpec's own checkout, the StopFailure hook runs that checkout's own provider-error source and parks the TASK" → tests/mcp/provider-error.test.ts
- "When the queue root is a project that installed ProofSpec, the StopFailure hook runs the installed package's built provider-error entry and parks the TASK" → tests/mcp/provider-error.test.ts
<!-- /scenarios -->

### Requirement: The Claude Code hook wiring goes into the worktree's local settings and leaves the worktree clean

The hook wiring a dispatched Claude Code session runs with SHALL be written to
`.claude/settings.local.json` in the TASK's worktree. Claude Code reads this local file
beside the committed `.claude/settings.json`, and runs the hooks of both. A dispatch SHALL
NOT change `.claude/settings.json`.

The wiring SHALL be merged into the local file already standing there. Every setting that
file carries outside the four reported-move events and the `StopFailure` event SHALL stand
exactly as it was. The heartbeat's hook group SHALL join each of the four reported-move
events' existing groups. The provider-error entry's hook group SHALL join the
`StopFailure` event's existing groups. A dispatch into a worktree already wired SHALL add
no second copy of either group.

After a dispatch, git SHALL see no change in the TASK's worktree that the dispatch made.
When nothing makes git ignore `.claude/settings.local.json`, the dispatch SHALL add the
line `/.claude/settings.local.json` to the repository's `info/exclude`. That file lives in
git's own folder. Every worktree shares it, and no commit carries it.

Why: the hooks name paths on this machine, so they do not belong in a committed file. A
change to a tracked file, or a new untracked file, makes the worktree unclean. A project
may trust only a clean tree, for example to skip tests that already passed on the same
code. An unclean TASK worktree would lose that. The committed file is the project's own,
so a dispatch leaves it alone. A human may keep settings of their own in the local file,
so a dispatch merges into it and never replaces it.

<!-- scenarios: generated -->
- "A dispatch into a worktree already wired adds no second copy of the heartbeat's or the provider-error entry's hook group" → tests/mcp/heartbeat.test.ts
- "A dispatch leaves the TASK's worktree clean when nothing ignores the local settings yet" → tests/mcp/heartbeat.test.ts
- "The hook wiring joins the local settings already standing in the TASK's worktree, erasing nothing, and leaves the committed settings untouched" → tests/mcp/heartbeat.test.ts
<!-- /scenarios -->

### Requirement: Each Claude Code persona file is generated from its pi persona file, with the tools line translated

Each `.claude/agents/<name>.md` SHALL be generated from `.pi/agents/<name>.md`. The
generated file SHALL keep the body byte for byte. It SHALL keep every frontmatter line
other than `tools:` byte for byte. The `tools:` line SHALL list the Claude Code name for
each name the source lists, by this mapping:

- `read` becomes `Read`.
- `write` becomes `Write`.
- `edit` becomes `Edit`.
- `grep` becomes `Grep`.
- `find` becomes `Glob`.
- `ls` becomes `Glob`.
- `bash` becomes `Bash`.
- `subagent` becomes `Agent`.
- `enqueue_task` becomes `mcp__proofspec__enqueue_task`.
- `census_in_flight` becomes `mcp__proofspec__census_in_flight`.

When two source names map to the same Claude Code name, that name SHALL appear once.
When the source lists a name the mapping does not carry, generation SHALL fail and name
it. Such a name SHALL NOT be dropped.

`.pi/agents` is the one source for every persona. The translated tools line gives each
persona the same tools in both harnesses, so a persona that is kept from writing code in
one harness is kept from it in the other.

<!-- scenarios: generated -->
- "A Claude Code name reached from two pi names appears once on the tools line" → tests/mcp/persona-generation.test.ts
- "Generation fails, naming a tool name the mapping does not carry" → tests/mcp/persona-generation.test.ts
- "Generation keeps the body and every frontmatter line other than the tools line byte for byte" → tests/mcp/persona-generation.test.ts
- "Generation lists the Claude Code name of every name on a tools line holding several names" → tests/mcp/persona-generation.test.ts
- "Generation translates each pi tool name to its own Claude Code name" → tests/mcp/persona-generation.test.ts
- "Generation writes no Claude Code persona file that drops a tool name the mapping does not carry" → tests/mcp/persona-generation.test.ts
- "Generation writes one Claude Code persona file for each pi persona file, under the same name" → tests/mcp/persona-generation.test.ts
- "The Claude Code persona files this product ships are what generation produces from its pi persona files" → tests/mcp/persona-generation.test.ts
<!-- /scenarios -->

### Requirement: A check fails when a Claude Code persona file is not what generation would produce

A check SHALL compare each `.claude/agents` file with what generation would produce from
`.pi/agents`. The check SHALL fail, naming the file, when the two differ. It SHALL also
fail, naming the file, when a `.pi/agents` file has no `.claude/agents` file, and when a
`.claude/agents` file has no `.pi/agents` file.

The check makes a copy that has fallen out of step fail loudly, instead of standing
unnoticed.

<!-- scenarios: generated -->
- "The check fails, naming the file, when a Claude Code persona file differs from what generation would produce" → tests/mcp/persona-check.test.ts
- "The check fails, naming the file, when a Claude Code persona file has no pi persona file" → tests/mcp/persona-check.test.ts
- "The check fails, naming the file, when a pi persona file has no Claude Code persona file" → tests/mcp/persona-check.test.ts
- "The check passes when every Claude Code persona file is what generation would produce" → tests/mcp/persona-check.test.ts
<!-- /scenarios -->
