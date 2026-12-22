import type { Manifest, TaskState } from './types.ts'

/** One TASK with its MANIFEST already standing and its state already read. */
export type TaskRecord = {
  readonly task: string
  readonly manifest: Manifest
  readonly state: TaskState
}

/** What an in-flight TASK is measured against: its own branch, and the revision to merge-base it with. */
export type TaskBasis = {
  readonly task: string
  readonly manifest: Manifest
  readonly against: string
}

/**
 * Decides, for every in-flight TASK, which revision its edges are measured relative to: the
 * TASK's own TARGET_BRANCH, always. A blocked TASK's branch is cut from its TARGET_BRANCH like
 * any other — the hold decides when the TASK may start, not where its branch begins — so the
 * merge-base with it is where every TASK's own history begins alike. A TASK whose own
 * state has reached merged is not read at all: it has nothing left to place on a graph of
 * what is still in flight.
 *
 * A `blocked` naming TASKs the queue does not hold changes none of that: the TASK's own
 * branch is real and readable, so it is measured like any other, and each dangling name
 * surfaces as a problem of that TASK's own when the graph is drawn.
 *
 * `baseBranch` is the name the project's settings file gives the BASE_BRANCH, read by the
 * caller where the settings live. It is the TARGET_BRANCH of a TASK that names no target.
 * Whether a named target still exists is git's to answer, and the caller's to ask.
 */
export function basesFor(tasks: readonly TaskRecord[], baseBranch: string): readonly TaskBasis[] {
  return tasks
    .filter(one => one.state === 'in-flight')
    .map(one => ({ task: one.task, manifest: one.manifest, against: revisionOf(one.manifest, baseBranch) }))
}

function revisionOf(manifest: Manifest, baseBranch: string): string {
  return manifest.target === undefined ? baseBranch : localBranchRef(manifest.target)
}

/** A local branch by its full ref. git reads a bare name as a tag first, so a tag sharing a
 *  target's name would otherwise be read in the branch's place. */
export function localBranchRef(name: string): string {
  return `refs/heads/${name}`
}
