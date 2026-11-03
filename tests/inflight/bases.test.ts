// Capability: inflight

import { expect, it } from 'vitest'
import { basesFor, computeGraph } from '../../src/inflight/index.ts'
import type { TaskRecord } from '../../src/inflight/index.ts'

function record(task: string, options: Partial<TaskRecord> = {}): TaskRecord {
  return {
    task,
    state: 'in-flight',
    manifest: { intentRef: 'docs/x.md', branch: `work/${task}` },
    ...options,
  }
}

// Requirement: The graph reads each in-flight TASK from the BASE_BRANCH
// Scenario: A TASK carrying no `blocked` is read from its merge-base with the BASE_BRANCH
// GIVEN a TASK whose MANIFEST carries no `blocked`
// WHEN the graph decides what to measure it against
// THEN it is measured from the merge-base of its branch with the BASE_BRANCH
it('reads a TASK carrying no blocked from its merge-base with the BASE_BRANCH', () => {
  const bases = basesFor([record('a')], 'trunk')

  expect(bases).toEqual([
    { task: 'a', manifest: record('a').manifest, against: 'trunk' },
  ])
})

// Requirement: The graph reads each in-flight TASK from the BASE_BRANCH
// Scenario: A TASK whose `blocked` names a TASK that has merged is read from the BASE_BRANCH
// GIVEN a TASK blocked on a TASK whose own state has reached merged
// WHEN the graph decides what to measure it against
// THEN it is measured from its merge-base with the BASE_BRANCH, not from the merged TASK's
//      branch
it('reads a TASK whose blocked names a merged TASK from the BASE_BRANCH', () => {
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
it('carries one named problem for each name in blocked the queue does not hold', () => {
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
