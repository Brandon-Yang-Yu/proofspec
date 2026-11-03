// Capability: cli

import { afterEach, expect, it } from 'vitest'
import { docket, exitCodeOf, renderAnswer } from '../../src/cli/index.ts'
import { writePhase } from '../../src/cli/queue.ts'
import type { BlockedBy } from '../../src/inflight/types.ts'
import { cleanupRepos, makeRepo } from './support.ts'

afterEach(cleanupRepos)

/** A MANIFEST fixture: the given `blocked` list recorded exactly, or no field at all when none is given. */
function manifestFor(task: string, blocked?: readonly BlockedBy[]): string {
  return blocked === undefined
    ? JSON.stringify({ intentRef: 'docs/x.md', branch: `work/${task}` })
    : JSON.stringify({ intentRef: 'docs/x.md', branch: `work/${task}`, blocked })
}

/** A queue a person would glance at: one working TASK with a session, one problem, one debt. */
const FILES = {
  '.proofspec/dispatch/alpha/MANIFEST': manifestFor('alpha'),
  '.proofspec/dispatch/alpha/state': 'building',
  '.proofspec/dispatch/broken/MANIFEST': '{',
  '.proofspec/dispatch/broken/state': 'queued',
  '.proofspec/schedule/raised.jsonl': `${JSON.stringify({ kind: 'raised', key: 'capability:spec-tree:alpha,beta', at: '2026-09-16T10:00:00.000Z' })}\n`,
}

/**
 * The text answer's line for one TASK: the row whose first word is the TASK's name. Names are
 * checked within this line only, so a name standing elsewhere in the answer proves nothing here.
 */
function lineOf(answer: string, task: string): string {
  const line = answer.split('\n').find(one => one.trim().split(/\s+/)[0] === task)
  if (line === undefined) throw new Error(`no line for ${task} in:\n${answer}`)
  return line
}

// Requirement: A command answers the docket, as text for a person by default
// Scenario: The docket command answers as text for a person by default
// GIVEN a queue holding a TASK whose MANIFEST records a `blocked` naming another TASK still on the queue
//      whose state word is not merged, one recording none, a problem, and an outstanding ruling
// WHEN the docket command is run with no format named
// THEN the answer is the text a person reads: each TASK's row and its state word, the blocked TASK's line
//      naming the TASK it waits for and the reason, the unblocked TASK's line naming no blocker, and not
//      the JSON a program parses
it('answers the docket as text for a person by default', async () => {
  const repo = await makeRepo({
    ...FILES,
    '.proofspec/dispatch/held/MANIFEST': manifestFor('held', [{ task: 'alpha', reason: 'waits on its base' }]),
    '.proofspec/dispatch/held/state': 'queued',
  })

  const answer = renderAnswer(await docket({ cwd: repo.root, docket: { listSessions: async () => [] } }))

  expect(lineOf(answer, 'alpha')).toContain('building')
  expect(lineOf(answer, 'held')).toContain('queued')
  // The blocker is `alpha`, still building; the reason rides on the same line.
  expect(lineOf(answer, 'held')).toContain('alpha')
  expect(lineOf(answer, 'held')).toContain('waits on its base')
  expect(lineOf(answer, 'alpha')).not.toContain('held')
  expect(lineOf(answer, 'alpha')).not.toContain('waits on its base')
  expect(answer).not.toContain('from main')
  expect(() => JSON.parse(answer)).toThrow()
})

// Requirement: A command answers the docket, as text for a person by default
// Scenario: The docket command answers as JSON on request, carrying the same content
// GIVEN the same queue
// WHEN the docket command is asked for JSON
// THEN the answer parses, and carries the same rows, problems, and outstanding rulings the text form does
it('answers the docket as JSON on request, carrying the same content', async () => {
  const repo = await makeRepo({
    ...FILES,
    '.proofspec/dispatch/held/MANIFEST': manifestFor('held', [{ task: 'alpha', reason: 'waits on its base' }]),
    '.proofspec/dispatch/held/state': 'queued',
  })
  const outcome = await docket({ cwd: repo.root, docket: { listSessions: async () => [] } })

  const answer = renderAnswer(outcome, { format: 'json' })
  const parsed = JSON.parse(answer) as { rows: { task: string; state: string; branch: string; blocked?: { task: string; reason: string }[] }[]; problems: { task: string; reason: string }[]; outstanding: { key: string; answerWith: string }[] }

  expect(parsed.rows.map(row => row.task)).toEqual(['alpha', 'held'])
  expect(parsed.rows[0]?.state).toBe('building')
  // The blocked TASK's row carries the list the MANIFEST reads as; the free TASK's row carries no field at all.
  expect(parsed.rows[0]).not.toHaveProperty('blocked')
  expect(parsed.rows[1]?.blocked).toEqual([{ task: 'alpha', reason: 'waits on its base' }])
  expect(parsed.problems.map(problem => problem.task)).toEqual(['broken'])
  expect(parsed.outstanding.map(one => one.key)).toEqual(['capability:spec-tree:alpha,beta'])
  // Both forms render this one report, so the JSON holding the whole of it means no field a
  // text row prints (phase, round, session, ages, a ruling's node and tasks) can go missing.
  if (outcome.kind !== 'docket') throw new Error(`expected a docket report, got ${outcome.kind}`)
  expect(parsed).toEqual(JSON.parse(JSON.stringify(outcome.report)))
  // The same content, read off the text form of the very same outcome.
  const text = renderAnswer(outcome)
  for (const row of parsed.rows) {
    expect(lineOf(text, row.task)).toContain(row.state)
    expect(row.branch).toBe(`work/${row.task}`)
    expect(lineOf(text, row.task)).toContain(row.branch)
  }
  expect(lineOf(text, 'held')).toContain('alpha')
  expect(lineOf(text, 'held')).toContain('waits on its base')
  for (const problem of parsed.problems) {
    expect(problem.reason).not.toBe('')
    const line = text.split('\n').find(one => one.includes(problem.reason)) ?? ''
    expect(line).toContain(problem.task)
  }
  for (const ruling of parsed.outstanding) {
    expect(ruling.answerWith).toContain(ruling.key)
    expect(text).toContain(ruling.answerWith)
  }
})

// Requirement: A command answers the docket, as text for a person by default
// Scenario: A text row names each TASK it still waits for, and none that has merged or that the queue holds no record of
// GIVEN a queue holding a TASK whose `blocked` lists two TASKs still on the queue whose state words are not
//      merged - one building, one only queued and not yet started - one TASK that has merged but still
//      stands on the queue, and one name the queue holds no record of
// WHEN the docket command is run with no format named
// THEN that TASK's line names both TASKs still on the queue whose state word is not merged, the queued one
//      as much as the building one, and names neither the merged TASK nor the unrecorded name as a TASK it
//      waits for
it('names on a text row each TASK still waited for, and none merged or unrecorded', async () => {
  const repo = await makeRepo({
    '.proofspec/dispatch/waiter/MANIFEST': manifestFor('waiter', [
      { task: 'builder', reason: 'first reason' },
      { task: 'landed', reason: 'second reason' },
      { task: 'starter', reason: 'third reason' },
      { task: 'ghost', reason: 'fourth reason' },
    ]),
    '.proofspec/dispatch/waiter/state': 'queued',
    '.proofspec/dispatch/builder/MANIFEST': manifestFor('builder'),
    '.proofspec/dispatch/builder/state': 'building',
    '.proofspec/dispatch/starter/MANIFEST': manifestFor('starter'),
    '.proofspec/dispatch/starter/state': 'queued',
    '.proofspec/dispatch/landed/MANIFEST': manifestFor('landed'),
    '.proofspec/dispatch/landed/state': 'merged',
  })

  const answer = renderAnswer(await docket({ cwd: repo.root, docket: { listSessions: async () => [] } }))
  const line = lineOf(answer, 'waiter')

  expect(line).toContain('builder')
  expect(line).toContain('starter')
  expect(line).not.toContain('landed')
  expect(line).not.toContain('ghost')
})

// Requirement: A command answers the docket, as text for a person by default
// Scenario: A text row whose every blocker has merged or is unrecorded names no blocker
// GIVEN a queue holding a TASK whose `blocked` names only a merged TASK still on the queue, and a TASK whose
//      `blocked` names only a name the queue holds no record of
// WHEN the docket command is run with no format named
// THEN neither TASK's line names a blocker
it('names no blocker on a text row whose every blocker has merged or is unrecorded', async () => {
  const repo = await makeRepo({
    '.proofspec/dispatch/released/MANIFEST': manifestFor('released', [{ task: 'landed', reason: 'first reason' }]),
    '.proofspec/dispatch/released/state': 'queued',
    '.proofspec/dispatch/dangling/MANIFEST': manifestFor('dangling', [{ task: 'ghost', reason: 'second reason' }]),
    '.proofspec/dispatch/dangling/state': 'queued',
    '.proofspec/dispatch/landed/MANIFEST': manifestFor('landed'),
    '.proofspec/dispatch/landed/state': 'merged',
  })

  const answer = renderAnswer(await docket({ cwd: repo.root, docket: { listSessions: async () => [] } }))

  // A blocker named on a line brings its reason with it, so neither the name nor the reason may stand.
  expect(lineOf(answer, 'released')).not.toContain('landed')
  expect(lineOf(answer, 'released')).not.toContain('first reason')
  expect(lineOf(answer, 'dangling')).not.toContain('ghost')
  expect(lineOf(answer, 'dangling')).not.toContain('second reason')
})

// Requirement: A command answers the docket, as text for a person by default
// Scenario: The text answer carries the TASK's phase word and its round on its row
// GIVEN a queue holding a TASK whose phase file holds the word test-review at round 2
// WHEN the docket command is run with no format named
// THEN the TASK's line carries the pace word and its round — the question a watching human actually asks, answered in the text a person reads
it('carries the phase word and its round on the text row', async () => {
  const repo = await makeRepo(FILES)
  // `since` pinned to the fixture's own moment so the file holds the shape `readPhase` answers —
  // the row's ages are not this test's question.
  await writePhase(repo.root, 'alpha', { phase: 'test-review', round: 2, since: Date.now() })

  const answer = renderAnswer(await docket({ cwd: repo.root, docket: { listSessions: async () => [] } }))

  expect(lineOf(answer, 'alpha')).toContain('test-review')
  expect(lineOf(answer, 'alpha')).toContain('round 2')
})

// Requirement: A command answers the docket, as text for a person by default
// Scenario: The docket command exits its ok code whatever it finds
// GIVEN a queue whose answer carries a problem, an unknown word, and an unpaid ruling
// WHEN the docket command is run
// THEN it exits its ok code — the command reports the queue, it holds no gate on what it finds
it('exits its ok code whatever the docket finds', async () => {
  const repo = await makeRepo({ ...FILES, '.proofspec/dispatch/alpha/state': 'hibernating' })

  expect(exitCodeOf(await docket({ cwd: repo.root, docket: { listSessions: async () => [] } }))).toBe(0)
})
