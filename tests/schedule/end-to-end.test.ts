// Capability: schedule

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { readRaisedLedger } from '../../src/cli/raised.ts'
import { schedule, renderAnswer, renderText } from '../../src/cli/index.ts'
import { judgeWith } from '../../src/schedule/index.ts'
import type { Outcome, RaisedEntry, RelationshipJudgeInput, ScheduleActions, SchedulePlan } from '../../src/cli/index.ts'
import { cleanupRepos, enterTask, makeGitRepo } from '../cli/support.ts'
import type { GitRepo } from '../cli/support.ts'

const execFileAsync = promisify(execFile)
/** The command's own entry point, run by node the way the `bin` entry does. */
const MAIN = fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url))

afterEach(cleanupRepos)

// A pass settles a mergeable TASK by tearing down its session — killing a tmux session by the
// TASK's name and removing its worktree. Pointing the whole suite at a throwaway socket keeps
// that kill from ever reaching a real session on the production socket, the exact override
// PROOFSPEC_TMUX_SOCKET exists to provide.
process.env.PROOFSPEC_TMUX_SOCKET = 'proofspec-test-run'

function planOf(outcome: Outcome): SchedulePlan {
  if (outcome.kind !== 'scheduled') throw new Error(`expected a scheduled report, got ${outcome.kind}`)
  return outcome.report
}

/** Starting sessions in order, on a plain in-memory list — a real session is a headed, interactive
 * process this suite never starts; what a pass decided to start is what these tests check. The
 * live count answers zero unless a test overrides it, so a pass is never bound by default. */
function fakeActions(overrides: Partial<ScheduleActions> = {}): ScheduleActions & { readonly startedSessions: string[] } {
  const startedSessions: string[] = []
  return {
    startedSessions,
    startSession: async task => {
      startedSessions.push(task)
    },
    countSessions: async () => 0,
    judge: async () => ({ kind: 'resolved' }),
    notifyHuman: async () => {},
    ...overrides,
  }
}

/** Adds a `target` to the MANIFEST `enterTask` wrote, leaving its other fields as they stand. */
async function nameTarget(repo: GitRepo, task: string, target: string): Promise<void> {
  const path = `.proofspec/dispatch/${task}/MANIFEST`
  await repo.write(path, JSON.stringify({ ...JSON.parse(await repo.read(path)), target }))
}

/** Merges a TASK's branch into `into` alone, leaving the repo on main. */
async function land(repo: GitRepo, task: string, into: string): Promise<void> {
  await repo.git(['checkout', into])
  await repo.git(['merge', `work/${task}`])
  await repo.git(['checkout', 'main'])
}

function worktreeOf(repo: GitRepo, task: string): string {
  return join(repo.root, '.proofspec', 'worktrees', task)
}

function leaseOf(repo: GitRepo, task: string): string {
  return join(repo.root, '.proofspec', 'dispatch', task, 'LEASE')
}

async function standWorktree(repo: GitRepo, task: string): Promise<void> {
  await repo.git(['worktree', 'add', worktreeOf(repo, task), `work/${task}`])
}

/** Two mergeable TASKs, each landed in one branch only: `alpha` in the `release-line` its target
 *  names, `beta`, which names no target, in main. */
async function twoLandings(): Promise<GitRepo> {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/b.md': '# b\n', 'specs/c.md': '# c\n' })
  await repo.git(['branch', 'release-line'])
  await enterTask(repo, 'alpha', { edit: 'specs/a.md' })
  await enterTask(repo, 'beta', { edit: 'specs/b.md' })
  await nameTarget(repo, 'alpha', 'release-line')
  await land(repo, 'alpha', 'release-line')
  await land(repo, 'beta', 'main')
  await repo.write('.proofspec/dispatch/alpha/state', 'mergeable')
  await repo.write('.proofspec/dispatch/beta/state', 'mergeable')
  return repo
}

/** A queued TASK `alpha` whose target, `release-line`, was deleted. The tag sits on the TASK's
 *  own work, so a pass that took it for the branch would find a target that exists and that
 *  already holds the TASK's branch. */
async function repoWithMissingTarget(options: { readonly tagged: boolean }): Promise<GitRepo> {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/b.md': '# b\n' })
  await repo.git(['branch', 'release-line'])
  await enterTask(repo, 'alpha', { edit: 'specs/a.md' })
  await nameTarget(repo, 'alpha', 'release-line')
  await repo.git(['branch', '-D', 'release-line'])
  if (options.tagged) await repo.git(['tag', '--no-sign', 'release-line', 'work/alpha'])
  return repo
}

/** Marks the TASK mergeable, stands its worktree and a live session, runs one pass, and checks
 *  that all of it still stands. The tmux server is this call's own, because other test files
 *  kill the shared one while they run. */
async function expectPassLeavesStanding(repo: GitRepo, task: string): Promise<void> {
  await repo.write(`.proofspec/dispatch/${task}/state`, 'mergeable')
  await standWorktree(repo, task)
  const sharedSocket = process.env.PROOFSPEC_TMUX_SOCKET
  const socket = `proofspec-test-${randomUUID()}`
  process.env.PROOFSPEC_TMUX_SOCKET = socket
  const tmux = (args: readonly string[]) => execFileAsync('tmux', ['-L', socket, ...args])
  try {
    await tmux(['new-session', '-d', '-s', task, 'sleep', '60'])

    const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

    expect(plan.merged).toEqual([])
    await expect(readFile(join(repo.root, '.proofspec', 'dispatch', task, 'state'), 'utf8')).resolves.toBe('mergeable')
    await expect(access(worktreeOf(repo, task))).resolves.toBeUndefined()
    // The reaper kills two seconds after a teardown, so a session seen sooner proves nothing.
    await new Promise(resolve => setTimeout(resolve, 3000))
    await expect(tmux(['has-session', '-t', task])).resolves.toBeDefined()
  } finally {
    process.env.PROOFSPEC_TMUX_SOCKET = sharedSocket
    await tmux(['kill-server']).catch(() => {})
  }
}

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: A ready TASK starts a session and takes a LEASE
// GIVEN a queued TASK carrying no blocked field
// WHEN a scheduling pass runs
// THEN the TASK's session starts exactly once, and a LEASE now stands for it
it('starts a session for a ready TASK and takes its LEASE', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  const actions = fakeActions()

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.started).toEqual(['a'])
  expect(actions.startedSessions).toEqual(['a'])
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'LEASE'), 'utf8')).resolves.not.toBe('')
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: The real command blocks a second pass from starting a second session for a ready TASK
// GIVEN a queued TASK a first scheduling pass already dispatched
// WHEN a second pass runs immediately after, before the TASK's state has moved
// THEN the second pass starts no session for it, and reports it blocked instead
it('does not start a second session on a second pass over the same ready TASK', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  const actions = fakeActions()

  await schedule({ cwd: repo.root, schedule: actions })
  const second = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(actions.startedSessions).toEqual(['a'])
  expect(second.started).toEqual([])
  expect(second.blocked).toEqual(['a'])
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: Two passes racing at the same instant still start exactly one session
// GIVEN a queued TASK, and two scheduling passes launched at the same instant rather than
//       one after the other
// WHEN both race to take the LEASE
// THEN exactly one session starts for it, never zero and never two
it('starts exactly one session when two passes race at the same instant', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  const actions = fakeActions()

  const [first, second] = await Promise.all([
    schedule({ cwd: repo.root, schedule: actions }),
    schedule({ cwd: repo.root, schedule: actions }),
  ])

  expect(actions.startedSessions).toEqual(['a'])
  expect([...planOf(first).started, ...planOf(second).started]).toEqual(['a'])
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: A queued TASK whose `target` names a branch that does not exist is not started
// GIVEN a queued TASK nothing holds, whose `target` names a branch that has been deleted, once with
//       no tag of that name and once with one
// WHEN a scheduling pass runs
// THEN no session starts for it, no LEASE stands for it, and its state word still reads queued
it('does not start a TASK whose target branch does not exist, tag or no tag', async () => {
  for (const tagged of [false, true]) {
    const repo = await repoWithMissingTarget({ tagged })
    const actions = fakeActions()

    const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

    expect(plan.started).toEqual([])
    expect(actions.startedSessions).toEqual([])
    await expect(access(leaseOf(repo, 'alpha'))).rejects.toThrow()
    await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'alpha', 'state'), 'utf8')).resolves.toBe('queued')
  }
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: The pass's text answer names a TASK waiting on a missing target branch, and the branch
// GIVEN a queue whose only TASK is queued and names in its `target` a branch that does not exist
// WHEN a scheduling pass runs and its answer is read as text
// THEN the text names that TASK and the missing branch
it('names in the text answer a TASK waiting on a missing target branch, and the branch', async () => {
  const repo = await repoWithMissingTarget({ tagged: false })

  const text = renderText(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(text).toContain('alpha')
  expect(text).toContain('release-line')
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: The pass's text answer names a held TASK whose target branch is missing, and the branch
// GIVEN a queued TASK whose `target` names a branch that does not exist, and whose `blocked` names a
//       TASK still in flight
// WHEN a scheduling pass runs and its answer is read as text
// THEN the text names the held TASK and the missing branch
it('names in the text answer a held TASK whose target branch is missing, and the branch', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/b.md': '# b\n' })
  await enterTask(repo, 'beta', { edit: 'specs/b.md' })
  await repo.write('.proofspec/dispatch/beta/state', 'building')
  await enterTask(repo, 'alpha', { edit: 'specs/a.md', blocked: [{ task: 'beta', reason: 'order' }] })
  await nameTarget(repo, 'alpha', 'release-line')

  const text = renderText(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(text).toContain('alpha')
  expect(text).toContain('release-line')
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: A TASK waiting on a missing target branch does not stop another ready TASK from being dispatched
// GIVEN a queued TASK whose `target` names a branch that does not exist, and another TASK ready to
//       build
// WHEN a scheduling pass runs
// THEN the other TASK's session starts exactly once and a LEASE stands for it, while none starts
//      for the first
it('dispatches another ready TASK while one waits on a missing target branch', async () => {
  const repo = await repoWithMissingTarget({ tagged: false })
  await enterTask(repo, 'beta', { edit: 'specs/b.md' })
  const actions = fakeActions()

  await schedule({ cwd: repo.root, schedule: actions })

  expect(actions.startedSessions).toEqual(['beta'])
  await expect(access(leaseOf(repo, 'beta'))).resolves.toBeUndefined()
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: A later pass starts the TASK once its target branch is back
// GIVEN a queued TASK an earlier pass did not start because the branch its `target` names did not
//       exist, and that branch now exists again
// WHEN another scheduling pass runs
// THEN the TASK's session starts exactly once, and a LEASE now stands for it
it('starts a waiting TASK on a later pass once its target branch is back', async () => {
  const repo = await repoWithMissingTarget({ tagged: false })
  const actions = fakeActions()
  await schedule({ cwd: repo.root, schedule: actions })
  expect(actions.startedSessions).toEqual([])
  await repo.git(['branch', 'release-line', 'main'])

  await schedule({ cwd: repo.root, schedule: actions })

  expect(actions.startedSessions).toEqual(['alpha'])
  await expect(access(leaseOf(repo, 'alpha'))).resolves.toBeUndefined()
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: A pass whose only queued TASK waits on a missing target branch runs with no startSession action given
// GIVEN a queue whose only TASK is queued and names in its `target` a branch that does not exist
// WHEN a scheduling pass runs with no startSession action given
// THEN the pass answers what it did rather than reporting it cannot run, because that TASK is not
//      ready
it('runs with no startSession action when the only queued TASK waits on a missing target branch', async () => {
  const repo = await repoWithMissingTarget({ tagged: false })

  const outcome = await schedule({ cwd: repo.root })

  expect(outcome.kind).toBe('scheduled')
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: A queued TASK that names no `target` is started even when no branch has the BASE_BRANCH's name
// GIVEN a queued TASK nothing holds that names no `target`, in a repo where no branch has the
//       BASE_BRANCH's name
// WHEN a scheduling pass runs
// THEN the TASK's session starts exactly once, and a LEASE now stands for it
it('starts a TASK with no target even when no branch has the BASE_BRANCH\'s name', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n' })
  await enterTask(repo, 'alpha', { edit: 'specs/a.md' })
  await repo.git(['branch', '-m', 'main', 'renamed-away'])
  const actions = fakeActions()

  await schedule({ cwd: repo.root, schedule: actions })

  expect(actions.startedSessions).toEqual(['alpha'])
  await expect(access(leaseOf(repo, 'alpha'))).resolves.toBeUndefined()
})

// Requirement: A stale LEASE is told apart from a live one by elapsed time, not by probing a process
// Scenario: A pass after the grace period reclaims a LEASE nothing advanced past
// GIVEN a queued TASK whose LEASE was taken longer ago than the grace period, its state never
//       having advanced to building
// WHEN a scheduling pass runs
// THEN the TASK's session starts again
it('reclaims a stale LEASE and starts the session again', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  const actions = fakeActions()
  const past = new Date(Date.now() - 60 * 60 * 1000)

  await schedule({ cwd: repo.root, schedule: actions, now: past })
  const later = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(actions.startedSessions).toEqual(['a', 'a'])
  expect(later.started).toEqual(['a'])
})

// Requirement: A stale LEASE is told apart from a live one by elapsed time, not by probing a process
// Scenario: Two passes racing to reclaim the same stale LEASE still start exactly one session
// GIVEN a queued TASK whose LEASE has gone stale
// WHEN two scheduling passes race to reclaim it at the same instant rather than one after another
// THEN exactly one session starts for it, never zero and never two
it('reclaims a stale LEASE exactly once when two passes race to reclaim it', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  const actions = fakeActions()
  const past = new Date(Date.now() - 60 * 60 * 1000)
  await schedule({ cwd: repo.root, schedule: actions, now: past })
  actions.startedSessions.splice(0)

  const [first, second] = await Promise.all([
    schedule({ cwd: repo.root, schedule: actions }),
    schedule({ cwd: repo.root, schedule: actions }),
  ])

  expect(actions.startedSessions).toEqual(['a'])
  expect([...planOf(first).started, ...planOf(second).started]).toEqual(['a'])
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK held on a still in-flight TASK is not dispatched
// GIVEN a queued TASK whose `blocked` names another TASK that is itself still in flight
// WHEN a scheduling pass runs
// THEN the held TASK's session does not start
it('does not dispatch a TASK held on a TASK that is still live', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md', onto: 'work/a' })
  await repo.write('.proofspec/dispatch/b/MANIFEST', JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/b', blocked: { task: 'a', reason: "needs a's work" } }))
  const actions = fakeActions()

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.started).toContain('a')
  expect(plan.started).not.toContain('b')
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK held on a TASK that has since merged is dispatched
// GIVEN a queued TASK whose `blocked` names a TASK whose own state has reached merged
// WHEN a scheduling pass runs
// THEN the previously held TASK's session starts
it('dispatches a TASK once the TASK it was held on has merged', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/b.md': '# b\n' })
  await enterTask(repo, 'a', { edit: 'specs/a.md' })
  await repo.write('.proofspec/dispatch/a/state', 'merged')
  await enterTask(repo, 'b', { edit: 'specs/b.md', onto: 'work/a' })
  await repo.write('.proofspec/dispatch/b/MANIFEST', JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/b', blocked: { task: 'a', reason: "needs a's work" } }))
  const actions = fakeActions()

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.started).toEqual(['b'])
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// GIVEN a TASK whose state word is mergeable, whose branch has already landed in its TARGET_BRANCH
// WHEN a scheduling pass runs
// THEN the TASK's state word is rewritten to merged
it('rewrites a mergeable TASK to merged once its branch has landed in its TARGET_BRANCH', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await repo.git(['merge', 'work/a'])
  await repo.write('.proofspec/dispatch/a/state', 'mergeable')

  const outcome = await schedule({ cwd: repo.root, schedule: fakeActions() })

  expect(planOf(outcome).merged).toEqual([{ task: 'a', landedIn: 'main' }])
  expect(planOf(outcome).pruned).toEqual(['a'])
  expect(renderAnswer(outcome)).toContain('merged a')
  const remaining = await readdir(join(repo.root, '.proofspec', 'dispatch'))
  expect(remaining).not.toContain('a')
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A mergeable TASK whose branch has not landed in its TARGET_BRANCH keeps its state word exactly as it stands
// GIVEN a TASK whose state word is mergeable, whose branch has not landed in its TARGET_BRANCH
// WHEN a scheduling pass runs
// THEN its state word, worktree, and session all stand exactly as they were
it('keeps a mergeable TASK\'s state word when its branch has not landed', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'unlanded-stand', { edit: 'specs/cli.md' })
  await repo.write('.proofspec/dispatch/unlanded-stand/state', 'mergeable')
  // Everything a settle would have torn down stands in the fixture, because the promise is
  // that all of it still stands after the pass: a worktree at the conventional path and a
  // live session carrying the TASK's name on the dedicated server.
  await repo.git(['worktree', 'add', join(repo.root, '.proofspec', 'worktrees', 'unlanded-stand'), 'work/unlanded-stand'])
  const tmux = (args: readonly string[]) => execFileAsync('tmux', ['-L', 'proofspec-test-run', ...args])
  await tmux(['new-session', '-d', '-s', 'unlanded-stand', 'sleep', '60'])
  const hasSession = () => tmux(['has-session', '-t', 'unlanded-stand']).then(() => true, () => false)
  try {
    const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

    expect(plan.merged).toEqual([])
    await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'unlanded-stand', 'state'), 'utf8')).resolves.toBe('mergeable')
    await expect(access(join(repo.root, '.proofspec', 'worktrees', 'unlanded-stand'))).resolves.toBeUndefined()
    await expect(hasSession()).resolves.toBe(true)
  } finally {
    await tmux(['kill-server']).catch(() => {})
  }
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A TASK whose branch has landed but whose word is not mergeable keeps its state word exactly as it stands
// GIVEN a TASK whose branch has landed in its TARGET_BRANCH, whose state word is building — the executor\'s
//      own word for a session still live
// WHEN a scheduling pass runs
// THEN the TASK's state file still reads building — a landed branch alone never settles a TASK
it('keeps a landed TASK\'s state word when it is not mergeable', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await repo.git(['merge', 'work/a'])
  await repo.write('.proofspec/dispatch/a/state', 'building')

  const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(plan.merged).toEqual([])
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'state'), 'utf8')).resolves.toBe('building')
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: The pass's settle kills the TASK's session through the reaper, so the pass has already answered when the kill lands
// GIVEN a mergeable TASK whose branch has landed in its TARGET_BRANCH, with a live tmux session carrying its name on the dedicated server
// WHEN a scheduling pass runs and answers
// THEN the session is still live at the moment the pass answers, and is gone within a few seconds after
// The task name is unique in this suite because the reaper kills by that name: a shared name
// would let another test's reaper kill this test's fresh session inside the reaper's delay.
it('kills the settled TASK\'s session through the reaper, after the pass has answered', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'pass-reaped', { edit: 'specs/cli.md' })
  await repo.git(['merge', 'work/pass-reaped'])
  await repo.write('.proofspec/dispatch/pass-reaped/state', 'mergeable')
  await repo.git(['worktree', 'add', join(repo.root, '.proofspec', 'worktrees', 'pass-reaped'), 'work/pass-reaped'])
  const tmux = (args: readonly string[]) => execFileAsync('tmux', ['-L', 'proofspec-test-run', ...args])
  await tmux(['new-session', '-d', '-s', 'pass-reaped', 'sleep', '60'])
  const hasSession = () => tmux(['has-session', '-t', 'pass-reaped']).then(() => true, () => false)
  try {
    const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

    expect(plan.merged).toEqual([{ task: 'pass-reaped', landedIn: 'main' }])
    await expect(hasSession()).resolves.toBe(true)
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && (await hasSession())) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    await expect(hasSession()).resolves.toBe(false)
  } finally {
    await tmux(['kill-server']).catch(() => {})
  }
}, 10000)

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: The landed check is made fresh from git on each pass, never from bookkeeping
// GIVEN a TASK whose state word is mergeable, whose branch has not yet landed in its TARGET_BRANCH
// WHEN the branch lands and another pass runs
// THEN the TASK is settled by that pass, because no earlier answer was kept
it('checks the landed-in-TARGET_BRANCH question fresh from git on each pass', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await repo.write('.proofspec/dispatch/a/state', 'mergeable')
  const actions = fakeActions()

  const before = planOf(await schedule({ cwd: repo.root, schedule: actions }))
  expect(before.merged).toEqual([])
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'state'), 'utf8')).resolves.toBe('mergeable')

  await repo.git(['merge', 'work/a'])
  const after = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(after.merged).toEqual([{ task: 'a', landedIn: 'main' }])
  const remaining = await readdir(join(repo.root, '.proofspec', 'dispatch'))
  expect(remaining).not.toContain('a')
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A TASK held on a mergeable TASK whose branch has landed is dispatched by the same pass that settles it
// GIVEN a TASK whose `blocked` names another TASK whose state word is mergeable and whose branch has landed in its TARGET_BRANCH
// WHEN a scheduling pass runs
// THEN the pass settles the held-on TASK, and dispatches the held TASK in that same pass — the
//      hold never outlives the state word it reads
it('dispatches a TASK held on a mergeable TASK whose branch has landed, in the same pass', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/b.md': '# b\n' })
  await enterTask(repo, 'a', { edit: 'specs/a.md' })
  await enterTask(repo, 'b', { edit: 'specs/b.md', onto: 'work/a' })
  await repo.write('.proofspec/dispatch/b/MANIFEST', JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/b', blocked: { task: 'a', reason: "needs a's work" } }))
  await repo.git(['merge', 'work/a'])
  await repo.write('.proofspec/dispatch/a/state', 'mergeable')
  const actions = fakeActions()

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.merged).toEqual([{ task: 'a', landedIn: 'main' }])
  expect(plan.started).toEqual(['b'])
  // b's `blocked` still names a, so a's entry survives this pass to answer for the hold — and its
  // state word is the one this pass wrote, not the one it found.
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'state'), 'utf8')).resolves.toBe('merged')
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: One pass settles two TASKs that landed in two different branches
// GIVEN a mergeable TASK whose `target` names a branch other than the BASE_BRANCH and whose branch
//       has landed only there, and a mergeable TASK that names no `target` and whose branch has
//       landed only in the BASE_BRANCH, each with a worktree standing at its conventional path
// WHEN one scheduling pass runs
// THEN both TASKs are settled: each state word is rewritten to merged and each worktree is gone
it('settles two TASKs that landed in two different branches in one pass', async () => {
  const repo = await twoLandings()
  // An in-flight TASK naming both keeps their entries off the pruner, so the state words the
  // settle wrote can still be read from the queue.
  await enterTask(repo, 'keeper', { edit: 'specs/c.md', blocked: [{ task: 'alpha', reason: 'order' }, { task: 'beta', reason: 'order' }] })
  await repo.write('.proofspec/dispatch/keeper/state', 'building')
  await standWorktree(repo, 'alpha')
  await standWorktree(repo, 'beta')

  const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(plan.merged.map(one => one.task).sort()).toEqual(['alpha', 'beta'])
  for (const task of ['alpha', 'beta']) {
    await expect(readFile(join(repo.root, '.proofspec', 'dispatch', task, 'state'), 'utf8')).resolves.toBe('merged')
    await expect(access(worktreeOf(repo, task))).rejects.toThrow()
  }
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: The pass's text answer names, for each TASK it settled, the branch that TASK landed in
// GIVEN a mergeable TASK landed in the branch its `target` names, and a mergeable TASK that names
//       no `target` landed in the BASE_BRANCH
// WHEN one scheduling pass runs and its answer is read as text
// THEN the text names the first TASK with its target branch and the second TASK with the
//      BASE_BRANCH
it('names in the text answer the branch each settled TASK landed in', async () => {
  const repo = await twoLandings()

  const text = renderText(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  const linesNaming = (task: string) => text.split('\n').filter(line => line.includes(task)).join('\n')
  expect(linesNaming('alpha')).toContain('release-line')
  expect(linesNaming('alpha')).not.toContain('main')
  expect(linesNaming('beta')).toContain('main')
  expect(linesNaming('beta')).not.toContain('release-line')
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A mergeable TASK that landed in the BASE_BRANCH but not in the branch its `target` names is not settled
// GIVEN a mergeable TASK whose `target` names a branch other than the BASE_BRANCH, whose branch has
//       landed in the BASE_BRANCH alone, with a worktree standing and a session live
// WHEN a scheduling pass runs
// THEN the pass does not name it as settled, and its state word, worktree, and session all stand
//      exactly as they were
it('does not settle a TASK that landed in the BASE_BRANCH but not in its target', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n' })
  await repo.git(['branch', 'release-line'])
  await enterTask(repo, 'alpha', { edit: 'specs/a.md' })
  await nameTarget(repo, 'alpha', 'release-line')
  await land(repo, 'alpha', 'main')

  await expectPassLeavesStanding(repo, 'alpha')
}, 15000)

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A mergeable TASK that names no `target` is not settled by landing in another branch
// GIVEN a mergeable TASK that names no `target`, whose branch has landed in a branch another TASK's
//       `target` names and not in the BASE_BRANCH, with a worktree standing
// WHEN a scheduling pass runs
// THEN the pass does not name it as settled, and its state word and worktree stand exactly as they
//      were
it('does not settle a TASK with no target that landed only in another TASK\'s target', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/b.md': '# b\n' })
  await repo.git(['branch', 'release-line'])
  await enterTask(repo, 'alpha', { edit: 'specs/a.md' })
  await nameTarget(repo, 'alpha', 'release-line')
  await enterTask(repo, 'beta', { edit: 'specs/b.md' })
  await land(repo, 'beta', 'release-line')
  await repo.write('.proofspec/dispatch/beta/state', 'mergeable')
  await standWorktree(repo, 'beta')

  const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(plan.merged).toEqual([])
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'beta', 'state'), 'utf8')).resolves.toBe('mergeable')
  await expect(access(worktreeOf(repo, 'beta'))).resolves.toBeUndefined()
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A mergeable TASK whose TARGET_BRANCH does not exist is not settled
// GIVEN a mergeable TASK whose branch has landed in the BASE_BRANCH and whose `target` names a
//       branch that has been deleted, once with no tag of that name and once with one, with a
//       worktree standing and a session live
// WHEN a scheduling pass runs
// THEN the pass does not name it as settled, and its state word, worktree, and session all stand
//      exactly as they were
it('does not settle a TASK whose target branch does not exist, tag or no tag', async () => {
  for (const tagged of [false, true]) {
    const repo = await repoWithMissingTarget({ tagged })
    await land(repo, 'alpha', 'main')

    await expectPassLeavesStanding(repo, 'alpha')
  }
}, 30000)

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A mergeable TASK that names no `target` is not settled when the BASE_BRANCH does not exist
// GIVEN a settings file whose baseBranch names a branch the repository does not have, and a mergeable
//       TASK that names no `target`, whose branch has landed in the branch named main, with a worktree
//       standing and a session live
// WHEN a scheduling pass runs
// THEN the pass does not name it as settled, and its state word, worktree, and session all stand
//      exactly as they were
it('does not settle a TASK with no target when the BASE_BRANCH does not exist', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n' })
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'no-such-base' }))
  await enterTask(repo, 'alpha', { edit: 'specs/a.md' })
  await land(repo, 'alpha', 'main')

  await expectPassLeavesStanding(repo, 'alpha')
}, 15000)

// Requirement: A merged TASK's queue entry is pruned once nothing still names it
// Scenario: A merged TASK nothing still names is pruned from the queue directory
// GIVEN a merged TASK no in-flight TASK's `blocked` names
// WHEN a scheduling pass runs
// THEN that TASK's whole queue entry is gone from the queue directory — and stands in the archive instead
it('prunes a merged TASK nothing still names from the queue directory', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await repo.write('.proofspec/dispatch/a/state', 'merged')
  const manifest = await readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'MANIFEST'), 'utf8')

  const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(plan.pruned).toEqual(['a'])
  const remaining = await readdir(join(repo.root, '.proofspec', 'dispatch'))
  expect(remaining).not.toContain('a')
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'MANIFEST'), 'utf8')).rejects.toThrow()
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'state'), 'utf8')).rejects.toThrow()
  // The entry stands in the archive with its own contents, not as an empty directory.
  await expect(readFile(join(repo.root, '.proofspec', 'archive', 'a', 'MANIFEST'), 'utf8')).resolves.toBe(manifest)
  await expect(readFile(join(repo.root, '.proofspec', 'archive', 'a', 'state'), 'utf8')).resolves.toBe('merged')
})

// Requirement: A merged TASK's queue entry is pruned once nothing still names it
// Scenario: The pruned entry stands in the archive whole, exactly as it stood
// GIVEN a merged TASK whose queue entry holds every conventional file, and no in-flight TASK's `blocked` names it
// WHEN a scheduling pass runs
// THEN every file the entry held stands in .proofspec/archive/<task>/ byte for byte, and nothing of the entry remains in the queue directory
it('moves the pruned entry whole into the archive, exactly as it stood', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await repo.write('.proofspec/dispatch/a/state', 'merged')
  const files = {
    LEASE: '2026-09-21T09:00:00.000Z',
    INTENT: 'the intent of a',
    'acceptance.md': 'the acceptance run of a',
    heartbeat: '2026-09-21T09:05:00.000Z',
    phase: JSON.stringify({ phase: 'merge', round: 1, since: 1_789_950_000_000 }),
    'phase-history': `${JSON.stringify({ phase: 'build-green', round: 1, since: 1_789_940_000_000 })}\n${JSON.stringify({ phase: 'merge', round: 1, since: 1_789_950_000_000 })}\n`,
  }
  for (const [name, content] of Object.entries(files)) await repo.write(`.proofspec/dispatch/a/${name}`, content)
  // The entry's own bytes before the pass — the standard is "exactly as it stood", so every
  // file is compared against what stood there, not against a reconstruction of it.
  const before = await Promise.all(
    ['MANIFEST', 'state', ...Object.keys(files)].map(async name => [name, await readFile(join(repo.root, '.proofspec', 'dispatch', 'a', name), 'utf8')] as const),
  )

  const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(plan.pruned).toEqual(['a'])
  const archived = join(repo.root, '.proofspec', 'archive', 'a')
  for (const [name, content] of before) {
    await expect(readFile(join(archived, name), 'utf8')).resolves.toBe(content)
  }
  // Every file the entry held, not a whitelist of conventional names — the count pins that
  // a file the fixture carries that a copier forgot would fail here, where a move cannot.
  expect(await readdir(archived)).toHaveLength(8)
  await expect(readdir(join(repo.root, '.proofspec', 'dispatch'))).resolves.not.toContain('a')
})

// Requirement: A merged TASK's queue entry is pruned once nothing still names it
// Scenario: A merged TASK an in-flight TASK still names is kept
// GIVEN a merged TASK, and an in-flight TASK whose `blocked` still names it
// WHEN a scheduling pass runs
// THEN that TASK's queue entry is still on disk
it('does not prune a merged TASK an in-flight TASK still names', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/b.md': '# b\n' })
  await enterTask(repo, 'a', { edit: 'specs/a.md' })
  await repo.write('.proofspec/dispatch/a/state', 'merged')
  await enterTask(repo, 'b', { edit: 'specs/b.md', onto: 'work/a' })
  await repo.write('.proofspec/dispatch/b/MANIFEST', JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/b', blocked: { task: 'a', reason: "needs a's work" } }))

  const plan = planOf(await schedule({ cwd: repo.root, schedule: fakeActions() }))

  expect(plan.pruned).toEqual([])
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'state'), 'utf8')).resolves.toBe('merged')
})

/** Writes a real intent document at the path every fixture MANIFEST names (`docs/x.md`), on the
 * TASK's own branch — each TASK's branch holds its own copy, so the two never collide. */
async function withIntent(repo: GitRepo, branch: string, intent: string): Promise<void> {
  await repo.git(['checkout', branch])
  await repo.write('docs/x.md', intent)
  await repo.git(['add', 'docs/x.md'])
  await repo.git(['commit', '-m', 'intent'])
  await repo.git(['checkout', 'main'])
}

// Requirement: A relationship is judged by a fresh agent before a human is asked
// Scenario: A relationship the fresh agent resolves is never raised
// GIVEN two TASK sharing a capability file, whose real intent a fresh agent reads and judges
//       to be no real conflict
// WHEN a scheduling pass runs
// THEN no relationship is raised, and no human is notified
it('never raises a relationship the fresh agent resolves', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  await withIntent(repo, 'work/a', 'renames a helper function')
  await withIntent(repo, 'work/b', 'fixes an unrelated typo')
  let notified = 0
  const actions = fakeActions({ judge: async () => ({ kind: 'resolved' }), notifyHuman: async () => { notified += 1 } })

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.raised).toEqual([])
  expect(notified).toBe(0)
})

// Requirement: A relationship is judged by a fresh agent before a human is asked
// Scenario: The fresh agent is handed both TASKs' real intent
// GIVEN two TASK sharing a capability file, each with its own real intent document
// WHEN a scheduling pass runs
// THEN the judge is handed both TASKs' intent text, exactly as written
it("hands the judge both TASKs' real intent", async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  await withIntent(repo, 'work/a', 'renames a helper function')
  await withIntent(repo, 'work/b', 'fixes an unrelated typo')
  const seen: RelationshipJudgeInput[] = []
  const actions = fakeActions({
    judge: async input => {
      seen.push(input)
      return { kind: 'resolved' }
    },
  })

  await schedule({ cwd: repo.root, schedule: actions })

  expect(seen).toHaveLength(1)
  expect(seen[0]?.intents).toEqual({ a: 'renames a helper function', b: 'fixes an unrelated typo' })
})

// Requirement: A relationship is judged by a fresh agent before a human is asked
// Scenario: The reserved INTENT name reads the TASK's intent from its own queue entry, a path value from the branch
// GIVEN two TASK sharing a capability file, one whose MANIFEST's intentRef is the reserved
//       name INTENT with its intent standing in its queue entry's INTENT file, the other
//       whose intentRef names a file on its own branch
// WHEN a scheduling pass runs
// THEN the judge is handed the queue entry's intent text and the branch file's intent text,
//      each exactly as written
it("reads a reserved INTENT intentRef from the queue entry and a path value from the branch", async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  await withIntent(repo, 'work/a', 'rewrites the glossary term')
  await repo.write('.proofspec/dispatch/b/MANIFEST', JSON.stringify({ intentRef: 'INTENT', branch: 'work/b' }))
  await repo.write('.proofspec/dispatch/b/INTENT', 'rewrites the executor persona')
  const seen: RelationshipJudgeInput[] = []
  const actions = fakeActions({
    judge: async input => {
      seen.push(input)
      return { kind: 'resolved' }
    },
  })

  await schedule({ cwd: repo.root, schedule: actions })

  expect(seen).toHaveLength(1)
  expect(seen[0]?.intents).toEqual({ a: 'rewrites the glossary term', b: 'rewrites the executor persona' })
})

// Requirement: A relationship is judged by a fresh agent before a human is asked
// Scenario: A scheduling pass built from the composed judge factory raises what it judges unresolved
// GIVEN two TASK sharing a capability file, and a judge built from the composed judge factory
//       over a stand-in runner that answers unresolved
// WHEN a scheduling pass runs
// THEN that relationship is raised
it('raises what the composed judge factory judges unresolved', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  const judge = judgeWith(async () => ({ kind: 'ran' as const, code: 0, stdout: 'UNRESOLVED' }), { model: 'zai/glm-5.3:low' })
  const actions = fakeActions({ judge })

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.raised).toHaveLength(1)
})

// Requirement: A judgement the fresh agent cannot resolve reaches a human, traceably
// Scenario: A relationship the fresh agent could not resolve is raised to a human
// GIVEN two TASK sharing a capability file, whose relationship the fresh agent cannot resolve
// WHEN a scheduling pass runs
// THEN that relationship is raised, and the human is notified of it
it('raises a relationship the fresh agent could not resolve', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  const notified: string[][] = []
  const actions = fakeActions({
    judge: async () => ({ kind: 'unresolved' }),
    notifyHuman: async relationship => {
      notified.push([...relationship.tasks])
    },
  })

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.raised).toHaveLength(1)
  expect(notified).toEqual([['a', 'b']])
})

// Requirement: The same finding is not raised to a human twice
// Scenario: A relationship already raised is not raised again by a later pass
// GIVEN two TASK sharing a capability file whose relationship a first pass already raised
// WHEN a second pass recomputes the same graph
// THEN the second pass raises nothing, and does not notify the human again
it('does not raise the same relationship twice across passes', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  let notifications = 0
  const actions = fakeActions({
    judge: async () => ({ kind: 'unresolved' }),
    notifyHuman: async () => {
      notifications += 1
    },
  })

  await schedule({ cwd: repo.root, schedule: actions })
  const second = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(notifications).toBe(1)
  expect(second.raised).toEqual([])
})

// Requirement: A judgement the fresh agent cannot resolve reaches a human, traceably
// Scenario: A recorded ruling traces to exactly the text given
// GIVEN a relationship already raised
// WHEN a human's ruling is recorded
// THEN the durable record holds that exact text, not anything the fresh agent produced
it("records a human's ruling as exactly the text given", async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  const actions = fakeActions({ judge: async () => ({ kind: 'unresolved' }) })
  await schedule({ cwd: repo.root, schedule: actions })
  const raisedBefore = await readRaisedLedger(repo.root)
  const key = raisedBefore[0]?.key
  if (key === undefined) throw new Error('expected a raised entry')

  const outcome = await schedule({ cwd: repo.root, ruling: { key, ruling: 'go ahead, they never touch the same lines' } })

  expect(outcome.kind).toBe('ruled')
  const entries = await readRaisedLedger(repo.root)
  const ruled = entries.find((entry): entry is RaisedEntry & { readonly kind: 'ruled' } => entry.kind === 'ruled' && entry.key === key)
  expect(ruled?.ruling).toBe('go ahead, they never touch the same lines')
})

// Requirement: A judgement the fresh agent cannot resolve reaches a human, traceably
// Scenario: The real command line records a ruling through its one positional and --ruling
// GIVEN a relationship already raised
// WHEN the real `proofspec schedule <key> --ruling <text>` command line is run as a process
// THEN the durable record holds that exact text
it("records a human's ruling through the real command line's --ruling flag", async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  const actions = fakeActions({ judge: async () => ({ kind: 'unresolved' }) })
  await schedule({ cwd: repo.root, schedule: actions })
  const raisedBefore = await readRaisedLedger(repo.root)
  const key = raisedBefore[0]?.key
  if (key === undefined) throw new Error('expected a raised entry')

  await execFileAsync(process.execPath, ['--experimental-transform-types', MAIN, 'schedule', key, '--ruling', 'settled on the command line'], {
    cwd: repo.root,
  })

  const entries = await readRaisedLedger(repo.root)
  const ruled = entries.find((entry): entry is RaisedEntry & { readonly kind: 'ruled' } => entry.kind === 'ruled' && entry.key === key)
  expect(ruled?.ruling).toBe('settled on the command line')
})

// Requirement: A scheduling pass is triggered by events, not a resident process or a timer
// Scenario: A later pass does not repeat work an earlier pass already did
// GIVEN a repository with one ready TASK and one unresolved relationship
// WHEN two scheduling passes run back to back with nothing changed in between
// THEN the second pass prunes nothing already pruned, starts no session the first pass already
//      started, and raises nothing the first pass already raised
it('does not repeat pruning, dispatching, or raising across two passes run back to back', async () => {
  const repo = await makeGitRepo({ 'specs/a.md': '# a\n', 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/a.md' })
  await repo.write('.proofspec/dispatch/a/state', 'merged')
  await enterTask(repo, 'c', { edit: 'specs/cli.md' })
  await enterTask(repo, 'd', { edit: 'specs/cli.md' })
  const actions = fakeActions({ judge: async () => ({ kind: 'unresolved' }) })

  const first = planOf(await schedule({ cwd: repo.root, schedule: actions }))
  const second = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(first.pruned).toEqual(['a'])
  expect(second.pruned).toEqual([])
  expect([...first.started].sort()).toEqual(['c', 'd'])
  expect(second.started).toEqual([])
  expect([...second.blocked].sort()).toEqual(['c', 'd'])
  expect(first.raised).toHaveLength(1)
  expect(second.raised).toEqual([])
})

// Requirement: Dispatching a ready TASK starts exactly one executor session
// Scenario: A ready TASK with no startSession action given cannot run
// GIVEN a queued, ready TASK
// WHEN a scheduling pass runs with no startSession action given
// THEN the pass reports it cannot run, rather than silently doing nothing
it('cannot run a pass with a ready TASK and no startSession action', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })

  const outcome = await schedule({ cwd: repo.root })

  expect(outcome.kind).toBe('cannot-run')
})

// Requirement: No executor session starts once the live-session bound is reached
// Scenario: A scheduling pass starts no session once the live count has reached the bound
// GIVEN a queued, ready TASK, a bound of one, and one executor session already live
// WHEN a scheduling pass runs
// THEN no session starts for it and the pass reports it deferred — never dispatched past the bound
it('starts no session once the live count has reached the bound', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.write('.proofspec/config.json', JSON.stringify({ maxSessions: 1 }))
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  const actions = fakeActions({ countSessions: async () => 1 })

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(plan.started).toEqual([])
  expect(plan.deferred).toEqual(['a'])
  expect(actions.startedSessions).toEqual([])
})

// Requirement: No executor session starts once the live-session bound is reached
// Scenario: A TASK the bound leaves undispatched keeps its state word queued exactly as it stands
// GIVEN a queued TASK the bound has left undispatched
// WHEN the pass that deferred it has finished
// THEN its state file still reads queued exactly as it stood — only the machine's capacity
//      changed, and capacity is no state of the TASK's own
it('keeps a TASK the bound leaves undispatched queued exactly as it stands', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.write('.proofspec/config.json', JSON.stringify({ maxSessions: 1 }))
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  const actions = fakeActions({ countSessions: async () => 1 })

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))
  // The GIVEN established before the state word is read: the bound deferred this TASK and
  // started nothing for it — a pass that ignored the bound and dispatched would leave the
  // word untouched by the fake start and read queued all the same.
  expect(plan.deferred).toEqual(['a'])
  expect(plan.started).toEqual([])

  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'state'), 'utf8')).resolves.toBe('queued')
})

// Requirement: No executor session starts once the live-session bound is reached
// Scenario: A later pass dispatches a TASK the bound deferred once a session has gone
// GIVEN a TASK the bound deferred, and then the session count dropping below the bound
// WHEN a later scheduling pass runs
// THEN that pass dispatches it — the deferral took no LEASE, so nothing of the earlier pass
//      stands in the later one's way
it('dispatches a TASK the bound deferred once a session has gone', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.write('.proofspec/config.json', JSON.stringify({ maxSessions: 1 }))
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  let live = 1
  const actions = fakeActions({ countSessions: async () => live })

  const deferred = planOf(await schedule({ cwd: repo.root, schedule: actions }))
  expect(deferred.deferred).toEqual(['a'])
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'a', 'LEASE'), 'utf8')).rejects.toThrow()

  live = 0
  const later = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  expect(later.started).toEqual(['a'])
  expect(actions.startedSessions).toEqual(['a'])
})

// Requirement: No executor session starts once the live-session bound is reached
// Scenario: The live count is taken fresh at each dispatch decision, and each decision follows the server's own answer
// GIVEN four ready TASKs, a bound of two, and a live count the server answers as 0, then 2, then
//      1, then 0 — sessions appearing and going between decisions, apart from any this pass starts
// WHEN one scheduling pass dispatches them
// THEN it asks the count anew before each decision and follows each answer alone: it starts the
//      first, defers the second while the server stands at the bound, starts the third while the
//      server stands one below it, and starts the fourth once the server reports none — never a
//      tally of its own starts, alone or beside the server's answer
it('takes the live count fresh at each dispatch decision within one pass', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.write('.proofspec/config.json', JSON.stringify({ maxSessions: 2 }))
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/cli.md' })
  await enterTask(repo, 'c', { edit: 'specs/cli.md' })
  await enterTask(repo, 'd', { edit: 'specs/cli.md' })
  const answers = [0, 2, 1, 0]
  let asked = 0
  const actions = fakeActions({
    countSessions: async () => answers[asked++] ?? 0,
  })

  const plan = planOf(await schedule({ cwd: repo.root, schedule: actions }))

  // A tally of its own starts would start a and b; that tally added to the server's answer
  // would defer c, kept as the larger of the two it would defer d; a bound read as one, or any
  // live session read as full, would defer c.
  expect(plan.started).toEqual(['a', 'c', 'd'])
  expect(plan.deferred).toEqual(['b'])
  // One ask per decision: a pass that counted once would ask once.
  expect(asked).toBe(4)
})

/** A queue of ready TASKs under `settings`, the `refactors` among them marked by their intent
 *  doc's first line — every doc also holds that line lower down, where it marks nothing — and a
 *  server whose sessions are `live` plus whatever the pass starts. */
async function passOver(input: {
  readonly settings: Readonly<Record<string, number>>
  readonly refactors: readonly string[]
  readonly others: readonly string[]
  readonly live: readonly string[]
}): Promise<SchedulePlan> {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.write('.proofspec/config.json', JSON.stringify(input.settings))
  for (const task of [...input.refactors, ...input.others]) {
    await enterTask(repo, task, { edit: 'specs/cli.md' })
    const kind = input.refactors.includes(task) ? 'Kind: test-refactor\n\n' : ''
    await repo.write(`.proofspec/dispatch/${task}/INTENT`, `${kind}# ${task}\n\nKind: test-refactor\n`)
    await repo.write(`.proofspec/dispatch/${task}/MANIFEST`, JSON.stringify({ intentRef: 'INTENT', branch: `work/${task}` }))
    if (input.live.includes(task)) await repo.write(`.proofspec/dispatch/${task}/state`, 'building')
  }
  const sessions = [...input.live]
  return planOf(await schedule({
    cwd: repo.root,
    schedule: fakeActions({
      startSession: async task => { sessions.push(task) },
      countSessions: async counts => sessions.filter(counts).length,
    }),
  }))
}

// Requirement: Test-refactor TASKs and other TASKs keep separate shares of the sessions
// Scenario: Each kind of TASK fills its own share and no more
// GIVEN four sessions of which two are kept for test refactors, and three ready TASKs of each kind
// WHEN a scheduling pass runs
// THEN two of each kind start, and the third of each kind is deferred
it('starts each kind of TASK up to its own share', async () => {
  const plan = await passOver({
    settings: { maxSessions: 4, testRefactorSessions: 2 },
    refactors: ['a1', 'a2', 'a3'],
    others: ['b1', 'b2', 'b3'],
    live: [],
  })

  expect(plan.started).toEqual(['a1', 'a2', 'b1', 'b2'])
  expect(plan.deferred).toEqual(['a3', 'b3'])
})

// Requirement: Test-refactor TASKs and other TASKs keep separate shares of the sessions
// Scenario: A share with a free session does not lend it to the other kind
// GIVEN one kind's share full of live sessions, the other kind's share empty, and one more
//      ready TASK of the full kind — for each of the two kinds
// WHEN a scheduling pass runs
// THEN the ready TASK is deferred
it('does not lend a free session across shares', async () => {
  const settings = { maxSessions: 4, testRefactorSessions: 1 }

  const refactorsFull = await passOver({ settings, refactors: ['a1', 'a2'], others: [], live: ['a1'] })
  expect(refactorsFull).toMatchObject({ started: [], deferred: ['a2'] })

  const othersFull = await passOver({ settings, refactors: [], others: ['b1', 'b2', 'b3', 'b4'], live: ['b1', 'b2', 'b3'] })
  expect(othersFull).toMatchObject({ started: [], deferred: ['b4'] })
})

// Requirement: Test-refactor TASKs and other TASKs keep separate shares of the sessions
// Scenario: A live session whose TASK left the queue counts against the other TASKs' share
// GIVEN two sessions, one kept for test refactors, a live session whose TASK is not on the
//      queue, and one ready TASK of each kind
// WHEN a scheduling pass runs
// THEN the test refactor starts and the other TASK is deferred
it('counts a session with no queue entry against the other TASKs', async () => {
  const plan = await passOver({
    settings: { maxSessions: 2, testRefactorSessions: 1 },
    refactors: ['a1'],
    others: ['b1'],
    live: ['gone'],
  })

  expect(plan).toMatchObject({ started: ['a1'], deferred: ['b1'] })
})

// Requirement: Test-refactor TASKs and other TASKs keep separate shares of the sessions
// Scenario: With no testRefactorSessions, all TASKs share one pool
// GIVEN a settings file with two sessions and no testRefactorSessions, two ready test
//      refactors, and one other ready TASK
// WHEN a scheduling pass runs
// THEN the two test refactors take both sessions and the other TASK is deferred
it('shares one pool when the settings file names no split', async () => {
  const plan = await passOver({ settings: { maxSessions: 2 }, refactors: ['a1', 'a2'], others: ['b1'], live: [] })

  expect(plan).toMatchObject({ started: ['a1', 'a2'], deferred: ['b1'] })
})

// Requirement: No executor session starts once the live-session bound is reached
// Scenario: A ready TASK with no countSessions action given cannot run the pass
// GIVEN a queued, ready TASK
// WHEN a scheduling pass runs with a startSession action but no countSessions action
// THEN the pass reports it cannot run — a pass that cannot count live sessions cannot honor
//      the bound, and dispatching unbounded is not a failure it is allowed to swallow
it('cannot run a pass with a ready TASK and no countSessions action', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })

  // Every other action given, so the refusal can only be pinned on the missing countSessions.
  const outcome = await schedule({
    cwd: repo.root,
    schedule: {
      startSession: async () => {},
      judge: async () => ({ kind: 'resolved' }),
      notifyHuman: async () => {},
    },
  })

  expect(outcome.kind).toBe('cannot-run')
  expect(outcome).toEqual({ kind: 'cannot-run', reason: expect.stringContaining('countSessions') })
})

// Requirement: A scheduling pass is triggered by events, not a resident process or a timer
// Scenario: A pass over an empty queue answers with nothing to do, needing no actions at all
// GIVEN a repository with no TASK in the queue
// WHEN a scheduling pass runs with no actions given at all
// THEN it succeeds, reporting nothing to do
it('reports nothing to do for an empty queue, needing no actions at all', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })

  const outcome = await schedule({ cwd: repo.root })

  expect(outcome.kind).toBe('scheduled')
  expect(renderAnswer(outcome)).toContain('nothing to do')
})
