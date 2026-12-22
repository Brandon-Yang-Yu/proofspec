// Capability: inflight

import { afterEach, expect, it } from 'vitest'
import { inflight } from '../../src/cli/index.ts'
import type { Outcome } from '../../src/cli/index.ts'
import { basesFor, computeGraph } from '../../src/inflight/index.ts'
import type { Manifest, TaskEntry, TaskRecord } from '../../src/inflight/index.ts'
import { cleanupRepos, enterTask, makeGitRepo } from '../cli/support.ts'
import type { GitRepo } from '../cli/support.ts'

afterEach(cleanupRepos)

function record(task: string, options: Partial<TaskRecord> = {}): TaskRecord {
  return {
    task,
    state: 'in-flight',
    manifest: { intentRef: 'docs/x.md', branch: `work/${task}` },
    ...options,
  }
}

/**
 * What the graph says a TASK writes once the BASE_BRANCH has moved on past the point the TASK's
 * branch was cut. Measured from the merge-base it is the TASK's own edit alone; a diff straight
 * against the BASE_BRANCH's tip would also report the file only the BASE_BRANCH changed.
 */
async function writesAfterTheBaseMovedOn(repo: GitRepo, task: string): Promise<readonly string[]> {
  await repo.write('specs/moved.md', '# moved\n\nchanged on the BASE_BRANCH alone\n')
  await repo.git(['add', 'specs/moved.md'])
  await repo.git(['commit', '-m', 'the BASE_BRANCH moves on'])
  const outcome: Outcome = await inflight({ cwd: repo.root })
  if (outcome.kind !== 'inflight') throw new Error(`expected an inflight report, got ${outcome.kind}`)
  const entry = outcome.report.tasks.find(one => one.task === task)
  return (entry?.writes ?? []).map(node => node.name)
}

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: A TASK carrying no `blocked` is read from its merge-base with its TARGET_BRANCH
// GIVEN a TASK whose MANIFEST carries no `blocked`
// WHEN the graph decides what to measure it against
// THEN it is measured from the merge-base of its branch with its TARGET_BRANCH
it('reads a TASK carrying no blocked from its merge-base with its TARGET_BRANCH', async () => {
  const bases = basesFor([record('a')], 'trunk')

  expect(bases).toEqual([
    { task: 'a', manifest: record('a').manifest, against: 'trunk' },
  ])

  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n', 'specs/moved.md': '# moved\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  expect(await writesAfterTheBaseMovedOn(repo, 'a')).toEqual(['cli'])

  const targeting = await makeEpicRepo()
  await enterTargetingTask(targeting, 'a', { edit: 'specs/own.md', target: 'epic/parser' })
  await commitOn(targeting, 'epic/parser', 'specs/epic-late.md')
  expect(await entryOf(targeting, 'a')).toMatchObject(writesOnly('own'))
})

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: A TASK whose `blocked` names a TASK that has merged is read from its TARGET_BRANCH
// GIVEN a TASK blocked on a TASK whose own state has reached merged
// WHEN the graph decides what to measure it against
// THEN it is measured from its merge-base with its TARGET_BRANCH, not from the merged TASK's
//      branch
it('reads a TASK whose blocked names a merged TASK from its TARGET_BRANCH', async () => {
  const target = record('a', { state: 'merged' })
  const dependent = record('b', {
    manifest: { intentRef: 'docs/y.md', branch: 'work/b', blocked: [{ task: 'a', reason: "needs a's parser" }] },
  })

  const bases = basesFor([target, dependent], 'trunk')

  expect(bases.find(one => one.task === 'b')).toEqual({
    task: 'b',
    manifest: dependent.manifest,
    against: 'trunk',
  })

  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n', 'specs/moved.md': '# moved\n', 'specs/own.md': '# own\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', { edit: 'specs/own.md', blocked: [{ task: 'a', reason: "needs a's parser" }] })
  await repo.write('.proofspec/dispatch/a/state', 'merged')
  expect(await writesAfterTheBaseMovedOn(repo, 'b')).toEqual(['own'])

  const blocked: Manifest['blocked'] = [{ task: 'a', reason: "needs a's parser" }]
  const targeting = await makeEpicRepo()
  await enterTask(targeting, 'a', { edit: 'specs/cli.md' })
  await enterTargetingTask(targeting, 'b', { edit: 'specs/own.md', target: 'epic/parser', blocked })
  await targeting.write('.proofspec/dispatch/a/state', 'merged')
  await commitOn(targeting, 'epic/parser', 'specs/epic-late.md')
  expect(await entryOf(targeting, 'b')).toMatchObject({ ...writesOnly('own'), blockedBy: blocked })
})

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: A TASK whose `blocked` names TASKs the queue does not hold carries one named problem for each
// GIVEN a TASK whose `blocked` lists one TASK the queue holds and two names the queue holds
//       no record of
// WHEN the graph decides what to measure it against, and is computed
// THEN it is measured from its merge-base with its TARGET_BRANCH like any other, and carries
//      exactly two named problems, one naming each name the queue does not hold, and none
//      naming the TASK the queue holds
it('carries one named problem for each name in blocked the queue does not hold', async () => {
  const keeper = record('keeper')
  const dependent = record('b', {
    manifest: {
      intentRef: 'docs/y.md',
      branch: 'work/b',
      blocked: [
        { task: 'keeper', reason: "needs keeper's parser" },
        { task: 'ghost-one', reason: 'needs it' },
        { task: 'ghost-two', reason: 'needs it too' },
      ],
    },
  })

  const bases = basesFor([keeper, dependent], 'trunk')
  expect(bases.find(one => one.task === 'b')).toEqual({
    task: 'b',
    manifest: dependent.manifest,
    against: 'trunk',
  })

  const graph = computeGraph({
    changes: [
      { task: 'keeper', editedCapabilities: [], changedTerms: [], blockedBy: [] },
      { task: 'b', editedCapabilities: [], changedTerms: [], blockedBy: dependent.manifest.blocked ?? [] },
    ],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['keeper', 'b'],
  })
  const problems = graph.tasks.find(one => one.task === 'b')?.problems ?? []
  expect(problems).toHaveLength(2)
  expect(problems.filter(problem => problem.includes('ghost-one'))).toHaveLength(1)
  expect(problems.filter(problem => problem.includes('ghost-two'))).toHaveLength(1)
  expect(problems.some(problem => problem.includes('keeper'))).toBe(false)
  expect(problems.some(problem => problem.includes('ghost-one') && problem.includes('ghost-two'))).toBe(false)

  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n', 'specs/moved.md': '# moved\n', 'specs/own.md': '# own\n' })
  await enterTask(repo, 'keeper', { edit: 'specs/cli.md' })
  await enterTask(repo, 'b', {
    edit: 'specs/own.md',
    blocked: [
      { task: 'keeper', reason: "needs keeper's parser" },
      { task: 'ghost-one', reason: 'needs it' },
      { task: 'ghost-two', reason: 'needs it too' },
    ],
  })
  expect(await writesAfterTheBaseMovedOn(repo, 'b')).toEqual(['own'])

  const targeting = await makeEpicRepo()
  await enterTask(targeting, 'keeper', { edit: 'specs/cli.md' })
  await enterTargetingTask(targeting, 'b', {
    edit: 'specs/own.md',
    target: 'epic/parser',
    blocked: dependent.manifest.blocked,
  })
  await commitOn(targeting, 'epic/parser', 'specs/epic-late.md')
  const entry = await entryOf(targeting, 'b')
  expect(entry.problems).toEqual([expect.stringContaining('ghost-one'), expect.stringContaining('ghost-two')])
  expect(entry.writes).toEqual([{ kind: 'capability', name: 'own' }])
})

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: A TASK whose own state has reached merged is not read into the graph at all
// GIVEN a TASK whose own state has reached merged
// WHEN the graph decides what to measure
// THEN that TASK is absent from what is measured
it('does not read a merged TASK into the graph at all', () => {
  const bases = basesFor([record('a', { state: 'merged' }), record('b')], 'trunk')

  expect(bases.map(one => one.task)).toEqual(['b'])
})

/** Commits a change to one file on a branch, creating the branch from `main` when it is new. */
async function commitOn(repo: GitRepo, branch: string, path: string): Promise<void> {
  const isNew = (await repo.git(['branch', '--list', branch])) === ''
  await repo.git(isNew ? ['checkout', '-b', branch, 'main'] : ['checkout', branch])
  await repo.write(path, `${await repo.read(path)}\nchanged on ${branch}\n`)
  await repo.git(['add', path])
  await repo.git(['commit', '-m', `${branch}: edit ${path}`])
  await repo.git(['checkout', 'main'])
}

/** A repository whose `epic/parser` holds work the BASE_BRANCH does not. */
async function makeEpicRepo(): Promise<GitRepo> {
  const repo = await makeGitRepo({
    'specs/cli.md': '# cli\n',
    'specs/epic-early.md': '# epic-early\n',
    'specs/epic-late.md': '# epic-late\n',
    'specs/own.md': '# own\n',
  })
  await commitOn(repo, 'epic/parser', 'specs/epic-early.md')
  return repo
}

/** Enters a TASK whose branch is cut from the branch its MANIFEST's `target` names. */
async function enterTargetingTask(
  repo: GitRepo,
  task: string,
  options: { readonly edit: string; readonly target: string; readonly blocked?: Manifest['blocked'] },
): Promise<void> {
  await enterTask(repo, task, { edit: options.edit, onto: options.target })
  await repo.write(
    `.proofspec/dispatch/${task}/MANIFEST`,
    JSON.stringify({ intentRef: 'docs/x.md', branch: `work/${task}`, target: options.target, blocked: options.blocked }),
  )
}

async function entryOf(repo: GitRepo, task: string): Promise<TaskEntry> {
  const outcome: Outcome = await inflight({ cwd: repo.root })
  if (outcome.kind !== 'inflight') throw new Error(`expected an inflight report, got ${JSON.stringify(outcome)}`)
  const entry = outcome.report.tasks.find(one => one.task === task)
  if (entry === undefined) throw new Error(`the graph holds no entry for ${task}`)
  return entry
}

/** An entry whose only edge is a write to one CAPABILITY_FILE, with nothing wrong about it. */
function writesOnly(capability: string): Partial<TaskEntry> {
  return { writes: [{ kind: 'capability', name: capability }], reopened: [], blockedBy: [], problems: [] }
}

const NO_EDGES: Partial<TaskEntry> = { writes: [], reopened: [], blockedBy: [] }

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: Two TASKs with different TARGET_BRANCHes are each read from their own
// GIVEN a queue holding a TASK whose `target` names a branch with work the BASE_BRANCH does not
//       hold, cut from that branch, and a TASK that names no `target`, cut from the BASE_BRANCH,
//       with both branches having moved on since
// WHEN the inflight command is run
// THEN each TASK's edges name only what its own branch changed, and neither TASK is charged with
//      work its TARGET_BRANCH holds
it('reads two TASKs with different TARGET_BRANCHes each from their own', async () => {
  const repo = await makeGitRepo({
    'specs/epic-early.md': '# epic-early\n',
    'specs/epic-late.md': '# epic-late\n',
    'specs/main-early.md': '# main-early\n',
    'specs/main-late.md': '# main-late\n',
    'specs/own-a.md': '# own-a\n',
    'specs/own-b.md': '# own-b\n',
  })
  await commitOn(repo, 'epic/parser', 'specs/epic-early.md')
  // Each branch holds work the other lacks before its TASK is cut, so a TASK read from the
  // other one's TARGET_BRANCH would be charged with it.
  await commitOn(repo, 'main', 'specs/main-early.md')
  await enterTargetingTask(repo, 'a', { edit: 'specs/own-a.md', target: 'epic/parser' })
  await enterTask(repo, 'b', { edit: 'specs/own-b.md' })
  await commitOn(repo, 'epic/parser', 'specs/epic-late.md')
  await commitOn(repo, 'main', 'specs/main-late.md')

  expect(await entryOf(repo, 'a')).toMatchObject(writesOnly('own-a'))
  expect(await entryOf(repo, 'b')).toMatchObject(writesOnly('own-b'))
})

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: A TASK whose TARGET_BRANCH does not exist carries a named problem, for that TASK alone
// GIVEN a queue holding a TASK whose `target` names a branch that has been deleted, once with no
//       tag of that name and once with one, and another TASK whose TARGET_BRANCH exists
// WHEN the inflight command is run
// THEN the first TASK carries a problem naming the missing branch and no edge measured from the
//      BASE_BRANCH, and the other TASK's edges are answered with no problem
it.each([{ tagged: false }, { tagged: true }])(
  'carries a named problem for the one TASK whose TARGET_BRANCH does not exist (a tag of that name: $tagged)',
  async ({ tagged }) => {
    const repo = await makeGitRepo({
      'specs/epic.md': '# epic\n',
      'specs/own-a.md': '# own-a\n',
      'specs/own-b.md': '# own-b\n',
    })
    await commitOn(repo, 'epic/parser', 'specs/epic.md')
    await enterTargetingTask(repo, 'a', { edit: 'specs/own-a.md', target: 'epic/parser' })
    await enterTask(repo, 'b', { edit: 'specs/own-b.md' })
    await repo.git(['branch', '-D', 'epic/parser'])
    if (tagged) await repo.git(['tag', '--no-sign', 'epic/parser', 'work/a'])

    const missing = await entryOf(repo, 'a')
    expect(missing.problems.filter(problem => problem.includes('epic/parser'))).toHaveLength(1)
    expect(missing).toMatchObject(NO_EDGES)
    expect(await entryOf(repo, 'b')).toMatchObject(writesOnly('own-b'))
  },
)

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: A TASK that names no `target` carries a named problem when the BASE_BRANCH does not exist
// GIVEN a settings file whose baseBranch names a branch the repository does not have, a TASK that
//       names no `target`, and another TASK whose `target` names a branch that exists
// WHEN the inflight command is run
// THEN the first TASK carries a problem naming the missing branch and no edges, and the other TASK's
//      edges are answered with no problem
it('carries a named problem for a TASK naming no target when the BASE_BRANCH does not exist', async () => {
  const repo = await makeGitRepo({
    'specs/epic.md': '# epic\n',
    'specs/own-a.md': '# own-a\n',
    'specs/own-b.md': '# own-b\n',
  })
  await commitOn(repo, 'epic/parser', 'specs/epic.md')
  await enterTask(repo, 'a', { edit: 'specs/own-a.md' })
  await enterTargetingTask(repo, 'b', { edit: 'specs/own-b.md', target: 'epic/parser' })
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'absent-trunk' }))

  const missing = await entryOf(repo, 'a')
  expect(missing.problems.filter(problem => problem.includes('absent-trunk'))).toHaveLength(1)
  expect(missing).toMatchObject(NO_EDGES)
  expect(await entryOf(repo, 'b')).toMatchObject(writesOnly('own-b'))
})

// Requirement: The graph reads each in-flight TASK from its TARGET_BRANCH
// Scenario: A TASK whose `target` names both a branch and a tag is read from the branch
// GIVEN a TASK whose `target` names a local branch, and a tag of the same name on another commit
// WHEN the inflight command is run
// THEN the TASK's edges are those measured from the branch, and it carries no problem
it('reads a TASK whose target names both a branch and a tag from the branch', async () => {
  const repo = await makeGitRepo({ 'specs/epic.md': '# epic\n', 'specs/own.md': '# own\n' })
  await commitOn(repo, 'epic/parser', 'specs/epic.md')
  await enterTargetingTask(repo, 'a', { edit: 'specs/own.md', target: 'epic/parser' })
  // On the TASK's own tip, so that measuring from the tag would answer no edges at all.
  await repo.git(['tag', '--no-sign', 'epic/parser', 'work/a'])

  expect(await entryOf(repo, 'a')).toMatchObject(writesOnly('own'))
})
