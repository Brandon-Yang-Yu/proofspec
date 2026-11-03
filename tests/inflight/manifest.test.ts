// Capability: inflight

import { expect, it } from 'vitest'
import { readManifest } from '../../src/inflight/index.ts'

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A MANIFEST whose JSON does not parse is refused, naming why
// GIVEN a MANIFEST whose text is not valid JSON
// WHEN the MANIFEST is read
// THEN it is refused, naming why
it('refuses a MANIFEST whose JSON does not parse, naming why', () => {
  const result = readManifest('{ not json')

  expect(result.ok).toBe(false)
  expect(!result.ok && result.reason).toContain('JSON')
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A MANIFEST missing a required field is refused, naming the field
// GIVEN a MANIFEST whose JSON parses but has no `branch`
// WHEN the MANIFEST is read
// THEN it is refused, naming `branch`
it('refuses a MANIFEST missing a required field, naming the field', () => {
  const result = readManifest(JSON.stringify({ intentRef: 'docs/x.md' }))

  expect(result.ok).toBe(false)
  expect(!result.ok && result.reason).toContain('branch')
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A `blocked` entry missing its `task` is refused, naming why, wherever it stands in the list
// GIVEN a MANIFEST whose `blocked` lists one whole entry and, after it, an entry carrying a `reason` and no `task`
// WHEN the MANIFEST is read
// THEN it is refused, naming the missing `task`
it('refuses a blocked entry missing its task, naming why, wherever it stands in the list', () => {
  const result = readManifest(
    JSON.stringify({
      intentRef: 'docs/x.md',
      branch: 'work/a',
      blocked: [{ task: 'other', reason: 'needs it' }, { reason: 'needs it too' }],
    }),
  )

  expect(result.ok).toBe(false)
  expect(!result.ok && result.reason).toContain('task')
  // Naming the missing limb means naming that one, not a generic refusal naming both limbs.
  expect(!result.ok && result.reason).not.toContain('reason')

  // Every position counts: a reader checking only the last entry, or only a list, would pass above.
  const firstAmongWhole = readManifest(
    JSON.stringify({
      intentRef: 'docs/x.md',
      branch: 'work/a',
      blocked: [{ reason: 'needs it too' }, { task: 'other', reason: 'needs it' }, { task: 'another', reason: 'also' }],
    }),
  )
  const middleAmongWhole = readManifest(
    JSON.stringify({
      intentRef: 'docs/x.md',
      branch: 'work/a',
      blocked: [{ task: 'other', reason: 'needs it' }, { reason: 'needs it too' }, { task: 'another', reason: 'also' }],
    }),
  )
  const singleForm = readManifest(
    JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', blocked: { reason: 'needs it too' } }),
  )
  for (const refused of [firstAmongWhole, middleAmongWhole, singleForm]) {
    expect(refused.ok).toBe(false)
    expect(!refused.ok && refused.reason).toContain('task')
    expect(!refused.ok && refused.reason).not.toContain('reason')
  }
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A `blocked` entry missing its `reason` is refused, naming why, wherever it stands in the list
// GIVEN a MANIFEST whose `blocked` lists one whole entry and, after it, an entry carrying a `task` and no `reason`
// WHEN the MANIFEST is read
// THEN it is refused, naming the missing `reason`
it('refuses a blocked entry missing its reason, naming why, wherever it stands in the list', () => {
  const result = readManifest(
    JSON.stringify({
      intentRef: 'docs/x.md',
      branch: 'work/a',
      blocked: [{ task: 'other', reason: 'needs it' }, { task: 'another' }],
    }),
  )

  expect(result.ok).toBe(false)
  expect(!result.ok && result.reason).toContain('reason')
  // Naming the missing limb means naming that one, not a generic refusal naming both limbs.
  expect(!result.ok && result.reason).not.toContain('task')

  // Every position counts: a reader checking only the last entry, or only a list, would pass above.
  const firstAmongWhole = readManifest(
    JSON.stringify({
      intentRef: 'docs/x.md',
      branch: 'work/a',
      blocked: [{ task: 'another' }, { task: 'other', reason: 'needs it' }, { task: 'third', reason: 'also' }],
    }),
  )
  const middleAmongWhole = readManifest(
    JSON.stringify({
      intentRef: 'docs/x.md',
      branch: 'work/a',
      blocked: [{ task: 'other', reason: 'needs it' }, { task: 'another' }, { task: 'third', reason: 'also' }],
    }),
  )
  const singleForm = readManifest(JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', blocked: { task: 'another' } }))
  for (const refused of [firstAmongWhole, middleAmongWhole, singleForm]) {
    expect(refused.ok).toBe(false)
    expect(!refused.ok && refused.reason).toContain('reason')
    expect(!refused.ok && refused.reason).not.toContain('task')
  }
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A `blocked` that is an empty list is refused, naming why
// GIVEN a MANIFEST whose `blocked` is present as an empty list
// WHEN the MANIFEST is read
// THEN it is refused, naming the empty `blocked`
it('refuses a blocked that is an empty list, naming why', () => {
  const result = readManifest(JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', blocked: [] }))

  expect(result.ok).toBe(false)
  expect(!result.ok && result.reason).toContain('blocked')
  expect(!result.ok && result.reason).toContain('empty')
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A `blocked` in the older single form is not refused, and reads as a list of one entry
// GIVEN a MANIFEST whose `blocked` is a single `{task, reason}`, not a list
// WHEN the MANIFEST is read
// THEN it is not refused, and its `blocked` reads as a list holding exactly that one entry, its task and reason unchanged
it('reads a blocked in the older single form as a list of one entry', () => {
  const result = readManifest(
    JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', blocked: { task: 'other', reason: 'needs it' } }),
  )

  expect(result.ok).toBe(true)
  expect(result.ok && result.manifest.blocked).toEqual([{ task: 'other', reason: 'needs it' }])
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A `blocked` listing several whole entries is not refused, and reads every entry in order
// GIVEN a MANIFEST whose `blocked` lists three entries, each with its own `task` and `reason`
// WHEN the MANIFEST is read
// THEN it is not refused, and its `blocked` reads as those three entries, in the order written
it('reads a blocked listing several whole entries, every entry in order', () => {
  const blocked = [
    // Deliberately not in name order, so a reader that sorts the list would be caught.
    { task: 'zulu', reason: 'needs the first' },
    { task: 'alpha', reason: 'needs the second' },
    { task: 'mike', reason: 'needs the third' },
  ]
  const result = readManifest(JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', blocked }))

  expect(result.ok).toBe(true)
  expect(result.ok && result.manifest.blocked).toEqual(blocked)
})
