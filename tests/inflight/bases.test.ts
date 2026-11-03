// Capability: inflight

import { afterEach, expect, it } from 'vitest'
import { inflight } from '../../src/cli/index.ts'
import type { Outcome } from '../../src/cli/index.ts'
import { basesFor, computeGraph } from '../../src/inflight/index.ts'
import type { TaskRecord } from '../../src/inflight/index.ts'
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

// Requirement: The graph reads each in-flight TASK from the BASE_BRANCH
// Scenario: A TASK carrying no `blocked` is read from its merge-base with the BASE_BRANCH
// GIVEN a TASK whose MANIFEST carries no `blocked`
// WHEN the graph decides what to measure it against
// THEN it is measured from the merge-base of its branch with the BASE_BRANCH
it('reads a TASK carrying no blocked from its merge-base with the BASE_BRANCH', async () => {
  const bases = basesFor([record('a')], 'trunk')

  expect(bases).toEqual([
    { task: 'a', manifest: record('a').manifest, against: 'trunk' },
  ])

  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n', 'specs/moved.md': '# moved\n' })
  await enterTask(repo, 'a', { edit: 'specs/cli.md' })
  expect(await writesAfterTheBaseMovedOn(repo, 'a')).toEqual(['cli'])
})

// Requirement: The graph reads each in-flight TASK from the BASE_BRANCH
// Scenario: A TASK whose `blocked` names a TASK that has merged is read from the BASE_BRANCH
// GIVEN a TASK blocked on a TASK whose own state has reached merged
// WHEN the graph decides what to measure it against
// THEN it is measured from its merge-base with the BASE_BRANCH, not from the merged TASK's
//      branch
it('reads a TASK whose blocked names a merged TASK from the BASE_BRANCH', async () => {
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
})

// Requirement: The graph reads each in-flight TASK from the BASE_BRANCH
// Scenario: A TASK whose `blocked` names TASKs the queue does not hold carries one named
//           problem for each
// GIVEN a TASK whose `blocked` lists one TASK the queue holds and two names the queue holds
//       no record of
// WHEN the graph decides what to measure it against, and is computed
// THEN it is measured from its merge-base with the BASE_BRANCH like any other, and carries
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
})

// Requirement: The graph reads each in-flight TASK from the BASE_BRANCH
// Scenario: A TASK whose own state has reached merged is not read into the graph at all
// GIVEN a TASK whose own state has reached merged
// WHEN the graph decides what to measure
// THEN that TASK is absent from what is measured
it('does not read a merged TASK into the graph at all', () => {
  const bases = basesFor([record('a', { state: 'merged' }), record('b')], 'trunk')

  expect(bases.map(one => one.task)).toEqual(['b'])
})
