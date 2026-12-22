# Acceptance report: `task-target-branch`

**Result: all 22 steps pass.**

- **Script:** `/Users/yang/Projects/proofspec/.proofspec/dispatch/task-target-branch/acceptance.md`
- **Worktree:** `/Users/yang/Projects/proofspec/.proofspec/worktrees/task-target-branch`, at `e09f1ae`. It was clean before and after the run.
- **Old code for step 3:** `/Users/yang/Projects/proofspec`, on `main` at `677e1d2`. I confirmed this branch is not yet merged there.

I called no MCP tool and edited nothing in the worktree or the script.

**How the run differed from the script's text**
- I ran each step's commands from a bash file that first loaded `env.sh`. I also added `echo` labels and filtered Node's `ExperimentalWarning` lines from what I read, except in step 3.
- In steps 11, 12, 13 and 20, I turned "if the grep names any file, stop" into a real exit guard. It never fired.
- In step 13, I ran `inflight` without `--pretty` and printed the census as a summary of its tasks and failures.
- After step 20, I made one extra comparison for step 18, described there.

Commit ids in the throwaway repository:

| Name | Commit |
|---|---|
| `main`, and `bDev` at first | `c6815f5` |
| `t9` at first | `f3093e6` |
| `bDev` after the step 11 merge | `5c36dc3` |
| `t9` after the step 11 merge | `de8bcae` |

## Steps

**1. Prepare the shell: PASS**
- Ran `pnpm install` ("Already up to date"), then the setup block.
- The last line printed `/private/var/folders/2m/j_0y5q4s60lftkxw1l1xhhl80000gn/T/tmp.5Ry2A77FbO/env.sh`, which is under the system's temporary directory.
- After loading the file, `$PROOFSPEC_QUEUE_ROOT$PROOFSPEC_TASK` was empty.

**2. Build the throwaway repository: PASS**
- Ran the build block, then the two `git log` commands and `git tag`.
- `bDev..t9` listed one commit, `f3093e6 earlier T9 work`. `t9..bDev` listed none. The tag list was `t9-tag`.

**3. An old MANIFEST reads as before: PASS**
- Wrote the two entries by hand, then ran `cli inflight` and `drive census` with the old and the new code.
- Printed `same`. The compared files were not empty: 255 bytes for each graph, 583 for each census.
- `old-entry` writes only `delta`. Both TASKs have `problems: []`.
- `cmp` printed nothing and exited 0.

**4. Queue one TASK with a target and one without: PASS**
- Ran the three `drive enqueue` calls. All answered `"ok": true`.
- `into-t9` MANIFEST: `{"intentRef":"INTENT","branch":"work/into-t9","target":"t9"}`
- `into-base` MANIFEST: `{"intentRef":"INTENT","branch":"work/into-base"}`, with no `target`.

**5. Each TASK is measured against its own branch: PASS**
- Ran `cli inflight --pretty` and `drive census`.
- In both, `into-t9` changed only `gamma`, `pass-t9` only `epsilon`, and `into-base` only `beta`.
- `alpha` appeared nowhere. Every `problems` list and the census `failures` list were empty.

**6. `touched` and `impact` leave out work already in `t9`: PASS**
- Ran both commands in the worktree of `into-t9`, then in `loose`.
- `into-t9`: both had `base` `f3093e6` (`t9`). `touched` listed only the `gamma` requirement, and `impact` named only `specs/gamma.md`.
- `loose`: both had `base` `c6815f5` (`bDev`), and both named `alpha`.

**7. Bad targets and mismatched blockers are refused: PASS**
- Ran the six `drive enqueue` calls. All answered `"ok": false` with no `scheduled` field:
  - `bad-missing`: `target "no-such-branch" is not a local branch of this repository`
  - `bad-tag`: `target "t9-tag" is not a local branch of this repository`
  - `bad-commit`: `target "f3093e6eff98…" is not a local branch of this repository`
  - `bad-self`: `target "t9" is the TASK's own branch: name the branch the work merges into`
  - `bad-order`: `blocker old-entry has a different target branch: it lands in bDev, and this TASK starts from t9…`
  - `bad-order-back`: `blocker into-t9 has a different target branch: it lands in t9, and this TASK starts from bDev…`
- The last line printed `unchanged`.

**8. What the blocker rule must let through: PASS**
- Ran both `drive enqueue` calls. `same-target` and `unknown-blocker` each answered `"ok": true`.
- The `same-target` MANIFEST holds `"target":"bDev"`.

**9. `settle_task` settles a `t9` TASK into `t9`: PASS**
- Ran `drive settle into-t9` before and after the merge into `t9`.
- Before: `"ok": false`, `its branch work/into-t9 has not landed in t9`, state `mergeable`.
- After: `"ok": true`, state `merged`.
- The `into-t9` worktree was gone from the listing. `bDev` was `c6815f5` both times.

**10. A merged blocker is not refused for its target: PASS**
- Ran `drive enqueue` for `after-merged`, blocked by `into-t9`. It answered `"ok": true`.
- `into-t9` was still listed in the queue.

**11. One pass settles two TASKs into two branches: PASS**
- The queued check named no file, so I ran `cli schedule`. It printed:
  ```
  merged into-base (branch landed in bDev)
  merged pass-t9 (branch landed in t9)
  pruned into-base
  pruned pass-t9
  ```
- No started TASK was named. Both state files, now in `.proofspec/archive/`, read `merged`.
- Before and after the pass, `bDev` was `5c36dc3` and `t9` was `de8bcae`.

**12. A `t9` TASK that landed only in the base branch is not settled: PASS**
- Merged `work/stray` into `bDev`, which printed `in bDev`.
- `drive settle stray`: `"ok": false`, `its branch work/stray has not landed in t9`.
- The queued check named no file. `cli schedule` printed `nothing to do`.
- The state was still `mergeable`, and the `stray` worktree still stood.

**13. A target deleted after queueing stops the tools: PASS**
- Ran both rounds, `no-tag` and `tag`. They gave the same answers:
  - The graph and the census each carried `target "t9-temp" is not a local branch of this repository` for `gone`. `old-entry` still showed `delta` in both.
  - The settle answered `"ok": false` and named `t9-temp`.
  - The queued check named no file. `cli schedule` printed `nothing to do`, and the state stayed `mergeable`.
  - `touched` and `impact` both printed `TASK gone: target "t9-temp" is not a local branch of this repository; name a revision with --since`, then `exit 2`.

**14. An unreadable `target` never reads as no target: PASS**
- Ran the loop with `""` and `5`. Both gave the same answers:
  - The graph and the census carried `the MANIFEST carries a target that is not a non-empty string` for `gone`. `old-entry` still showed `delta`.
  - The settle answered `"ok": false`, and the state stayed `mergeable`.
  - `touched` and `impact` both printed `exit 2`.

**15. TASKs with different targets still relate: PASS**
- Queued `shares-delta` (`"ok": true`) and ran `cli inflight --pretty`.
- The relationships held one for capability `delta`, with tasks `old-entry` and `shares-delta`.

**16. A blocker whose MANIFEST cannot be read is refused: PASS**
- Ran `drive enqueue` for `behind-gone` with and without a target.
- Both answered `"ok": false`, `blocker gone has a MANIFEST that cannot be read, so its target is not known: …`, with no `scheduled` field.
- The last line printed `unchanged`.

**17. A broken settings file stops only the comparison that needs it: PASS**
- `needs-name`: `"ok": false`, `the settings file …/repo/.proofspec/config.json is not valid JSON…`. `ls` found no entry.
- `no-names`: `"ok": true`, with `scheduled.kind` `cannot-run` and a reason naming the same file.
- The last line printed `restored`.

**18. A TASK branch with no commits of its own: PASS**
- Ran `touched` and `impact` in both worktrees, with the two remote refs in place.
- `fresh-t9`: both had `base` `de8bcae` (`t9`). `requirements`, `changed` and `unmapped` were all empty.
- `fresh-base`: both had `base` `c6815f5` (`main`), and both named `beta`. They also named the other work merged into `bDev` since `main`.
- Both remote refs were removed at the end.
- Extra check for "as they do today": with `origin/bDev` briefly put back, the code on `main` and this branch gave byte-identical `touched` and `impact` output for `fresh-base`.

**19. Two queue entries name one branch: PASS**
- With different targets, `touched` and `impact` both printed `the queue gives branch work/twin-a to TASKs with different targets: twin-a (t9), twin-b (bDev); name a revision with --since`, then `exit 2`.
- With the same target, both ran with `base` `de8bcae` (`t9`), and both named `gamma`.

**20. A queued TASK waits while its target branch is gone: PASS**
- First queued check: no file named.
- First `drive pass`: `started goes` and `waiting waits (no local branch is named t9-late, its target)`. The `started` file held only `goes`. `waits` was still `queued`, and its entry held only `MANIFEST` and `state`.
- Second `drive pass`, with the branch back: `started waits`. The `started` file held only `waits`, and its entry now held a `LEASE`.
- Last queued check: no file named.

**21. The repo's own checks: PASS**
- `pnpm test`: exit 0, 99 files and 771 tests passed.
- `pnpm typecheck`: exit 0.
- `pnpm spec:check`: exit 0. It printed two notes, for the terms BASE_BRANCH and MANIFEST, about a term spelled in its everyday form in a definition.

**22. Clean up: PASS**
- `tmux -L proofspec-acceptance-target-branch list-sessions` reported `error connecting to … (No such file or directory)` and exited 1. There was no server, so no executor session had started.
- After `rm -rf "$A"`, `ls -d "$A"` reported `No such file or directory`.
