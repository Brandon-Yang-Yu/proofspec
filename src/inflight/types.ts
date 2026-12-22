/**
 * What `inflight` reads and answers. It reads no files and shells no git itself — `cli` hands
 * it strings for a MANIFEST and a state word, and the revisions git already resolved; this is
 * everything past that: what a TASK's own state means, and how in-flight TASK relate.
 */

/** The JSON hand-off a TASK's own worktree carries. `blocked` is present only when the TASK
 *  waits behind other TASKs: one entry per TASK it waits for, each with the reason its MANIFEST
 *  argues for that wait. It is never an empty list: `readManifest` refuses one, because a TASK
 *  with nothing to wait for leaves the field out. Absent, nothing holds the TASK back.
 *
 *  `target` names the local branch that is the TASK's TARGET_BRANCH. Absent, the TASK names
 *  none and its TARGET_BRANCH is the BASE_BRANCH, which is how every older MANIFEST reads. */
export type Manifest = {
  readonly intentRef: string
  readonly branch: string
  readonly blocked?: readonly [BlockedBy, ...BlockedBy[]]
  readonly target?: string
}

/** A MANIFEST that stands, or the reason it does not. */
export type ManifestRead =
  | { readonly ok: true; readonly manifest: Manifest }
  | { readonly ok: false; readonly reason: string }

/** A TASK's state, read literally: the one word this tool knows as done, and everything else. */
export type TaskState = 'merged' | 'in-flight'

/** One CAPABILITY_FILE or TERM a TASK's branch stands on. */
export type Node =
  | { readonly kind: 'capability'; readonly name: string }
  | { readonly kind: 'term'; readonly name: string }

/** One TASK-to-TASK edge a `blocked` entry records: which TASK this one waits behind, and
 *  the reason it waits. A manifest fact, verified in git by nobody. */
export type BlockedBy = { readonly task: string; readonly reason: string }

/**
 * One TASK as the graph answers it: its writes and reopened edges, one blockedBy edge per
 * entry its MANIFEST's `blocked` records, and one problem per thing about it that did not
 * hold. `problems` ride beside the edges rather than replacing them, because a TASK whose
 * branch reads fine but whose `blocked` names TASKs the queue does not hold is still a TASK
 * whose edges are real.
 */
export type TaskEntry = {
  readonly task: string
  readonly writes: readonly Node[]
  readonly reopened: readonly Node[]
  readonly blockedBy: readonly BlockedBy[]
  readonly problems: readonly string[]
}

/** A CAPABILITY_FILE or TERM two or more in-flight TASK are attached to, naming each once. */
export type Relationship = { readonly node: Node; readonly tasks: readonly string[] }

/** What `inflight` answers: every TASK's edges, and the relationships between them. */
export type Graph = {
  readonly tasks: readonly TaskEntry[]
  readonly relationships: readonly Relationship[]
}
