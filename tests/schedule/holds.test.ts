// Capability: schedule

import { expect, it } from 'vitest'
import type { TaskRecord } from '../../src/inflight/index.ts'
import { holdStatusFor } from '../../src/schedule/index.ts'

function record(task: string, options: Partial<TaskRecord> = {}): TaskRecord {
  return {
    task,
    state: 'in-flight',
    manifest: { intentRef: 'docs/x.md', branch: `work/${task}` },
    ...options,
  }
}

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK whose `blocked` names a still in-flight TASK is held
// GIVEN a TASK whose `blocked` names another TASK that is itself still in flight
// WHEN a scheduling pass reads the hold status
// THEN the TASK is held on the named TASK
it('holds a TASK whose `blocked` names a still in-flight TASK', () => {
  const target = record('a')
  const dependent = record('b', {
    manifest: { intentRef: 'docs/y.md', branch: 'work/b', blocked: [{ task: 'a', reason: "needs a's work" }] },
  })

  const statuses = holdStatusFor([target, dependent])

  expect(statuses).toEqual([{ kind: 'held', task: 'b', on: ['a'] }])
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK whose `blocked` names a merged TASK is released
// GIVEN a TASK whose `blocked` names a TASK whose own state has reached merged
// WHEN a scheduling pass reads the hold status
// THEN the TASK is released, not held
it('releases a TASK once the named TASK has merged', () => {
  const target = record('a', { state: 'merged' })
  const dependent = record('b', {
    manifest: { intentRef: 'docs/y.md', branch: 'work/b', blocked: [{ task: 'a', reason: "needs a's work" }] },
  })

  const statuses = holdStatusFor([target, dependent])

  expect(statuses).toEqual([{ kind: 'released', task: 'b' }])
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK whose `blocked` names a TASK absent from the queue entirely is released
// GIVEN a TASK whose `blocked` names a TASK the queue holds no record of at all
// WHEN a scheduling pass reads the hold status
// THEN the TASK is released, not held
it('releases a TASK whose `blocked` names a TASK not in the queue at all', () => {
  const dependent = record('b', {
    manifest: { intentRef: 'docs/y.md', branch: 'work/b', blocked: [{ task: 'ghost', reason: 'needs it' }] },
  })

  const statuses = holdStatusFor([dependent])

  expect(statuses).toEqual([{ kind: 'released', task: 'b' }])
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK carrying no `blocked` carries no hold status at all
// GIVEN a TASK whose MANIFEST carries no `blocked`
// WHEN a scheduling pass reads the hold status
// THEN that TASK is absent from the hold statuses — there is nothing to hold it on
it('carries no hold status for a TASK with no `blocked`', () => {
  const statuses = holdStatusFor([record('a')])

  expect(statuses).toEqual([])
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK blocked on two TASKs stays held while one is still in flight, though the other has merged
// GIVEN a TASK whose `blocked` lists two TASKs, one whose own state has reached merged and one still in flight
// WHEN a scheduling pass reads the hold status
// THEN the TASK is held
it('holds a TASK while one of the two TASKs it names is still in flight', () => {
  const landed = record('a', { state: 'merged' })
  const live = record('c')
  const dependent = record('b', {
    manifest: {
      intentRef: 'docs/y.md',
      branch: 'work/b',
      blocked: [
        { task: 'a', reason: "needs a's work" },
        { task: 'c', reason: "needs c's work" },
      ],
    },
  })

  const statuses = holdStatusFor([landed, live, dependent])

  expect(statuses).toEqual([{ kind: 'held', task: 'b', on: ['c'] }])
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK is held whichever of its entries names the TASK still in flight
// GIVEN two TASKs blocked on the same pair, one merged and one still in flight, the one listing the in-flight TASK first and the other listing it last
// WHEN a scheduling pass reads the hold status
// THEN both TASKs are held
it('holds a TASK whether the still in-flight TASK it names comes first or last', () => {
  const landed = record('a', { state: 'merged' })
  const live = record('c')
  const liveFirst = record('b', {
    manifest: {
      intentRef: 'docs/y.md',
      branch: 'work/b',
      blocked: [
        { task: 'c', reason: "needs c's work" },
        { task: 'a', reason: "needs a's work" },
      ],
    },
  })
  const liveLast = record('d', {
    manifest: {
      intentRef: 'docs/z.md',
      branch: 'work/d',
      blocked: [
        { task: 'a', reason: "needs a's work" },
        { task: 'c', reason: "needs c's work" },
      ],
    },
  })

  const statuses = holdStatusFor([landed, live, liveFirst, liveLast])

  expect(statuses).toEqual([
    { kind: 'held', task: 'b', on: ['c'] },
    { kind: 'held', task: 'd', on: ['c'] },
  ])
})

// Requirement: A TASK is held while any TASK it names is still live
// Scenario: A TASK blocked on several TASKs is released once every one of them is no longer live
// GIVEN a TASK whose `blocked` lists one TASK whose own state has reached merged and one name the queue holds no record of
// WHEN a scheduling pass reads the hold status
// THEN the TASK is released, not held
it('releases a TASK once every TASK it names has merged or is not in the queue', () => {
  const landed = record('a', { state: 'merged' })
  const dependent = record('b', {
    manifest: {
      intentRef: 'docs/y.md',
      branch: 'work/b',
      blocked: [
        { task: 'a', reason: "needs a's work" },
        { task: 'ghost', reason: 'needs it' },
      ],
    },
  })

  const statuses = holdStatusFor([landed, dependent])

  expect(statuses).toEqual([{ kind: 'released', task: 'b' }])
})
