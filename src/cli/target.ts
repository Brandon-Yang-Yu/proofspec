import { realpath } from 'node:fs/promises'
import { localBranchRef } from '../inflight/index.ts'
import type { Manifest } from '../inflight/index.ts'
import { branchPointWith, checkedOutBranch, checkoutRootOf, git, isInWorkTree, mainCheckoutOf, publishedPointWith, verifiedRevision } from './git.ts'
import { readManifests } from './queue.ts'
import type { ManifestEntry } from './queue.ts'
import { worktreePathFor } from './session.ts'

/**
 * The one answer to "which branch is this TASK's TARGET_BRANCH, and does it exist". The settle,
 * the scheduling pass, and the diff base of `touched` and `impact` measure from what it answers.
 * The graph and the census ask it only whether the branch exists, and measure from the revision
 * `basesFor` names, which has to stay the same one.
 */

/** A branch as a person names it, and the revision git is asked about it by. The two differ for
 *  a named target: git reads a bare name as a tag before it reads it as a branch. */
type NamedBranch = { readonly name: string; readonly revision: string }

/** A TASK's TARGET_BRANCH, or the reason it cannot be measured against. The missing branch's
 *  own name rides beside the reason, for a caller that lists it. */
export type TargetRead =
  | ({ readonly ok: true } & NamedBranch)
  | { readonly ok: false; readonly name: string; readonly reason: string }

/**
 * The TARGET_BRANCH of the TASK whose MANIFEST this is. A named target that no local branch has
 * is refused, and never replaced by the BASE_BRANCH. A MANIFEST that names none is answered
 * without asking git, because the BASE_BRANCH may be any revision git can read; whoever goes on
 * to measure against one that is missing is told so by that git call.
 */
export async function resolveTarget(cwd: string, manifest: Pick<Manifest, 'target'>, baseBranch: string): Promise<TargetRead> {
  if (manifest.target === undefined) return { ok: true, name: baseBranch, revision: baseBranch }
  return await localBranch(cwd, manifest.target)
}

/** The local branch of exactly this name. The branches are listed and compared here, because on
 *  a disk that ignores letter case git answers a lookup of `T9` with the branch `t9`, and the
 *  two spellings would then pass for two different targets. */
export async function localBranch(cwd: string, name: string): Promise<TargetRead> {
  const revision = localBranchRef(name)
  const branches = await git(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads'])
  const found = branches?.split('\n').includes(revision) ?? false
  if (!found) return { ok: false, name, reason: `target "${name}" is not a local branch of this repository` }
  return { ok: true, name, revision }
}

/** The commit a change is measured from, or the reason there is none to measure from. */
export type DiffBaseRead = { readonly ok: true; readonly base: string } | { readonly ok: false; readonly reason: string }

/**
 * Where `touched` and `impact` measure a change from: the revision `--since` names, else where
 * the checked-out branch left the TARGET_BRANCH of the TASK it belongs to. A given `--since`
 * settles the question alone, so it still answers where the TARGET_BRANCH cannot be known.
 */
export async function diffBaseOf(options: {
  readonly cwd: string
  readonly since: string | undefined
  /** The BASE_BRANCH's name, as the project's settings file gives it. */
  readonly baseBranch: string
}): Promise<DiffBaseRead> {
  const { cwd, since, baseBranch } = options
  if (!(await isInWorkTree(cwd))) return { ok: false, reason: `${cwd} is not a git repository` }

  if (since !== undefined) {
    const base = await verifiedRevision(cwd, since)
    return base === undefined ? { ok: false, reason: `${since} is not a revision this repository has` } : { ok: true, base }
  }

  const target = await checkedOutTarget(cwd, baseBranch)
  if (!target.ok) return { ok: false, reason: `${target.reason}; name a revision with --since` }
  // Stepping back to a published tip is for the BASE_BRANCH alone: from another target's, work
  // that target holds but nobody has pushed yet would be counted as this TASK's own.
  const base = target.name === baseBranch
    ? await publishedPointWith(cwd, target)
    : await branchPointWith(cwd, target.revision)
  if (base === undefined) {
    return { ok: false, reason: `could not find where this branch left ${target.name}; name a revision with --since` }
  }
  return { ok: true, base }
}

/**
 * The TARGET_BRANCH of whichever TASK the main checkout's queue gives the checked-out branch
 * to, or the BASE_BRANCH when no entry names that branch. Entries are found by their MANIFEST
 * alone: a TASK's branch is the TASK's whatever its state word says, or with no `state` at all.
 */
async function checkedOutTarget(
  cwd: string,
  baseBranch: string,
): Promise<({ readonly ok: true } & NamedBranch) | { readonly ok: false; readonly reason: string }> {
  const queueRoot = await mainCheckoutOf(cwd)
  const queue = await readManifests(queueRoot)
  if (!queue.ok) return queue

  const unreadable = await unreadableOwner(cwd, { queueRoot, entries: queue.entries })
  if (unreadable !== undefined) return { ok: false, reason: unreadable }

  const branch = await checkedOutBranch(cwd)
  const owners = queue.entries.flatMap(({ task, read }) =>
    read.ok && read.manifest.branch === branch ? [{ task, manifest: read.manifest }] : [],
  )
  const [first] = owners
  if (first === undefined) return { ok: true, name: baseBranch, revision: baseBranch }

  const targets = new Set(owners.map(owner => owner.manifest.target ?? baseBranch))
  if (targets.size > 1) {
    const claims = owners.map(owner => `${owner.task} (${owner.manifest.target ?? baseBranch})`).join(', ')
    return { ok: false, reason: `the queue gives branch ${branch} to TASKs with different targets: ${claims}` }
  }

  // When only some of them write the shared name out, the one that does is resolved, because a
  // branch a `target` names has to exist as a local branch.
  const owner = owners.find(one => one.manifest.target !== undefined) ?? first
  const target = await resolveTarget(cwd, owner.manifest, baseBranch)
  return target.ok ? target : { ok: false, reason: `TASK ${owner.task}: ${target.reason}` }
}

/** Why the TASK whose own worktree `cwd` stands in cannot be read, or nothing when no
 *  unreadable entry owns it. An unreadable MANIFEST tells no branch, so only the worktree's
 *  conventional path can say whose it is. */
async function unreadableOwner(
  cwd: string,
  queue: { readonly queueRoot: string; readonly entries: readonly ManifestEntry[] },
): Promise<string | undefined> {
  const root = await realPathOf(await checkoutRootOf(cwd))
  if (root === undefined) return undefined
  for (const { task, read } of queue.entries) {
    if (read.ok) continue
    if ((await realPathOf(worktreePathFor(queue.queueRoot, task))) !== root) continue
    return `TASK ${task}'s MANIFEST cannot be read, so its TARGET_BRANCH is not known: ${read.reason}`
  }
  return undefined
}

/** The path with its symlinks followed, so that two spellings of one directory compare equal,
 *  or nothing when nothing stands there. */
async function realPathOf(path: string | undefined): Promise<string | undefined> {
  if (path === undefined) return undefined
  try {
    return await realpath(path)
  } catch {
    return undefined
  }
}
