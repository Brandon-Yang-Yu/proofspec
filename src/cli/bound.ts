import { settingsOf } from '../settings.ts'
import type { Settings, SettingsSource } from '../settings.ts'

/**
 * Requirement: No executor session starts once the live-session bound is reached
 *
 * The bound itself: four executor sessions at once unless the settings file at the queue root
 * names a positive `maxSessions`. Anything that is not a positive number falls back to four
 * rather than silently disabling the bound (`src/settings.ts`). Read fresh on every call
 * given a queue root, so a module-level constant never freezes whatever the file held at
 * first import; a scheduling pass hands the settings it already read instead, so the pass
 * reads the file once. Lives in the CLI layer, beside the judge's `judgeTimeoutMs`, because
 * reading a file has no place in the pure `schedule` rules.
 */
export function maxSessionsFrom(source: SettingsSource): number {
  return settingsOf(source).maxSessions
}

/** The sessions one ready TASK is weighed against: how many may stand, and which count. */
export type SessionLane = { readonly bound: number; readonly counts: (task: string) => boolean }

/**
 * Requirement: Test-refactor TASKs and other TASKs keep separate shares of the sessions
 *
 * A live session whose TASK is not in `testRefactors` counts against the other TASKs' share,
 * so a session this pass cannot place is still counted somewhere.
 */
export function sessionLaneFor(input: {
  readonly task: string
  readonly settings: Settings
  readonly testRefactors: ReadonlySet<string>
}): SessionLane {
  const { task, settings, testRefactors } = input
  const share = settings.testRefactorSessions
  if (share === undefined) return { bound: maxSessionsFrom(settings), counts: () => true }
  if (testRefactors.has(task)) return { bound: share, counts: live => testRefactors.has(live) }
  return { bound: maxSessionsFrom(settings) - share, counts: live => !testRefactors.has(live) }
}

/** Whether an intent doc's first line marks its TASK as a test refactor — the same line the
 *  executor reads to pick its flow. */
export function isTestRefactor(intent: string | undefined): boolean {
  return intent?.split('\n', 1)[0]?.trim() === 'Kind: test-refactor'
}
