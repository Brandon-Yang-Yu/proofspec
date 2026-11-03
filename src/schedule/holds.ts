import type { TaskRecord } from '../inflight/index.ts'
import type { HoldStatus } from './types.ts'

/**
 * Requirement: A TASK is held while any TASK it names is still live
 *
 * Reads the `blocked` field straight from each record: a TASK is held while any TASK its
 * entries name is on the queue and still in flight, and released once every one of them has
 * merged or left the queue — either way, the work it waits behind has either landed or never
 * stood. The entries carry no order: whichever one names the live TASK, the hold stands. A
 * TASK carrying no `blocked` carries no hold status at all: it waits on nothing.
 */
export function holdStatusFor(records: readonly TaskRecord[]): readonly HoldStatus[] {
  const byName = new Map(records.map(one => [one.task, one]))
  const statuses: HoldStatus[] = []
  for (const record of records) {
    if (record.state !== 'in-flight') continue
    const blocked = record.manifest.blocked
    if (blocked === undefined) continue
    const live = blocked.map(entry => entry.task).filter(task => byName.get(task)?.state === 'in-flight')
    statuses.push(live.length > 0 ? { kind: 'held', task: record.task, on: live } : { kind: 'released', task: record.task })
  }
  return statuses
}
