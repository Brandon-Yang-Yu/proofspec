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

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A `target` that is present but is not a non-empty string is refused, naming `target`
// GIVEN whole MANIFESTs that each hold a `target` which is, in turn, an empty string, a number,
//       true, null, a list, and an object
// WHEN each MANIFEST is read
// THEN every one of them is refused with a reason naming `target`, and none reads as a MANIFEST
//      that names no target
it('refuses a target that is present but is not a non-empty string, naming target', () => {
  // The list and the object each hold a usable name, so a reader that unwraps them would be caught.
  const badTargets: readonly unknown[] = ['', 7, true, null, ['release/2.x'], { branch: 'release/2.x' }]

  for (const target of badTargets) {
    const result = readManifest(JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', target }))

    const written = `target: ${JSON.stringify(target)}`
    expect(result.ok, written).toBe(false)
    expect(!result.ok && result.reason, written).toContain('target')
  }
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A MANIFEST with no `target` is not refused, and reads as naming no target
// GIVEN MANIFESTs with no `target`: one with no `blocked`, one whose `blocked` is a list, and one
//       whose `blocked` is in the older single form
// WHEN each MANIFEST is read
// THEN none is refused, and each reads as naming no target
it('reads a MANIFEST with no target as naming no target', () => {
  const entry = { task: 'other', reason: 'needs it' }

  for (const blockedField of [{}, { blocked: [entry] }, { blocked: entry }]) {
    const result = readManifest(JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', ...blockedField }))

    const written = JSON.stringify(blockedField)
    expect(result.ok, written).toBe(true)
    expect(result.ok && result.manifest.target, written).toBeUndefined()
  }
})

// Requirement: A MANIFEST that cannot stand is refused, naming why
// Scenario: A `target` naming a branch is read exactly as written
// GIVEN MANIFESTs whose `target` names a branch: one with no `blocked`, one whose `blocked` is a
//       list, and one whose `blocked` is in the older single form
// WHEN each MANIFEST is read
// THEN each reads as naming exactly that target, with its `blocked` read as before
it('reads a target naming a branch exactly as written', () => {
  const entry = { task: 'other', reason: 'needs it' }
  // Mixed case and slashes, so a reader that tidies the name would be caught.
  const cases = [
    { fields: { target: 'Release/2.x' }, blocked: undefined },
    { fields: { target: 'feature/Big/part-1', blocked: [entry] }, blocked: [entry] },
    { fields: { target: 'origin/next', blocked: entry }, blocked: [entry] },
  ]

  for (const { fields, blocked } of cases) {
    const result = readManifest(JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/a', ...fields }))

    const written = JSON.stringify(fields)
    expect(result.ok, written).toBe(true)
    expect(result.ok && result.manifest.target, written).toBe(fields.target)
    expect(result.ok && result.manifest.blocked, written).toEqual(blocked)
  }
})
