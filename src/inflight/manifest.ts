import type { BlockedBy, Manifest, ManifestRead } from './types.ts'

/**
 * Reads a MANIFEST from its JSON text. A hand-off nobody can trust is worse than none, so
 * anything short of every required field in its right shape is refused before anything is
 * built from it, naming why.
 */
export function readManifest(source: string): ManifestRead {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    return { ok: false, reason: `the MANIFEST is not valid JSON: ${(error as Error).message}` }
  }

  const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  const intentRef = record['intentRef']
  if (typeof intentRef !== 'string') return { ok: false, reason: 'the MANIFEST is missing its intentRef field' }
  const branch = record['branch']
  if (typeof branch !== 'string') return { ok: false, reason: 'the MANIFEST is missing its branch field' }
  const blocked = readBlocked(record['blocked'])
  if (blocked !== undefined && !blocked.ok) return { ok: false, reason: blocked.reason }
  // Refused rather than read as no target: a damaged field would otherwise send the TASK to the
  // BASE_BRANCH, a branch nobody chose for it.
  const target = record['target']
  if (target !== undefined && (typeof target !== 'string' || target === '')) {
    return { ok: false, reason: 'the MANIFEST carries a target that is not a non-empty string' }
  }

  return {
    ok: true,
    manifest: {
      intentRef,
      branch,
      ...(blocked === undefined ? {} : { blocked: blocked.blocked }),
      ...(target === undefined ? {} : { target }),
    },
  }
}

/** A `blocked` field's read: shaped and carried, refused naming why, or absent outright. */
type BlockedRead =
  | { readonly ok: true; readonly blocked: NonNullable<Manifest['blocked']> }
  | { readonly ok: false; readonly reason: string }

/** A `blocked` field: absent means blocked by nothing. Present, it is a list whose every entry
 *  carries both its `task` and its `reason` — an entry that names a blocker without saying why,
 *  or argues a wait behind nobody, is refused naming the limb it stands without. The older
 *  single form, one `{task, reason}` written before `blocked` was a list, reads as a list of
 *  one so nothing on disk needs rewriting. An empty list is refused too: a TASK with nothing to
 *  wait for leaves the field out, so a list naming nobody is a hand-off nothing can trust. */
function readBlocked(value: unknown): BlockedRead | undefined {
  if (value === undefined) return undefined
  const listed = Array.isArray(value) ? (value as readonly unknown[]) : [value]
  const reads = listed.map(readEntry)
  const refused = reads.find(read => !read.ok)
  if (refused !== undefined && !refused.ok) return refused

  const entries = reads.flatMap(read => (read.ok ? [read.entry] : []))
  const [first, ...rest] = entries
  if (first === undefined) return { ok: false, reason: 'the MANIFEST carries a blocked that is an empty list' }
  return { ok: true, blocked: [first, ...rest] }
}

type EntryRead = { readonly ok: true; readonly entry: BlockedBy } | { readonly ok: false; readonly reason: string }

function readEntry(value: unknown): EntryRead {
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const task = record['task']
  const reason = record['reason']
  if (typeof task !== 'string') return { ok: false, reason: 'the MANIFEST carries a blocked entry that is missing its task' }
  if (typeof reason !== 'string') {
    return { ok: false, reason: 'the MANIFEST carries a blocked entry that is missing its reason' }
  }
  return { ok: true, entry: { task, reason } }
}
