import { MERGEABLE } from './types.ts'
import type { MergeCandidate } from './types.ts'

/**
 * Requirement: A scheduling pass rewrites a mergeable TASK's state to merged once its branch
 * has landed in its TARGET_BRANCH
 *
 * Which TASKs this pass settles: exactly the ones whose word is `mergeable` — the executor's
 * own claim the work is done — and whose branch git confirms has landed in its TARGET_BRANCH.
 * Each condition covers the other's blind spot: a branch is an ancestor of its TARGET_BRANCH
 * from the moment it is cut, so ancestry alone would settle a TASK before any work happened,
 * and `mergeable` alone is only a claim. Whether a branch has landed is git's question, not
 * this module's, so it arrives as a predicate the caller answers fresh from git on every
 * pass — never a cached ancestry of this rule's own. The predicate is handed the whole
 * candidate, because two TASKs may have different TARGET_BRANCHes.
 */
export async function tasksToMerge(
  tasks: readonly MergeCandidate[],
  hasLanded: (task: MergeCandidate) => Promise<boolean>,
): Promise<readonly string[]> {
  const settled: string[] = []
  for (const task of tasks) {
    if (task.word !== MERGEABLE) continue
    if (!(await hasLanded(task))) continue
    settled.push(task.task)
  }
  return settled
}
