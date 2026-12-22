// Capability: handoff

import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runEnqueueTask } from '../../src/handoff/extension.ts'
import type { EnqueueTaskInput, EnqueueTaskResult } from '../../src/handoff/extension.ts'
import { cleanupRepos, makeGitRepo } from '../cli/support.ts'
import type { GitRepo } from '../cli/support.ts'

afterEach(cleanupRepos)

// Not `main`, which also exists in every fixture: a comparison that assumed the default name
// instead of reading the settings file would give a different answer.
const BASE_BRANCH = 'trunk'
const FIRST_RELEASE = 'release-one'
const SECOND_RELEASE = 'release-two'
const SETTINGS_FILE = join('.proofspec', 'config.json')

/** The `target` part of a call or a MANIFEST: empty when the TASK names none. */
type NamedTarget = { readonly target?: string }

const NAMES_NONE: NamedTarget = {}
const NAMES_BASE: NamedTarget = { target: BASE_BRANCH }
const NAMES_FIRST: NamedTarget = { target: FIRST_RELEASE }
const NAMES_SECOND: NamedTarget = { target: SECOND_RELEASE }

async function makeRepoWithBranches(): Promise<GitRepo> {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  for (const branch of [BASE_BRANCH, FIRST_RELEASE, SECOND_RELEASE]) await repo.git(['branch', branch])
  await repo.write(SETTINGS_FILE, JSON.stringify({ baseBranch: BASE_BRANCH }))
  return repo
}

async function breakSettings(repo: GitRepo): Promise<void> {
  await repo.write(SETTINGS_FILE, '{ not json')
}

function manifestText(task: string, named: { readonly target?: unknown }): string {
  return JSON.stringify({ intentRef: 'docs/x.md', branch: `work/${task}`, ...named })
}

/** Stands a TASK on the queue; leaving `manifest` out leaves the entry without that file. */
async function standOnQueue(
  repo: GitRepo,
  task: string,
  entry: { readonly word: string; readonly manifest?: string },
): Promise<void> {
  const dir = `.proofspec/dispatch/${task}`
  await repo.write(`${dir}/state`, entry.word)
  if (entry.manifest !== undefined) await repo.write(`${dir}/MANIFEST`, entry.manifest)
}

function callFor(task: string, named: NamedTarget, blockers: readonly string[] = []): EnqueueTaskInput {
  const call = { task, intentRef: 'docs/x.md', branch: `work/${task}`, ...named }
  if (blockers.length === 0) return call
  return { ...call, blocked: blockers.map(blocker => ({ task: blocker, reason: 'waits behind its landing' })) }
}

/** Makes each call in turn. No action is wired, so a pass that follows can start no session. */
async function enqueueEach(repo: GitRepo, calls: readonly EnqueueTaskInput[]): Promise<readonly EnqueueTaskResult[]> {
  const results: EnqueueTaskResult[] = []
  for (const call of calls) results.push(await runEnqueueTask(repo.root, call, {}))
  return results
}

/** The reason of each refusal, with a marker where a call was not refused at all. */
function refusalsOf(results: readonly EnqueueTaskResult[]): readonly string[] {
  return results.map(result => (result.ok ? '(not refused)' : result.reason))
}

// Each cause is held to the STANDARD's own words for it and no more of the sentence, so that one
// catch-all refusal, or one that names the wrong cause, does not pass for all of them.
const NOT_A_LOCAL_BRANCH = /not a local branch/i
const ITS_OWN_BRANCH = /own `?branch/i
const A_DIFFERENT_TARGET = /different target/i

function refusalsMatching(count: number, pattern: RegExp): readonly unknown[] {
  return Array.from({ length: count }, () => expect.stringMatching(pattern))
}

/** The calls whose TASK has anything standing on the queue, even an entry half written. */
async function tasksWithAnEntry(repo: GitRepo, calls: readonly EnqueueTaskInput[]): Promise<readonly string[]> {
  const found: string[] = []
  for (const { task } of calls) {
    const stands = await access(join(repo.root, '.proofspec', 'dispatch', task)).then(() => true, () => false)
    if (stands) found.push(task)
  }
  return found
}

async function expectEachQueued(repo: GitRepo, calls: readonly EnqueueTaskInput[]): Promise<void> {
  const results = await enqueueEach(repo, calls)

  expect(results).toEqual(calls.map(({ task }) => expect.objectContaining({ ok: true, task })))
  for (const { task } of calls) {
    expect(await repo.read(`.proofspec/dispatch/${task}/state`), task).toBe('queued')
  }
}

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A target no local branch has the name of is refused, naming why
// GIVEN calls for a TASK the queue does not hold whose target is, in turn, a name nothing in the
//       repository has, a name only a remote's branch has, and an empty string
// WHEN enqueue_task is called with each
// THEN each is refused as a value saying the target is not a local branch, and no queue entry
//      exists for the TASK
it('refuses a target no local branch has the name of', async () => {
  const repo = await makeRepoWithBranches()
  await repo.git(['update-ref', 'refs/remotes/origin/remote-only', 'main'])
  const calls = [
    callFor('names-nothing', { target: 'no-such-name' }),
    callFor('names-remote', { target: 'remote-only' }),
    // The spelling git itself resolves, so a check that only asked for a revision would take it.
    callFor('names-remote-in-full', { target: 'origin/remote-only' }),
    callFor('names-empty', { target: '' }),
    // Where the disk ignores letter case, git's own lookup of one name takes this for the branch.
    callFor('names-another-case', { target: FIRST_RELEASE.toUpperCase() }),
    // A pattern the branches match, so a check that listed by it would take it for one of them.
    callFor('names-a-pattern', { target: 'release-*' }),
  ]

  const results = await enqueueEach(repo, calls)

  expect(refusalsOf(results)).toEqual(refusalsMatching(calls.length, NOT_A_LOCAL_BRANCH))
  expect(await tasksWithAnEntry(repo, calls)).toEqual([])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A target naming a tag is refused
// GIVEN a repository holding a tag and no branch of that name, and a call whose target is that name
// WHEN enqueue_task is called
// THEN it is refused as a value saying the target is not a local branch, and no queue entry exists
//      for the TASK
it('refuses a target naming a tag', async () => {
  const repo = await makeRepoWithBranches()
  // Unsigned whatever the machine's own git signs by default, like the fixture's commits.
  await repo.git(['tag', '--no-sign', 'only-a-tag'])
  const calls = [callFor('new-task', { target: 'only-a-tag' })]

  const results = await enqueueEach(repo, calls)

  expect(refusalsOf(results)).toEqual(refusalsMatching(1, NOT_A_LOCAL_BRANCH))
  expect(await tasksWithAnEntry(repo, calls)).toEqual([])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A target naming a commit id is refused
// GIVEN a call whose target is the id of a commit a local branch stands at
// WHEN enqueue_task is called
// THEN it is refused as a value saying the target is not a local branch, and no queue entry exists
//      for the TASK
it('refuses a target naming a commit id', async () => {
  const repo = await makeRepoWithBranches()
  const commit = await repo.git(['rev-parse', FIRST_RELEASE])
  const calls = [callFor('new-task', { target: commit })]

  const results = await enqueueEach(repo, calls)

  expect(refusalsOf(results)).toEqual(refusalsMatching(1, NOT_A_LOCAL_BRANCH))
  expect(await tasksWithAnEntry(repo, calls)).toEqual([])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A target that is the TASK's own branch is refused
// GIVEN a call whose branch is a local branch, and whose target is that same branch
// WHEN enqueue_task is called
// THEN it is refused as a value saying the target is the TASK's own branch, and no queue entry
//      exists for the TASK
it("refuses a target that is the TASK's own branch", async () => {
  const repo = await makeRepoWithBranches()
  await repo.git(['branch', 'work/new-task'])
  const calls = [callFor('new-task', { target: 'work/new-task' })]

  const results = await enqueueEach(repo, calls)

  expect(refusalsOf(results)).toEqual(refusalsMatching(1, ITS_OWN_BRANCH))
  expect(await tasksWithAnEntry(repo, calls)).toEqual([])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A blocker still in flight with a different TARGET_BRANCH is refused, whichever of the two TASKs names a target
// GIVEN a blocker on the queue and still in flight, named second in the call's blocked after a TASK
//       with the same TARGET_BRANCH, where in turn only the new TASK names a target that is not the
//       BASE_BRANCH, only the blocker does, and the two name different ones
// WHEN enqueue_task is called
// THEN each call is refused as a value saying a blocker has a different TARGET_BRANCH, and no queue
//      entry exists for the new TASK
it('refuses a blocker still in flight with a different TARGET_BRANCH, whichever TASK names a target', async () => {
  const repo = await makeRepoWithBranches()
  await standOnQueue(repo, 'on-base', { word: 'building', manifest: manifestText('on-base', NAMES_NONE) })
  await standOnQueue(repo, 'on-first', { word: 'queued', manifest: manifestText('on-first', NAMES_FIRST) })
  await standOnQueue(repo, 'on-second', { word: 'mergeable', manifest: manifestText('on-second', NAMES_SECOND) })
  await standOnQueue(repo, 'has-merged', { word: 'merged', manifest: manifestText('has-merged', NAMES_FIRST) })
  const calls = [
    callFor('only-new-names', NAMES_FIRST, ['on-first', 'on-base']),
    callFor('only-blocker-names', NAMES_NONE, ['on-base', 'on-first']),
    callFor('both-name', NAMES_FIRST, ['on-first', 'on-second']),
    // A blocker that refuses nothing itself does not end the look at the ones after it.
    callFor('behind-a-merged-one', NAMES_FIRST, ['has-merged', 'on-second']),
    callFor('behind-an-absent-one', NAMES_FIRST, ['not-on-the-queue', 'on-second']),
  ]

  const results = await enqueueEach(repo, calls)

  expect(refusalsOf(results)).toEqual(refusalsMatching(calls.length, A_DIFFERENT_TARGET))
  expect(await tasksWithAnEntry(repo, calls)).toEqual([])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A blocker with the same TARGET_BRANCH is not refused, however each TASK came by it
// GIVEN a blocker on the queue and still in flight, where in turn only the new TASK names the
//       BASE_BRANCH as its target, only the blocker does, and both name the same other branch
// WHEN enqueue_task is called
// THEN each call queues the new TASK
it('does not refuse a blocker with the same TARGET_BRANCH, however each TASK came by it', async () => {
  const repo = await makeRepoWithBranches()
  await standOnQueue(repo, 'names-none', { word: 'building', manifest: manifestText('names-none', NAMES_NONE) })
  await standOnQueue(repo, 'names-base', { word: 'building', manifest: manifestText('names-base', NAMES_BASE) })
  await standOnQueue(repo, 'names-first', { word: 'building', manifest: manifestText('names-first', NAMES_FIRST) })

  await expectEachQueued(repo, [
    callFor('only-new-names', NAMES_BASE, ['names-none']),
    callFor('only-blocker-names', NAMES_NONE, ['names-base']),
    callFor('both-name', NAMES_FIRST, ['names-first']),
  ])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A blocker that has merged is not refused for its target
// GIVEN a blocker on the queue whose state word is merged, and whose TARGET_BRANCH is not the new
//       TASK's
// WHEN enqueue_task is called
// THEN the new TASK is queued
it('does not refuse a blocker that has merged for its target', async () => {
  const repo = await makeRepoWithBranches()
  await standOnQueue(repo, 'finished', { word: 'merged', manifest: manifestText('finished', NAMES_SECOND) })

  await expectEachQueued(repo, [callFor('new-task', NAMES_FIRST, ['finished'])])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A blocker the queue does not hold is not refused for its target
// GIVEN a call that names a target, and whose blocked names a TASK the queue does not hold
// WHEN enqueue_task is called
// THEN the new TASK is queued
it('does not refuse a blocker the queue does not hold for its target', async () => {
  const repo = await makeRepoWithBranches()

  await expectEachQueued(repo, [callFor('new-task', NAMES_FIRST, ['never-queued'])])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A blocker on the queue whose MANIFEST cannot be read is refused, naming the blocker
// GIVEN a blocker whose queue entry holds, in turn, no MANIFEST, a MANIFEST that is not valid JSON,
//       and one whose target is not a non-empty string, each once with a state word still in flight
//       and once with the state word merged
// WHEN enqueue_task is called for a new TASK that waits behind it, once naming a target and once
//      naming none
// THEN every call is refused as a value naming the blocker, and no queue entry exists for the new
//      TASK
it('refuses a blocker on the queue whose MANIFEST cannot be read, naming the blocker', async () => {
  const repo = await makeRepoWithBranches()
  const unreadable = [
    { blocker: 'without-manifest', manifest: undefined },
    { blocker: 'with-broken-json', manifest: '{ not json' },
    { blocker: 'with-number', manifest: manifestText('with-number', { target: 7 }) },
    { blocker: 'with-empty-name', manifest: manifestText('with-empty-name', { target: '' }) },
  ]
  const cases: { readonly blocker: string; readonly call: EnqueueTaskInput }[] = []
  for (const { blocker: kind, manifest } of unreadable) {
    for (const word of ['building', 'merged']) {
      const blocker = `${kind}-${word}`
      await standOnQueue(repo, blocker, manifest === undefined ? { word } : { word, manifest })
      // Numbered, not named after the blocker: a reason that named only the new TASK must not pass.
      cases.push({ blocker, call: callFor(`new-task-${cases.length}`, NAMES_FIRST, [blocker]) })
      cases.push({ blocker, call: callFor(`new-task-${cases.length}`, NAMES_NONE, [blocker]) })
    }
  }
  const calls = cases.map(({ call }) => call)

  const results = await enqueueEach(repo, calls)

  expect(refusalsOf(results)).toEqual(cases.map(({ blocker }) => expect.stringContaining(blocker)))
  expect(await tasksWithAnEntry(repo, calls)).toEqual([])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A settings file that cannot be read is refused, naming the file, when only one of the two TASKs names a target
// GIVEN a settings file that cannot be read, and a blocker on the queue and still in flight, where in
//       turn only the new TASK names a target and only the blocker does
// WHEN enqueue_task is called
// THEN each call is refused as a value naming the settings file, and no queue entry exists for the
//      new TASK
it('refuses a settings file that cannot be read when only one of the two TASKs names a target', async () => {
  const repo = await makeRepoWithBranches()
  await breakSettings(repo)
  await standOnQueue(repo, 'names-none', { word: 'building', manifest: manifestText('names-none', NAMES_NONE) })
  await standOnQueue(repo, 'names-first', { word: 'building', manifest: manifestText('names-first', NAMES_FIRST) })
  const calls = [
    callFor('only-new-names', NAMES_FIRST, ['names-none']),
    callFor('only-blocker-names', NAMES_NONE, ['names-first']),
  ]

  const results = await enqueueEach(repo, calls)

  expect(refusalsOf(results)).toEqual(calls.map(() => expect.stringContaining(SETTINGS_FILE)))
  expect(await tasksWithAnEntry(repo, calls)).toEqual([])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: A settings file that cannot be read refuses no call that does not need the BASE_BRANCH's name
// GIVEN a settings file that cannot be read, and calls where in turn neither the new TASK nor its
//       blocker names a target, both name the same one, the new TASK names a target and has no
//       blocked, only one of the two names a target but the blocker has merged, and the new TASK names
//       a target but the queue does not hold its blocker
// WHEN enqueue_task is called with each
// THEN each call queues the new TASK
it("refuses no call for an unreadable settings file when the BASE_BRANCH's name is not needed", async () => {
  const repo = await makeRepoWithBranches()
  await breakSettings(repo)
  await standOnQueue(repo, 'names-none', { word: 'building', manifest: manifestText('names-none', NAMES_NONE) })
  await standOnQueue(repo, 'names-first', { word: 'building', manifest: manifestText('names-first', NAMES_FIRST) })
  await standOnQueue(repo, 'merged-none', { word: 'merged', manifest: manifestText('merged-none', NAMES_NONE) })
  await standOnQueue(repo, 'merged-first', { word: 'merged', manifest: manifestText('merged-first', NAMES_FIRST) })

  await expectEachQueued(repo, [
    callFor('neither-names', NAMES_NONE, ['names-none']),
    callFor('both-name', NAMES_FIRST, ['names-first']),
    callFor('no-blocked', NAMES_FIRST),
    callFor('only-new-names', NAMES_FIRST, ['merged-none']),
    callFor('only-blocker-names', NAMES_NONE, ['merged-first']),
    callFor('blocker-not-held', NAMES_FIRST, ['never-queued']),
  ])
})

// Requirement: enqueue_task refuses a target it cannot build on, and a blocker with a different TARGET_BRANCH
// Scenario: Each of these refusals comes before the queue is asked to take the TASK
// GIVEN a TASK name already on the queue, and calls for it that each earn one of the five refusals:
//       a target that is not a local branch, a target that is the TASK's own branch, a blocker with
//       a different TARGET_BRANCH, a blocker whose MANIFEST cannot be read, and a settings file that
//       cannot be read when the comparison needs it
// WHEN enqueue_task is called with each
// THEN every refusal names its own cause and not the name already taken, and the existing entry is
//      unchanged
it('gives each of these refusals before the queue is asked to take the TASK', async () => {
  const repo = await makeRepoWithBranches()
  await repo.git(['branch', 'work/taken'])
  await standOnQueue(repo, 'taken', { word: 'building', manifest: manifestText('taken', NAMES_NONE) })
  await standOnQueue(repo, 'on-base', { word: 'building', manifest: manifestText('on-base', NAMES_NONE) })
  await standOnQueue(repo, 'on-second', { word: 'building', manifest: manifestText('on-second', NAMES_SECOND) })
  await standOnQueue(repo, 'broken-blocker', { word: 'building', manifest: '{ not json' })

  const withSettings = await enqueueEach(repo, [
    callFor('taken', { target: 'no-such-name' }),
    callFor('taken', { target: 'work/taken' }),
    callFor('taken', NAMES_FIRST, ['on-second']),
    callFor('taken', NAMES_FIRST, ['broken-blocker']),
  ])
  await breakSettings(repo)
  const withoutSettings = await enqueueEach(repo, [callFor('taken', NAMES_FIRST, ['on-base'])])

  const reasons = refusalsOf([...withSettings, ...withoutSettings])
  expect(reasons).toEqual([
    expect.stringMatching(NOT_A_LOCAL_BRANCH),
    expect.stringMatching(ITS_OWN_BRANCH),
    expect.stringMatching(A_DIFFERENT_TARGET),
    expect.stringContaining('broken-blocker'),
    expect.stringContaining(SETTINGS_FILE),
  ])
  expect(reasons.filter(reason => reason.includes('already in the queue'))).toEqual([])
  const entry = join(repo.root, '.proofspec', 'dispatch', 'taken')
  expect(await readFile(join(entry, 'MANIFEST'), 'utf8')).toBe(manifestText('taken', NAMES_NONE))
  expect(await readFile(join(entry, 'state'), 'utf8')).toBe('building')
})
