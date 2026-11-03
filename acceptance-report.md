# Acceptance report: blocked-by-many

Result: PASS, all 11 steps. Setup and cleanup completed.

- Worktree: /Users/yang/Projects/proofspec/.proofspec/worktrees/blocked-by-many, HEAD 5f4cc9e. The only worktree change is `.claude/settings.json`, which was already modified before this run.
- REPO: /private/tmp/claude-501/-Users-yang-Projects-proofspec--proofspec-worktrees-blocked-by-many/c8381130-30f8-4e43-8c7b-185920d7bfb7/scratchpad/acceptance2/REPO (deleted)
- Node v24.15.0. `PROOFSPEC_TMUX_SOCKET=bbm-accept-127478153` was set for every step.
- `PS` = `node --experimental-transform-types $WT/src/cli/main.ts`. `D` = `node --experimental-transform-types --no-warnings $SCR/drive.mts`.
- State files were written with `printf`, no trailing newline.

## Setup

1. PASS. `git init -b main` in REPO; one commit (c26543b) holding `specs/demo.md`.
2. PASS. Branches `alpha`, `beta`, `gamma`, `waiter`, `old-form` all at c26543b.
3. PASS. The socket name is unique to this run. `tmux -L` reported no server for it, both before the steps and after step 11.
4. PASS. `drive.mts` is in the scratch area, outside REPO. It imports `runEnqueueTask` from `$WT/src/mcp/core.ts` and `schedule` from `$WT/src/cli/run.ts`. Its actions: `startSession` appends the TASK name to `started.log` and starts nothing, `countSessions` answers 0, `judge` answers `{kind:'resolved'}`, `notifyHuman` does nothing.

## Steps

### 1. Enqueue with a two-entry list: PASS
Commands: `D enqueue` for `alpha`, then `beta` (no `blocked`), then `waiter` with the two-entry list; `cat .proofspec/dispatch/waiter/MANIFEST`.
Observed: all three answered `ok: true`. The MANIFEST is:
`{"intentRef":"INTENT","branch":"waiter","blocked":[{"task":"alpha","reason":"r-alpha"},{"task":"beta","reason":"r-beta"}]}`
The `alpha` MANIFEST has no `blocked` field. The `waiter` call recorded no start. The `alpha` and `beta` calls recorded their own starts, as the enqueue's scheduling pass should.

### 2. An empty list is refused: PASS
Command: `D enqueue '{"task":"empty-one",...,"blocked":[]}'`.
Observed: `{"ok": false, "reason": "blocked is an empty list: leave blocked out when nothing blocks this TASK"}`. `ls -d .../dispatch/empty-one` answered No such file or directory. This call recorded no start; `started.log` stayed at 2 lines.

### 3. The old single form reads as a list of one: PASS
Commands: hand-wrote `old-form/state` (`queued`) and the single-object MANIFEST; `PS inflight --pretty`.
Observed: exit 0. `old-form` has `"blockedBy": [{"task":"alpha","reason":"r-old"}]`, `"problems": []`.

### 4. A MANIFEST with an empty list on disk is refused: PASS
Commands: hand-wrote `bad-empty` with `"blocked": []` (its `branch` was `main`, which the script does not specify); `PS inflight --pretty`; removed `bad-empty`.
Observed: exit 0. `bad-empty` has `"problems": ["the MANIFEST carries a blocked that is an empty list"]`. `alpha`, `beta`, `old-form` and `waiter` all answered with empty `problems`. Afterwards the queue holds `alpha beta old-form waiter`.

### 5. One edge per entry, and a problem per unknown name: PASS
Commands: hand-wrote `gamma` blocked by `alpha`, `ghost-one`, `ghost-two`; `PS inflight --pretty`.
Observed: exit 0.
- `waiter`: `blockedBy` is `alpha`/`r-alpha` and `beta`/`r-beta`.
- `gamma`: three `blockedBy` edges, and `problems` is `["blocked by ghost-one, which the queue does not hold", "blocked by ghost-two, which the queue does not hold"]`.

### 6. The docket names only blockers still in flight: PASS
Commands: `printf merged > alpha/state`; `PS docket`.
Observed: exit 0.
```
  alpha  merged  no phase  on alpha  in state 0s  no phase  no heartbeat  no session
  beta  queued  no phase  on beta  in state 14s  no phase  no heartbeat  no session
  gamma  queued  no phase  on gamma  in state 0s  no phase  no heartbeat  no session
  old-form  queued  no phase  on old-form  in state 10s  no phase  no heartbeat  no session
  waiter  queued  no phase  on waiter blockedBy beta (r-beta)  in state 14s  no phase  no heartbeat  no session
```

### 7. The JSON row still carries the whole list: PASS
Command: `PS docket --format json`.
Observed: exit 0. The `waiter` row has `"blocked":[{"task":"alpha","reason":"r-alpha"},{"task":"beta","reason":"r-beta"}]`.

### 8. The page names only blockers still in flight: PASS
Commands: `PS docket --serve --port 55522 &`; `curl http://127.0.0.1:55522/` (HTTP 200); stopped the server.
Observed in the `<tbody id="rows">` the server rendered:
- `alpha`, `beta`, `gamma` and `old-form` stand before the `Held` group row, each with an empty blocker cell.
- `waiter` stands after the `Held` group row, with `<span class="waiting">blocked by beta</span>`.
- `blocked by beta` is the only `waiting` mark in the rows. No row shows `alpha` or a ghost name as a blocker.
The evidence is the server-rendered HTML from curl. No browser ran the page's client script.

### 9. One blocker merged, one still in flight: held: PASS
Commands: `printf building > beta/state`; `D schedule`. Before the pass: `alpha` merged, `beta` building, `waiter` queued.
Observed: `kind: scheduled`, `started: ["gamma","old-form"]`, recorded `["gamma","old-form"]`. `waiter` was not asked to start, its state still reads `queued`, and it has no LEASE.

### 10. Both blockers merged: released: PASS
Commands: `printf merged > beta/state`; `D schedule`.
Observed: `started: ["waiter"]`, recorded `["waiter"]`, and `grep -c '^waiter$' started.log` gives 1.

### 11. A merged blocker named by a live TASK is kept: PASS
Commands: `ls -A .proofspec/dispatch`; `ls -la .proofspec/archive`.
Observed: `pruned: []` in step 10's pass. The queue holds `alpha beta gamma old-form waiter`, `beta` included. `.proofspec/archive` does not exist.

## Cleanup: done
- tmux: `kill-server` found no server for the socket (rc 1) and no socket file exists, so none was ever started.
- Docket server: stopped, port closed, `pgrep` finds nothing.
- REPO deleted.
- `drive.mts`, `started.log`, `page.html` and the other evidence files remain in the scratch area; the cleanup does not name them.

## Harness notes (not product findings)
- The first attempt at steps 1 and 2 did not run at all: zsh does not word-split `$D`, so every call exited 127 and nothing was written. I reran them through a shell function. The results above come from that rerun.
- In step 8 my first `kill` hit only the zsh subshell running the `PS` function, and the node server (PID 34499) kept answering. I confirmed by command line and cwd that it was this run's server, then killed it. Port 55522 then refused connections. No other process was touched.

## Observation for the executor (outside the script's pass conditions)
- In step 9 `gamma` was dispatched even though two of its blockers are unknown names with a recorded problem. Its only known blocker, `alpha`, had merged. This fits "held while any TASK it names is still live" and the step 6 and 8 standards, and no step tests it, so it is not a failure. A TASK blocked by a typo'd name does get started, though.
