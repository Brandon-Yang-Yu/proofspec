// Capability: cli

import { execFile } from 'node:child_process'
import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { exitCodeOf, impact, schedule, touched } from '../../src/cli/index.ts'
import type { ImpactReport, Outcome, SchedulePlan, TouchedSummary } from '../../src/cli/index.ts'
import { runCensusInFlight } from '../../src/handoff/extension.ts'
import { runSettleTask } from '../../src/progress/extension.ts'
import { CAPABILITY, cleanupRepos, makeGitRepo, specFile, testFile, TEST_PATH } from './support.ts'
import type { GitRepo } from './support.ts'

const execFileAsync = promisify(execFile)

// Every settle and scheduling pass in this suite targets this throwaway socket — the
// reaper's kill included — so nothing here can ever reach a real session on the production
// socket. Set once for the whole file and never deleted in the per-test cleanup: the reaper
// reads it at spawn time (the same convention tests/progress/settle.test.ts keeps).
const SOCKET = 'proofspec-base-branch-test'
process.env.PROOFSPEC_TMUX_SOCKET = SOCKET

afterEach(cleanupRepos)
afterEach(async () => {
  await execFileAsync('tmux', ['-L', SOCKET, 'kill-server']).catch(() => {})
})

const FIRST = 'A first behavior'
const SECOND = 'A second behavior'
const GRAPH = 'graph.json'

/** A repo under git whose test and capability file agree, the shape tests/cli/touched.test.ts builds. */
function inSync(): Readonly<Record<string, string>> {
  return {
    [`specs/${CAPABILITY}.md`]: specFile({ recorded: [FIRST, SECOND] }),
    [TEST_PATH]: testFile([FIRST, SECOND]),
  }
}

/** The fixture's test file with one line inside the first proof's body rewritten. */
function bodyEdited(): string {
  return testFile([FIRST, SECOND]).replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)')
}

/** A capability file holding two named requirements, each with its own description. */
function twoRequirementSpec(first: string, second: string): string {
  return [
    '# cli',
    '',
    '### Requirement: A first requirement',
    '',
    first,
    '',
    '### Requirement: A second requirement',
    '',
    second,
    '',
  ].join('\n')
}

/** Writes a queue entry for a TASK carrying no `blocked` — built on the BASE_BRANCH, whatever
 *  that branch is called in this repo. */
async function queueTask(repo: GitRepo, task: string, state: string): Promise<void> {
  const manifest = { intentRef: 'docs/x.md', branch: `work/${task}` }
  await repo.write(`.proofspec/dispatch/${task}/MANIFEST`, JSON.stringify(manifest))
  await repo.write(`.proofspec/dispatch/${task}/state`, state)
}

function summaryOf(outcome: Outcome): TouchedSummary {
  if (outcome.kind !== 'touched') throw new Error(`expected a touched report, got ${outcome.kind}`)
  if (outcome.report.kind !== 'summary') throw new Error(`expected the work list, got ${outcome.report.kind}`)
  return outcome.report
}

function planOf(outcome: Outcome): SchedulePlan {
  if (outcome.kind !== 'scheduled') throw new Error(`expected a scheduled report, got ${outcome.kind}`)
  return outcome.report
}

function impactOf(outcome: Outcome): ImpactReport {
  if (outcome.kind !== 'impact') throw new Error(`expected an impact report, got ${outcome.kind}`)
  return outcome.report
}

/** Every changed file an impact answer names, whether or not the graph knew a function in it. */
function filesOn(report: ImpactReport): readonly string[] {
  return [...report.changed.map(node => node.fn.file), ...report.unmapped].sort()
}

function impactIn(cwd: string): Promise<Outcome> {
  return impact({ cwd, graph: GRAPH })
}

function expectCannotRun(outcome: Outcome): void {
  expect(outcome.kind).toBe('cannot-run')
  expect(exitCodeOf(outcome)).toBe(2)
}

/** The in-sync repo plus what impact needs: a graph holding no function, so every changed file
 *  is named as itself, and an ignored queue, so no queue file is ever one of them. */
function sourceFiles(): Readonly<Record<string, string>> {
  return {
    ...inSync(),
    '.gitignore': '.proofspec/\n',
    [GRAPH]: JSON.stringify({ nodes: [], calls: [] }),
  }
}

/** Commits one new file on a branch and answers the commit, leaving main checked out. */
async function commitFile(repo: GitRepo, options: { readonly on: string; readonly path: string }): Promise<string> {
  await repo.git(['checkout', options.on])
  await repo.write(options.path, `// ${options.path}\n`)
  await repo.git(['add', options.path])
  await repo.git(['commit', '-m', `add ${options.path}`])
  const commit = await repo.git(['rev-parse', 'HEAD'])
  await repo.git(['checkout', 'main'])
  return commit
}

/** Writes a queue entry whose MANIFEST is exactly the text given, readable or not. */
async function writeEntry(repo: GitRepo, task: string, manifest: string): Promise<void> {
  await repo.write(`.proofspec/dispatch/${task}/MANIFEST`, manifest)
  await repo.write(`.proofspec/dispatch/${task}/state`, 'mergeable')
}

function manifestOf(fields: { readonly branch: string; readonly target?: string }): string {
  return JSON.stringify({ intentRef: 'docs/x.md', ...fields })
}

/** Checks a branch out in a worktree under `.proofspec/worktrees` and answers where it stands. */
async function addWorktree(repo: GitRepo, name: string, branch: string): Promise<string> {
  const path = join(repo.root, '.proofspec', 'worktrees', name)
  await repo.git(['worktree', 'add', path, branch])
  return path
}

/** Written as a ref because `git tag` asks for a message where a machine signs its tags. */
async function tagAt(repo: GitRepo, name: string, rev: string): Promise<void> {
  await repo.git(['update-ref', `refs/tags/${name}`, rev])
}

type AimedRepo = {
  readonly repo: GitRepo
  /** Where main stands, and so where a fallback to the BASE_BRANCH would measure from. */
  readonly mainAt: string
  /** Where `work/aimed` left `release`. */
  readonly cutAt: string
}

/** A repo whose branch `work/aimed` adds src/own.ts to what `release` held at the cut:
 *  src/held.ts, which main lacks. `release` has gained src/gained.ts since. No queue entry
 *  is written, so each test says who names the branch. */
async function aimedRepo(): Promise<AimedRepo> {
  const repo = await makeGitRepo(sourceFiles())
  const mainAt = await repo.git(['rev-parse', 'main'])
  await repo.git(['branch', 'release'])
  const cutAt = await commitFile(repo, { on: 'release', path: 'src/held.ts' })
  await repo.git(['branch', 'work/aimed', 'release'])
  await commitFile(repo, { on: 'work/aimed', path: 'src/own.ts' })
  await commitFile(repo, { on: 'release', path: 'src/gained.ts' })
  return { repo, mainAt, cutAt }
}

function hasSession(task: string): Promise<boolean> {
  return execFileAsync('tmux', ['-L', SOCKET, 'has-session', '-t', task]).then(
    () => true,
    () => false,
  )
}

/** Waits until no session with the TASK's name stands, answering false if one still does
 *  after the deadline — a few times the reaper's two-second delay. */
async function sessionGoneWithin(task: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (!(await hasSession(task))) return true
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return !(await hasSession(task))
}

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: The diff base touched measures from is the branch the settings file names
// GIVEN a repo with a branch named main and a development branch the work is built on, a settings
//      file at the queue root whose baseBranch names that development branch, and a branch cut
//      from it, which no queue entry names, that has committed a change
// WHEN the touched command runs
// THEN the change is counted, measured from where the branch left the named branch
it('measures the diff from the branch the settings file names', async () => {
  const repo = await makeGitRepo(inSync())
  const development = 'bDev'
  await repo.git(['checkout', '-b', development])
  await repo.git(['checkout', '-b', 'work'])
  await repo.write(TEST_PATH, bodyEdited())
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'edit a proof'])
  // The repo's own release flow already carried the change into main, so a tool measuring
  // from main answers nothing over it — only measuring from the named branch counts it.
  await repo.git(['checkout', 'main'])
  await repo.git(['merge', 'work'])
  await repo.git(['checkout', 'work'])
  const leftAt = await repo.git(['rev-parse', development])
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: development }))

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(summary.base).toBe(leftAt)
  expect(summary.requirements.map(one => one.scenarios)).toEqual([1])
})

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: The census measures each TASK against the branch the settings file names
// GIVEN a queue holding an in-flight TASK whose MANIFEST records no `blocked` and no `target`,
//      and a settings file at the queue root whose baseBranch names a branch other than main
// WHEN the census computes what each in-flight TASK is measured against
// THEN that TASK is measured against the named branch
it('measures the census against the branch the settings file names', async () => {
  const repo = await makeGitRepo({
    'specs/cli.md': twoRequirementSpec('The first original description.', 'The second original description.'),
  })
  const development = 'bDev'
  await repo.git(['checkout', '-b', development])
  await repo.write('specs/cli.md', twoRequirementSpec('The first description as the development branch rewrote it.', 'The second original description.'))
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'development branch rewrites the first'])
  await repo.git(['checkout', '-b', 'work/censused'])
  await repo.write('specs/cli.md', twoRequirementSpec('The first description as the development branch rewrote it.', 'The second description as the TASK rewrote it.'))
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'the TASK rewrites the second'])
  await repo.git(['checkout', 'main'])
  await queueTask(repo, 'censused', 'mergeable')
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: development }))

  const result = await runCensusInFlight(repo.root)

  expect(result).toEqual({
    ok: true,
    census: {
      tasks: [
        {
          task: 'censused',
          branch: 'work/censused',
          capabilities: [
            {
              capability: 'cli',
              requirements: [
                {
                  kind: 'reworded',
                  requirement: 'A second requirement',
                  before: 'The second original description.',
                  after: 'The second description as the TASK rewrote it.',
                },
              ],
              terms: [],
            },
          ],
        },
      ],
      failures: [],
    },
  })
})

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: A scheduling pass settles a mergeable TASK whose branch landed in the branch the settings file names
// GIVEN a settings file at the queue root whose baseBranch names a development branch, and a
//      mergeable TASK that names no `target`, whose branch is an ancestor of that branch and not
//      of the branch named main
// WHEN a scheduling pass runs
// THEN the TASK is settled — its state rewritten to merged, its worktree and session torn down
it('settles through a scheduling pass against the branch the settings file names', async () => {
  const repo = await makeGitRepo({
    'specs/cli.md': twoRequirementSpec('The first original description.', 'The second original description.'),
  })
  const development = 'bDev'
  await repo.git(['checkout', '-b', development])
  await repo.git(['checkout', '-b', 'work/passed'])
  await repo.write('specs/cli.md', twoRequirementSpec('The first original description.', 'The description the TASK rewrote.'))
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'the TASK edits'])
  await repo.git(['checkout', development])
  await repo.git(['merge', 'work/passed'])
  await repo.git(['checkout', 'main'])
  await queueTask(repo, 'passed', 'mergeable')
  await repo.git(['worktree', 'add', join(repo.root, '.proofspec', 'worktrees', 'passed'), 'work/passed'])
  await execFileAsync('tmux', ['-L', SOCKET, 'new-session', '-d', '-s', 'passed', 'sleep', '60'])
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: development }))

  const outcome = await schedule({ cwd: repo.root })

  expect(planOf(outcome).merged).toEqual([{ task: 'passed', landedIn: development }])
  await expect(readFile(join(repo.root, '.proofspec', 'archive', 'passed', 'state'), 'utf8')).resolves.toBe('merged')
  await expect(stat(join(repo.root, '.proofspec', 'worktrees', 'passed'))).rejects.toThrow()
  await expect(sessionGoneWithin('passed', 5000)).resolves.toBe(true)
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: settle_task settles a TASK whose branch landed in the branch the settings file names
// GIVEN a settings file at the queue root whose baseBranch names a development branch, and a
//      mergeable TASK that names no `target`, whose branch is an ancestor of that branch and not
//      of the branch named main, with a worktree standing and a session live
// WHEN settle_task runs
// THEN the settle is performed — the state rewritten to merged, the worktree removed, the session killed
it('settles through settle_task against the branch the settings file names', async () => {
  const repo = await makeGitRepo({
    'specs/cli.md': twoRequirementSpec('The first original description.', 'The second original description.'),
  })
  const development = 'bDev'
  await repo.git(['checkout', '-b', development])
  await repo.git(['checkout', '-b', 'work/handed'])
  await repo.write('specs/cli.md', twoRequirementSpec('The first original description.', 'The description the TASK rewrote.'))
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'the TASK edits'])
  await repo.git(['checkout', development])
  await repo.git(['merge', 'work/handed'])
  await repo.git(['checkout', 'main'])
  await queueTask(repo, 'handed', 'mergeable')
  await repo.git(['worktree', 'add', join(repo.root, '.proofspec', 'worktrees', 'handed'), 'work/handed'])
  await execFileAsync('tmux', ['-L', SOCKET, 'new-session', '-d', '-s', 'handed', 'sleep', '60'])
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: development }))

  const result = await runSettleTask({ queueRoot: repo.root, task: 'handed' })

  expect(result).toEqual({ ok: true, task: 'handed' })
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'handed', 'state'), 'utf8')).resolves.toBe('merged')
  await expect(stat(join(repo.root, '.proofspec', 'worktrees', 'handed'))).rejects.toThrow()
  await expect(sessionGoneWithin('handed', 5000)).resolves.toBe(true)
}, 60000)

/** Drives each of the five places that ask git about the base branch — touched, impact, the
 *  census, settle_task, a scheduling pass — through one repo whose work is built on main, asserting
 *  every one of them measures against main. `files` are the repo's starting files, so one
 *  call stands with no settings file at all and another with one holding no baseBranch. */
async function everyPlaceMeasuresAgainstMain(files: Readonly<Record<string, string>>): Promise<void> {
  const repo = await makeGitRepo(files)
  const mainAt = await repo.git(['rev-parse', 'main'])
  await repo.git(['checkout', '-b', 'work/diffed'])
  await repo.write(TEST_PATH, bodyEdited())
  await repo.write('specs/cli.md', twoRequirementSpec('The description the TASK rewrote.', 'The second original description.'))
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'the TASK edits'])
  await repo.git(['checkout', 'main'])
  await repo.git(['checkout', '-b', 'work/settled-by-tool'])
  await repo.write('a.txt', 'a\nchanged by the TASK\n')
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'the other TASK edits'])
  await repo.git(['checkout', 'main'])
  await queueTask(repo, 'diffed', 'mergeable')
  await queueTask(repo, 'settled-by-tool', 'mergeable')

  // The diff base: standing on the branch, its committed proof edit is counted, measured
  // from where the branch left main.
  await repo.git(['checkout', 'work/diffed'])
  const summary = summaryOf(await touched({ cwd: repo.root }))
  const reached = impactOf(await impactIn(repo.root))
  await repo.git(['checkout', 'main'])
  expect(summary.requirements.map(one => one.scenarios)).toEqual([1])
  expect(reached.base).toBe(mainAt)
  expect(filesOn(reached)).toEqual(['specs/cli.md'])

  // Each place below runs standing on a branch whose answer differs from main's, so a default
  // of whatever is checked out — rather than main — fails it.
  // The census: the TASK's own spec rewrite is answered, measured against main — standing on
  // the TASK's own branch, where measuring from HEAD would find nothing rewritten.
  await repo.git(['checkout', '-b', 'standing-census', 'work/diffed'])
  const census = await runCensusInFlight(repo.root)
  await repo.git(['checkout', 'main'])
  expect(census).toEqual({
    ok: true,
    census: {
      tasks: [
        {
          task: 'diffed',
          branch: 'work/diffed',
          capabilities: [
            {
              capability: 'cli',
              requirements: [
                {
                  kind: 'reworded',
                  requirement: 'A first requirement',
                  before: 'The first original description.',
                  after: 'The description the TASK rewrote.',
                },
              ],
              terms: [],
            },
          ],
        },
      ],
      failures: [],
    },
  })

  // settle_task: a mergeable TASK whose branch landed in main is settled — standing on main as
  // it was before the landing, where the branch has not landed.
  const beforeSettleLanded = (await repo.git(['rev-parse', 'main'])).trim()
  await repo.git(['merge', 'work/settled-by-tool'])
  await repo.git(['checkout', '-b', 'standing-settle', beforeSettleLanded])
  await expect(runSettleTask({ queueRoot: repo.root, task: 'settled-by-tool' })).resolves.toEqual({ ok: true, task: 'settled-by-tool' })
  await repo.git(['checkout', 'main'])
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'settled-by-tool', 'state'), 'utf8')).resolves.toBe('merged')

  // The scheduling pass: it settles the mergeable TASK whose branch landed in main — standing
  // on main as it was before the landing.
  const beforePassLanded = (await repo.git(['rev-parse', 'main'])).trim()
  await repo.git(['merge', 'work/diffed'])
  await repo.git(['checkout', '-b', 'standing-pass', beforePassLanded])
  const outcome = await schedule({ cwd: repo.root })
  expect(planOf(outcome).merged).toEqual([{ task: 'diffed', landedIn: 'main' }])
}

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: Naming no branch, every place takes main
// GIVEN a repo whose settings file names no baseBranch — no file at all, and then a file holding
//      no baseBranch — and whose work is built on a branch named main
// WHEN each of the five places asks git about the base branch
// THEN every one of them measures against main
it('takes main in every place when no baseBranch is named', async () => {
  const files = {
    ...sourceFiles(),
    'specs/cli.md': twoRequirementSpec('The first original description.', 'The second original description.'),
    'a.txt': 'a',
  }
  await everyPlaceMeasuresAgainstMain(files)
  await everyPlaceMeasuresAgainstMain({ ...files, '.proofspec/config.json': '{}' })
}, 60000)

/** A repo whose BASE_BRANCH is `bDev`, holding three TASKs that target `release`, each cut from
 *  it after it gained work `bDev` lacks. `measured` has changed a proof, a source file and a
 *  requirement and has not landed; `handed` and `passed` have landed in `release` alone. */
async function targetedQueue(): Promise<{ readonly repo: GitRepo; readonly cutAt: string }> {
  const repo = await makeGitRepo({
    ...sourceFiles(),
    'specs/cli.md': twoRequirementSpec('The first original description.', 'The second original description.'),
  })
  await repo.git(['branch', 'bDev'])
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'bDev' }))

  await repo.git(['checkout', '-b', 'release'])
  await repo.write(TEST_PATH, bodyEdited())
  await repo.write('src/held.ts', '// held\n')
  await repo.write('specs/cli.md', twoRequirementSpec('The description the target rewrote.', 'The second original description.'))
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'the target gains work'])
  const cutAt = await repo.git(['rev-parse', 'HEAD'])

  await repo.git(['checkout', '-b', 'work/measured'])
  // The first proof's body no longer reads as it did, so this rewrites the second's alone.
  await repo.write(TEST_PATH, bodyEdited().replace('  expect(true).toBe(true)', '  expect(2 + 2).toBe(4)'))
  await repo.write('src/own.ts', '// own\n')
  await repo.write('specs/cli.md', twoRequirementSpec('The description the target rewrote.', 'The description the TASK rewrote.'))
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'the TASK edits'])
  await repo.git(['checkout', 'main'])

  for (const task of ['handed', 'passed']) {
    await repo.git(['branch', `work/${task}`, cutAt])
    await commitFile(repo, { on: `work/${task}`, path: `src/${task}.ts` })
    await repo.git(['checkout', 'release'])
    await repo.git(['merge', `work/${task}`])
    await repo.git(['checkout', 'main'])
  }
  for (const task of ['measured', 'handed', 'passed']) {
    await writeEntry(repo, task, manifestOf({ branch: `work/${task}`, target: 'release' }))
  }
  return { repo, cutAt }
}

/** What each of the five places answers over `targetedQueue`, gathered before anything is
 *  asserted so a failure shows every place that is wrong and not only the first. */
async function askEveryPlace(repo: GitRepo) {
  await repo.git(['checkout', 'work/measured'])
  const summary = summaryOf(await touched({ cwd: repo.root }))
  const reached = impactOf(await impactIn(repo.root))
  await repo.git(['checkout', 'main'])

  const census = await runCensusInFlight(repo.root)
  if (!census.ok) throw new Error(census.reason)
  const measured = census.census.tasks.find(one => one.task === 'measured')

  // Before the pass, which would otherwise settle `handed` itself.
  const unlanded = await runSettleTask({ queueRoot: repo.root, task: 'measured' })
  const landed = await runSettleTask({ queueRoot: repo.root, task: 'handed' })
  // A judge is given because a pass that wrongly leaves `passed` in flight finds it related to
  // `measured`, and would refuse to run rather than answer the wrong list.
  const plan = planOf(await schedule({ cwd: repo.root, schedule: { judge: async () => ({ kind: 'resolved' }) } }))

  return {
    touched: { base: summary.base, scenarios: summary.requirements.map(one => one.scenarios) },
    impact: { base: reached.base, files: filesOn(reached) },
    census: measured?.capabilities.flatMap(one => one.requirements.map(changed => changed.requirement)),
    settleTask: { measured: unlanded.ok, handed: landed.ok },
    pass: plan.merged,
  }
}

/** The answers over `targetedQueue` when every place asks about the branch `release`. */
function answersByTarget(cutAt: string) {
  return {
    touched: { base: cutAt, scenarios: [1] },
    impact: { base: cutAt, files: ['specs/cli.md', 'src/own.ts'] },
    census: ['A second requirement'],
    settleTask: { measured: false, handed: true },
    pass: [{ task: 'passed', landedIn: 'release' }],
  }
}

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: Every place asks about the branch a TASK's `target` names
// GIVEN a settings file naming the BASE_BRANCH, and TASKs whose `target` names another branch, cut
//       from that branch after it had gained work the BASE_BRANCH does not hold
// WHEN touched, impact, the census, a scheduling pass, and settle_task each ask git about such a TASK
// THEN touched, impact, and the census leave out the work already in that target, and the pass and
//      settle_task each settle a TASK that has landed in that target alone
it('asks about the branch a target names in every place', async () => {
  const { repo, cutAt } = await targetedQueue()

  expect(await askEveryPlace(repo)).toEqual(answersByTarget(cutAt))
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: Every place reads the branch when a tag shares the TARGET_BRANCH's name
// GIVEN TASKs whose `target` names a local branch, and a tag of the same name on another commit
// WHEN touched, impact, the census, a scheduling pass, and settle_task each ask git about such a TASK
// THEN every one of them answers by the branch, and none by the tag
it('reads the branch and not a tag of the same name in every place', async () => {
  const { repo, cutAt } = await targetedQueue()
  // On the unlanded TASK's own tip, so a place that took the tag would find nothing changed,
  // call that TASK landed, and call the two that did land unlanded.
  await tagAt(repo, 'release', 'work/measured')

  expect(await askEveryPlace(repo)).toEqual(answersByTarget(cutAt))
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: The diff base impact measures from is the branch the settings file names
// GIVEN a repo with a branch named main and a development branch the work is built on, a settings
//       file at the queue root whose baseBranch names that development branch, and a branch cut from
//       it, which no queue entry names, that has committed a change to a source file
// WHEN the impact command runs with no `--since`
// THEN the change is on the answer, measured from where the branch left the named branch
it('measures impact from the branch the settings file names', async () => {
  const repo = await makeGitRepo(sourceFiles())
  const development = 'bDev'
  await repo.git(['branch', development])
  const leftAt = await commitFile(repo, { on: development, path: 'src/development.ts' })
  await repo.git(['branch', 'work', development])
  await commitFile(repo, { on: 'work', path: 'src/own.ts' })
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: development }))
  await repo.git(['checkout', 'work'])

  const report = impactOf(await impactIn(repo.root))

  expect(report.base).toBe(leftAt)
  expect(filesOn(report)).toEqual(['src/own.ts'])
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: On a TASK's branch impact measures from where it left the TASK's TARGET_BRANCH
// GIVEN a TASK whose `target` names a branch with source changes the BASE_BRANCH does not hold, and
//       whose branch, cut from there, changed another source file, with the target having gained more
//       source changes since, and the TASK's branch checked out, in turn, in the TASK's own worktree
//       and in the main checkout
// WHEN the impact command runs there with no `--since`
// THEN the TASK's own change is on the answer, and no work of its TARGET_BRANCH is, neither what it
//      held before the cut nor what it gained after
it('measures impact on a TASK branch from where it left its target', async () => {
  const { repo, cutAt } = await aimedRepo()
  await writeEntry(repo, 'aimed', manifestOf({ branch: 'work/aimed', target: 'release' }))

  const worktree = await addWorktree(repo, 'aimed', 'work/aimed')
  const inWorktree = impactOf(await impactIn(worktree))
  await repo.git(['worktree', 'remove', worktree])
  await repo.git(['checkout', 'work/aimed'])
  const inMainCheckout = impactOf(await impactIn(repo.root))
  // The entry is found by its MANIFEST alone, whatever its state word says and with none at all.
  await repo.write('.proofspec/dispatch/aimed/state', 'merged')
  const onceMerged = impactOf(await impactIn(repo.root))
  await rm(join(repo.root, '.proofspec/dispatch/aimed/state'))
  const withNoState = impactOf(await impactIn(repo.root))

  for (const report of [inWorktree, inMainCheckout, onceMerged, withNoState]) {
    expect(report.base).toBe(cutAt)
    expect(filesOn(report)).toEqual(['src/own.ts'])
  }
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: On a branch no queue entry names impact measures from the BASE_BRANCH
// GIVEN a queue holding a TASK whose `target` names another branch, and a branch no queue entry names,
//       cut from that target, checked out in turn in the main checkout and in a worktree under
//       `.proofspec/worktrees` whose name the queue does not hold
// WHEN the impact command runs there with no `--since`
// THEN it measures from where the branch left the BASE_BRANCH, so the work already in that other
//      branch is on the answer
it('measures impact on a branch no entry names from the base branch', async () => {
  const { repo, mainAt } = await aimedRepo()
  await repo.git(['branch', 'work/other', 'release'])
  await writeEntry(repo, 'other', manifestOf({ branch: 'work/other', target: 'release' }))

  const worktree = await addWorktree(repo, 'unqueued', 'work/aimed')
  const inWorktree = impactOf(await impactIn(worktree))
  await repo.git(['worktree', 'remove', worktree])
  await repo.git(['checkout', 'work/aimed'])
  const inMainCheckout = impactOf(await impactIn(repo.root))

  for (const report of [inWorktree, inMainCheckout]) {
    expect(report.base).toBe(mainAt)
    expect(filesOn(report)).toEqual(['src/held.ts', 'src/own.ts'])
  }
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: On a TASK branch with no commits of its own impact never counts unpublished work in its TARGET_BRANCH
// GIVEN a TASK whose `target` names a branch other than the BASE_BRANCH, that branch ahead of its
//       published tip, and the TASK's branch just cut from it with no commits of its own
// WHEN the impact command runs on the TASK's branch with no `--since`
// THEN it measures from where the branch left its TARGET_BRANCH, and names no changed file
it('names no changed file on a TASK branch just cut from an unpublished target', async () => {
  const repo = await makeGitRepo(sourceFiles())
  await repo.git(['branch', 'release'])
  const published = await commitFile(repo, { on: 'release', path: 'src/published.ts' })
  await repo.git(['update-ref', 'refs/remotes/origin/release', published])
  // The BASE_BRANCH is published too, as in any clone: measuring from its published tip, the
  // way every other branch with no commits does, would name the target's work.
  await repo.git(['update-ref', 'refs/remotes/origin/main', 'main'])
  const cutAt = await commitFile(repo, { on: 'release', path: 'src/unpublished.ts' })
  await repo.git(['branch', 'work/fresh', 'release'])
  await writeEntry(repo, 'fresh', manifestOf({ branch: 'work/fresh', target: 'release' }))
  await repo.git(['checkout', 'work/fresh'])

  const report = impactOf(await impactIn(repo.root))

  expect(report.base).toBe(cutAt)
  expect(filesOn(report)).toEqual([])

  // The branch named main is a target like any other where the settings file names another base.
  await repo.git(['branch', 'trunk', 'main'])
  await repo.git(['update-ref', 'refs/remotes/origin/trunk', 'trunk'])
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'trunk' }))
  const unpublished = await commitFile(repo, { on: 'main', path: 'src/onto-main.ts' })
  await repo.git(['branch', 'work/onto-main', 'main'])
  await writeEntry(repo, 'onto-main', manifestOf({ branch: 'work/onto-main', target: 'main' }))
  await repo.git(['checkout', 'work/onto-main'])

  const ontoMain = impactOf(await impactIn(repo.root))

  expect(ontoMain.base).toBe(unpublished)
  expect(filesOn(ontoMain)).toEqual([])
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: On any other branch with no commits of its own impact measures from the BASE_BRANCH's published tip
// GIVEN a BASE_BRANCH ahead of its published tip, and a checkout standing, in turn, on the BASE_BRANCH,
//       on a new branch of a TASK that names no `target`, on a new branch of a TASK whose `target`
//       names the BASE_BRANCH, and on a new branch no queue entry names
// WHEN the impact command runs with no `--since`
// THEN each run measures from where the branch left the published tip, so the unpublished work is on
//      the answer
it('measures impact from the published tip on any other branch with no commits', async () => {
  const repo = await makeGitRepo(sourceFiles())
  const published = await repo.git(['rev-parse', 'main'])
  await repo.git(['update-ref', 'refs/remotes/origin/main', published])
  await commitFile(repo, { on: 'main', path: 'src/unpublished.ts' })
  for (const branch of ['work/untargeted', 'work/targets-main', 'unqueued']) await repo.git(['branch', branch])
  await writeEntry(repo, 'untargeted', manifestOf({ branch: 'work/untargeted' }))
  await writeEntry(repo, 'targets-main', manifestOf({ branch: 'work/targets-main', target: 'main' }))

  for (const branch of ['main', 'work/untargeted', 'work/targets-main', 'unqueued']) {
    await repo.git(['checkout', branch])
    const report = impactOf(await impactIn(repo.root))
    expect(report.base, branch).toBe(published)
    expect(filesOn(report), branch).toEqual(['src/unpublished.ts'])
  }
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: A TARGET_BRANCH that does not exist is a cannot-run for impact
// GIVEN a TASK whose `target` names a branch that has been deleted, once with no tag of that name and
//       once with one, and whose branch is checked out
// WHEN the impact command runs with no `--since`
// THEN it exits the cannot-run code, and gives no answer measured from the BASE_BRANCH
it('cannot run impact when the target does not exist', async () => {
  const { repo, cutAt } = await aimedRepo()
  await writeEntry(repo, 'aimed', manifestOf({ branch: 'work/aimed', target: 'release' }))
  await repo.git(['branch', '-D', 'release'])
  await repo.git(['checkout', 'work/aimed'])

  expectCannotRun(await impactIn(repo.root))

  await tagAt(repo, 'release', cutAt)
  expectCannotRun(await impactIn(repo.root))
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: A TASK that names no `target` is a cannot-run for impact when the BASE_BRANCH does not exist
// GIVEN a settings file whose baseBranch names a branch the repository does not have, and the
//       checked-out branch of a TASK that names no `target`, cut from the branch named main
// WHEN the impact command runs with no `--since`
// THEN it exits the cannot-run code, and gives no answer measured from another branch
it('cannot run impact for an untargeted TASK when the base branch does not exist', async () => {
  const repo = await makeGitRepo(sourceFiles())
  await repo.git(['branch', 'work/untargeted'])
  await commitFile(repo, { on: 'work/untargeted', path: 'src/own.ts' })
  await writeEntry(repo, 'untargeted', manifestOf({ branch: 'work/untargeted' }))
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'missing' }))
  await repo.git(['checkout', 'work/untargeted'])

  expectCannotRun(await impactIn(repo.root))
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: A TASK's own worktree whose MANIFEST cannot be read is a cannot-run for impact
// GIVEN a TASK's own worktree under `.proofspec/worktrees`, and a queue entry for the TASK that holds,
//       in turn, no MANIFEST, a MANIFEST that is not valid JSON, and one whose `target` is not a
//       non-empty string
// WHEN the impact command runs in that worktree with no `--since`
// THEN it exits the cannot-run code, and gives no answer measured from the BASE_BRANCH
it('cannot run impact in a TASK worktree whose MANIFEST cannot be read', async () => {
  const { repo } = await aimedRepo()
  // The branch says nothing of the TASK's name, so only the worktree's own path tells whose it is.
  const worktree = await addWorktree(repo, 'parser', 'work/aimed')

  // The entry stands, with a state word and no MANIFEST.
  await repo.write('.proofspec/dispatch/parser/state', 'mergeable')
  expectCannotRun(await impactIn(worktree))

  const unreadable = [
    '{ not json',
    manifestOf({ branch: 'work/aimed', target: '' }),
    JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/aimed', target: 7 }),
  ]
  for (const manifest of unreadable) {
    await writeEntry(repo, 'parser', manifest)
    expectCannotRun(await impactIn(worktree))
  }
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: Another TASK's unreadable MANIFEST does not stop impact
// GIVEN a TASK with a readable MANIFEST whose `target` names a branch other than the BASE_BRANCH, and
//       another queue entry whose MANIFEST cannot be read
// WHEN the impact command runs in the first TASK's worktree with no `--since`
// THEN it answers, measured from where the branch left the first TASK's TARGET_BRANCH
it('answers impact past the unreadable MANIFEST of another TASK', async () => {
  const { repo, cutAt } = await aimedRepo()
  await writeEntry(repo, 'aimed', manifestOf({ branch: 'work/aimed', target: 'release' }))
  await writeEntry(repo, 'broken', '{ not json')
  const worktree = await addWorktree(repo, 'aimed', 'work/aimed')

  const report = impactOf(await impactIn(worktree))

  expect(report.base).toBe(cutAt)
  expect(filesOn(report)).toEqual(['src/own.ts'])
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: Two queue entries naming the checked-out branch with different TARGET_BRANCHes are a cannot-run for impact
// GIVEN two queue entries whose MANIFESTs name the checked-out branch, and whose TARGET_BRANCHes
//       differ
// WHEN the impact command runs with no `--since`
// THEN it exits the cannot-run code with a reason naming both TASKs
it('cannot run impact when two entries give the branch different targets', async () => {
  const { repo } = await aimedRepo()
  await repo.git(['branch', 'hotfix', 'release'])
  await writeEntry(repo, 'claims-release', manifestOf({ branch: 'work/aimed', target: 'release' }))
  await repo.git(['checkout', 'work/aimed'])

  // An entry that names no target has the BASE_BRANCH as its TARGET_BRANCH, so it differs too:
  // passing over it for the one entry that names a target would be a quiet choice.
  for (const target of ['hotfix', undefined]) {
    await writeEntry(repo, 'claims-another', manifestOf({ branch: 'work/aimed', target }))

    const outcome = await impactIn(repo.root)

    expectCannotRun(outcome)
    const reason = outcome.kind === 'cannot-run' ? outcome.reason : ''
    expect(reason).toContain('claims-release')
    expect(reason).toContain('claims-another')
  }
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: Two queue entries naming the checked-out branch with the same TARGET_BRANCH let impact run
// GIVEN two queue entries whose MANIFESTs name the checked-out branch, where in turn both name the
//       same `target`, and one names no `target` while the other names the BASE_BRANCH
// WHEN the impact command runs with no `--since`
// THEN it answers, measured from where the branch left the TARGET_BRANCH the two share
it('runs impact when two entries give the branch the same target', async () => {
  const { repo, mainAt, cutAt } = await aimedRepo()
  await repo.git(['checkout', 'work/aimed'])

  await writeEntry(repo, 'one', manifestOf({ branch: 'work/aimed', target: 'release' }))
  await writeEntry(repo, 'two', manifestOf({ branch: 'work/aimed', target: 'release' }))
  const bothNamed = impactOf(await impactIn(repo.root))
  expect(bothNamed.base).toBe(cutAt)
  expect(filesOn(bothNamed)).toEqual(['src/own.ts'])

  await writeEntry(repo, 'one', manifestOf({ branch: 'work/aimed' }))
  await writeEntry(repo, 'two', manifestOf({ branch: 'work/aimed', target: 'main' }))
  const oneNamed = impactOf(await impactIn(repo.root))
  expect(oneNamed.base).toBe(mainAt)
  expect(filesOn(oneNamed)).toEqual(['src/held.ts', 'src/own.ts'])
}, 60000)

// Requirement: Every place that asks git about the BASE_BRANCH reads one name
// Scenario: A revision given on the command line is what impact measures from where the TARGET_BRANCH could not be settled
// GIVEN the checked-out branch of a TASK whose TARGET_BRANCH does not exist, then of one whose own
//       worktree has a MANIFEST that cannot be read, then of two whose TARGET_BRANCHes differ
// WHEN the impact command runs with `--since` naming a revision
// THEN each run answers, measured from the revision given
it('measures impact from the revision given where the target could not be settled', async () => {
  const { repo } = await aimedRepo()
  // Past the cut, so the revision given is no branch point any default could have found.
  const since = await repo.git(['rev-parse', 'work/aimed'])
  await commitFile(repo, { on: 'work/aimed', path: 'src/later.ts' })
  const expectMeasuredFromSince = async (cwd: string): Promise<void> => {
    const report = impactOf(await impact({ cwd, graph: GRAPH, since }))
    expect(report.base).toBe(since)
    expect(filesOn(report)).toEqual(['src/later.ts'])
  }

  await writeEntry(repo, 'aimed', manifestOf({ branch: 'work/aimed', target: 'missing' }))
  await repo.git(['checkout', 'work/aimed'])
  await expectMeasuredFromSince(repo.root)
  await repo.git(['checkout', 'main'])

  await writeEntry(repo, 'aimed', '{ not json')
  const worktree = await addWorktree(repo, 'aimed', 'work/aimed')
  await expectMeasuredFromSince(worktree)
  await repo.git(['worktree', 'remove', worktree])

  await writeEntry(repo, 'aimed', manifestOf({ branch: 'work/aimed', target: 'release' }))
  await writeEntry(repo, 'rival', manifestOf({ branch: 'work/aimed', target: 'main' }))
  await repo.git(['checkout', 'work/aimed'])
  await expectMeasuredFromSince(repo.root)
}, 60000)
