// Capability: schedule

import { expect, it } from 'vitest'
import { tasksToMerge } from '../../src/schedule/index.ts'
import type { MergeCandidate } from '../../src/schedule/types.ts'

/** Every branch reported as landed unless named otherwise — the ancestry answer git owns,
 *  handed in so the two-condition rule itself can be proven without a repository. */
function landed(except: readonly string[] = []): (candidate: MergeCandidate) => Promise<boolean> {
  return async candidate => !except.includes(candidate.branch)
}

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A mergeable TASK whose branch has landed in its TARGET_BRANCH is named for settling
// GIVEN a TASK whose state word is mergeable, and whose branch is an ancestor of its TARGET_BRANCH
// WHEN the pass decides which TASKs it settles this pass
// THEN that TASK is named for settling
it('names a mergeable TASK whose branch has landed in its TARGET_BRANCH for settling', async () => {
  const settled = await tasksToMerge([{ task: 'a', word: 'mergeable', branch: 'work/a' }], landed())

  expect(settled).toEqual(['a'])
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A mergeable TASK whose branch has not landed in its TARGET_BRANCH is not named for settling
// GIVEN a TASK whose state word is mergeable, but whose branch is not an ancestor of its TARGET_BRANCH
// WHEN the pass decides which TASKs it settles this pass
// THEN that TASK is not named
it('does not name a mergeable TASK whose branch has not landed in its TARGET_BRANCH', async () => {
  const settled = await tasksToMerge([{ task: 'a', word: 'mergeable', branch: 'work/a' }], landed(['work/a']))

  expect(settled).toEqual([])
})

// Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch has landed in its TARGET_BRANCH
// Scenario: A landed branch alone does not settle a TASK whose word is not mergeable
// GIVEN a TASK whose branch is an ancestor of its TARGET_BRANCH, but whose state word is building, not mergeable
// WHEN the pass decides which TASKs it settles this pass
// THEN that TASK is not named — ancestry alone is never enough
it('does not settle a landed TASK whose word is not mergeable', async () => {
  const settled = await tasksToMerge([{ task: 'a', word: 'building', branch: 'work/a' }], landed())

  expect(settled).toEqual([])
})
