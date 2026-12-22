// Capability: handoff

import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import handoffExtension, { manifestFrom, runEnqueueTask } from '../../src/handoff/extension.ts'
import type { EnqueueTaskInput } from '../../src/handoff/extension.ts'
import { cleanupRepos, enterTask, makeGitRepo, makeRepo } from '../cli/support.ts'
import type { ScheduleActions } from '../../src/schedule/index.ts'

afterEach(cleanupRepos)

const VALID_INPUT: EnqueueTaskInput = { task: 'a-real-task', intentRef: 'docs/x.md', branch: 'work/a-real-task' }

async function queueDirExists(root: string): Promise<boolean> {
  try {
    await access(join(root, '.proofspec'))
    return true
  } catch {
    return false
  }
}

// Deliberately not in name order, so an implementation that sorts the list would be caught.
const TWO_BLOCKERS = [
  { task: 'other-task', reason: 'rewrites the same spec' },
  { task: 'earlier-task', reason: 'waits behind its landing' },
] as const

/** The JSON Schema a tool's input is declared under, as the pi extension offers that tool to a
 *  calling agent: registered against a fake `ExtensionAPI` that only records each tool. */
type DeclaredParameters = {
  readonly properties: Readonly<Record<string, unknown>>
  readonly required: readonly string[]
}

function offeredParameters(toolName: string): DeclaredParameters {
  const declared = new Map<string, DeclaredParameters>()
  const pi = {
    registerTool: (tool: { readonly name: string; readonly parameters: DeclaredParameters }): void => {
      declared.set(tool.name, tool.parameters)
    },
  }
  handoffExtension(pi as unknown as ExtensionAPI)
  const parameters = declared.get(toolName)
  if (parameters === undefined) throw new Error(`the handoff extension offers no ${toolName} tool`)
  return parameters
}

async function stateOf(root: string, task: string): Promise<string> {
  return readFile(join(root, '.proofspec', 'dispatch', task, 'state'), 'utf8')
}

async function manifestOf(root: string, task: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(root, '.proofspec', 'dispatch', task, 'MANIFEST'), 'utf8'))
}

/** An archived entry as the prune leaves one: the finished TASK's whole entry standing in
 *  `.proofspec/archive/<task>/`. */
async function writeArchived(root: string, task: string): Promise<void> {
  const dir = join(root, '.proofspec', 'archive', task)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'MANIFEST'), JSON.stringify({ intentRef: 'docs/old.md', branch: `work/${task}` }))
  await writeFile(join(dir, 'state'), 'merged')
}

/** One call `enqueue_task` refuses for its target or for a blocker. */
type RefusedCall = {
  readonly cause: string
  /** What the queue root holds beside the ready TASK, by path. */
  readonly files: Readonly<Record<string, string>>
  readonly input: Partial<EnqueueTaskInput>
  /** The name the reason must hold, so a call refused for some other cause is caught. */
  readonly named: string
}

const BLOCKER_MANIFEST_PATH = '.proofspec/dispatch/schema-rewrite/MANIFEST'
const BEHIND_BLOCKER = [{ task: 'schema-rewrite', reason: 'waits behind its landing' }] as const

// `building`, so the blocker is in flight without being a second TASK ready to dispatch.
const BLOCKER_STATE = { '.proofspec/dispatch/schema-rewrite/state': 'building' } as const

const REFUSED_FOR_TARGET_OR_BLOCKER: readonly RefusedCall[] = [
  {
    cause: 'a target that is not a local branch',
    files: {},
    input: { target: 'no-such-branch' },
    named: 'no-such-branch',
  },
  {
    cause: "a target that is the TASK's own branch",
    files: {},
    input: { target: VALID_INPUT.branch },
    named: VALID_INPUT.branch,
  },
  {
    cause: 'a blocker with a different TARGET_BRANCH',
    files: {
      ...BLOCKER_STATE,
      [BLOCKER_MANIFEST_PATH]: JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/schema-rewrite', target: 'release' }),
    },
    input: { blocked: BEHIND_BLOCKER },
    named: 'schema-rewrite',
  },
  {
    cause: 'a blocker whose MANIFEST cannot be read',
    files: { ...BLOCKER_STATE, [BLOCKER_MANIFEST_PATH]: '{ not json' },
    input: { blocked: BEHIND_BLOCKER },
    named: 'schema-rewrite',
  },
  {
    cause: 'a settings file the comparison needs and cannot read',
    files: {
      ...BLOCKER_STATE,
      [BLOCKER_MANIFEST_PATH]: JSON.stringify({ intentRef: 'docs/x.md', branch: 'work/schema-rewrite' }),
      '.proofspec/config.json': '{ not json',
    },
    input: { target: 'release', blocked: BEHIND_BLOCKER },
    named: 'config.json',
  },
]

// Requirement: A TASK name that is not a plain kebab-case slug is refused before the filesystem is touched
// Scenario: A TASK name containing a slash is refused before anything is written
// GIVEN a TASK name containing a slash
// WHEN enqueue_task is called with it
// THEN it refuses, and no .proofspec directory is ever created
it('refuses a TASK name containing a slash before anything is written', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, task: 'foo/bar' })

  expect(result.ok).toBe(false)
  expect(await queueDirExists(repo.root)).toBe(false)
})

// Requirement: A TASK name that is not a plain kebab-case slug is refused before the filesystem is touched
// Scenario: A TASK name containing .. is refused before anything is written
// GIVEN a TASK name containing ..
// WHEN enqueue_task is called with it
// THEN it refuses, and no .proofspec directory is ever created
it('refuses a TASK name containing .. before anything is written', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, task: 'a..b' })

  expect(result.ok).toBe(false)
  expect(await queueDirExists(repo.root)).toBe(false)
})

// Requirement: A TASK name that is not a plain kebab-case slug is refused before the filesystem is touched
// Scenario: A TASK name containing a space is refused before anything is written
// GIVEN a TASK name containing a space
// WHEN enqueue_task is called with it
// THEN it refuses, and no .proofspec directory is ever created
it('refuses a TASK name containing a space before anything is written', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, task: 'a real task' })

  expect(result.ok).toBe(false)
  expect(await queueDirExists(repo.root)).toBe(false)
})

// Requirement: A TASK name that is not a plain kebab-case slug is refused before the filesystem is touched
// Scenario: A TASK name containing an uppercase letter is refused before anything is written
// GIVEN a TASK name containing an uppercase letter
// WHEN enqueue_task is called with it
// THEN it refuses, and no .proofspec directory is ever created
it('refuses a TASK name containing an uppercase letter before anything is written', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, task: 'A-real-task' })

  expect(result.ok).toBe(false)
  expect(await queueDirExists(repo.root)).toBe(false)
})

// Requirement: A TASK name that is not a plain kebab-case slug is refused before the filesystem is touched
// Scenario: A TASK name starting with a digit is refused before anything is written
// GIVEN a TASK name starting with a digit
// WHEN enqueue_task is called with it
// THEN it refuses, and no .proofspec directory is ever created
it('refuses a TASK name starting with a digit before anything is written', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, task: '1-real-task' })

  expect(result.ok).toBe(false)
  expect(await queueDirExists(repo.root)).toBe(false)
})

// Requirement: A TASK name that is not a plain kebab-case slug is refused before the filesystem is touched
// Scenario: A TASK name ending with a hyphen is refused before anything is written
// GIVEN a TASK name ending with a hyphen
// WHEN enqueue_task is called with it
// THEN it refuses, and no .proofspec directory is ever created
it('refuses a TASK name ending with a hyphen before anything is written', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, task: 'a-real-task-' })

  expect(result.ok).toBe(false)
  expect(await queueDirExists(repo.root)).toBe(false)
})

// Requirement: A TASK name that is not a plain kebab-case slug is refused before the filesystem is touched
// Scenario: A plain kebab-case slug is accepted and passed through to enqueue
// GIVEN a TASK name that is a plain kebab-case slug
// WHEN enqueue_task is called with it
// THEN it succeeds and a queue entry now exists for that TASK
it('accepts a plain kebab-case slug and passes it through to enqueue', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, VALID_INPUT, {})

  expect(result).toMatchObject({ ok: true, task: 'a-real-task' })
  expect(await stateOf(repo.root, 'a-real-task')).toBe('queued')
})

// Requirement: A successful enqueue immediately triggers a scheduling pass
// Scenario: A successful enqueue immediately triggers a scheduling pass
// GIVEN a TASK not already in the queue, ready to dispatch as soon as it is queued
// WHEN enqueue_task is called
// THEN the scheduling pass it triggers dispatches that TASK before enqueue_task returns
it('triggers a scheduling pass that dispatches the TASK it just queued', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.git(['branch', 'work/a-real-task'])
  const started: string[] = []
  const actions: ScheduleActions = { startSession: async task => { started.push(task) }, countSessions: async () => 0 }

  const result = await runEnqueueTask(repo.root, VALID_INPUT, actions)

  expect(result.ok).toBe(true)
  expect(started).toEqual(['a-real-task'])
})

// Requirement: A successful enqueue immediately triggers a scheduling pass
// Scenario: A refusal to enqueue never triggers a scheduling pass
// GIVEN a TASK name already in the queue
// WHEN enqueue_task is called again for it
// THEN no scheduling pass runs at all
it('never runs a scheduling pass when the enqueue itself is refused', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.git(['branch', 'work/a-real-task'])
  await runEnqueueTask(repo.root, VALID_INPUT, {})
  const refusing: ScheduleActions = {
    startSession: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
    countSessions: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
    judge: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
    notifyHuman: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
  }

  const result = await runEnqueueTask(repo.root, VALID_INPUT, refusing)
  // A wrongly-triggered pass now fails loudly, not silently: the first action it asks over
  // this one-ready-TASK queue is `countSessions`, wired to throw above — without it, a pass
  // that ran would return cannot-run behind the refusal and nothing would notice.
  expect(result.ok).toBe(false)
})

// Requirement: A successful enqueue immediately triggers a scheduling pass
// Scenario: A TASK stays reported as queued even when the pass that followed it could not run
// GIVEN a successful enqueue whose triggered pass cannot run (no startSession/judge action wired)
// WHEN enqueue_task answers
// THEN the TASK is still reported as queued, alongside the pass's own cannot-run outcome
it('still reports the TASK as queued even when its triggered pass could not run', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.git(['branch', 'work/a-real-task'])

  const result = await runEnqueueTask(repo.root, VALID_INPUT, {})

  expect(result).toMatchObject({ ok: true, task: 'a-real-task' })
  expect(result.ok && result.scheduled.kind).toBe('cannot-run')
  expect(await stateOf(repo.root, 'a-real-task')).toBe('queued')
})

// Requirement: A successful enqueue immediately triggers a scheduling pass
// Scenario: An enqueue refused for an empty blocked list never triggers a scheduling pass
// GIVEN a queue holding a TASK queued and ready to dispatch, and a call for a new TASK whose blocked is an empty list
// WHEN enqueue_task is called
// THEN it is refused, and no scheduling pass runs: no session is started and the ready TASK is still queued
it('never runs a scheduling pass when the enqueue is refused for an empty blocked list', async () => {
  const repo = await makeGitRepo({ 'specs/b.md': '# b\n' })
  await repo.git(['branch', 'work/a-real-task'])
  await enterTask(repo, 'other', { edit: 'specs/b.md' })
  const started: string[] = []
  // Wired to dispatch, so a pass that wrongly ran would start the ready TASK and show it here.
  const actions: ScheduleActions = { startSession: async task => { started.push(task) }, countSessions: async () => 0 }

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, blocked: [] }, actions)

  expect(result.ok).toBe(false)
  expect(started).toEqual([])
  expect(await stateOf(repo.root, 'other')).toBe('queued')
})

// Requirement: A successful enqueue immediately triggers a scheduling pass
// Scenario: An enqueue refused for its target or for a blocker never triggers a scheduling pass
// GIVEN a queue holding a TASK ready to dispatch, and calls for a new TASK that are refused, in turn,
//       for a target that is not a local branch, a target that is the TASK's own branch, a blocker
//       with a different TARGET_BRANCH, a blocker whose MANIFEST cannot be read, and a settings file
//       the comparison needs and cannot read
// WHEN enqueue_task is called with each
// THEN each answer is a refusal that carries no outcome of a pass, no session is started, and the
//      ready TASK is still queued
it.each(REFUSED_FOR_TARGET_OR_BLOCKER)('never runs a scheduling pass when the enqueue is refused for $cause', async refused => {
  const repo = await makeGitRepo({ 'specs/b.md': '# b\n' })
  await repo.git(['branch', 'work/a-real-task'])
  await repo.git(['branch', 'work/blocker'])
  await repo.git(['branch', 'release'])
  await enterTask(repo, 'other', { edit: 'specs/b.md' })
  for (const [path, content] of Object.entries(refused.files)) await repo.write(path, content)
  const started: string[] = []
  // Wired to dispatch, so a pass that wrongly ran would start the ready TASK and show it here.
  const actions: ScheduleActions = { startSession: async task => { started.push(task) }, countSessions: async () => 0 }

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, ...refused.input }, actions)

  expect(result).toEqual({ ok: false, reason: expect.stringContaining(refused.named) })
  // A pass that could not run starts nothing either, so its outcome must be absent too.
  expect(result).not.toHaveProperty('scheduled')
  expect(started).toEqual([])
  expect(await stateOf(repo.root, 'other')).toBe('queued')
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: A call with no blocked maps to a MANIFEST carrying no blocked field at all
// GIVEN the call with blocked omitted
// WHEN manifestFrom maps it
// THEN the MANIFEST holds intentRef and branch and no blocked key
it('maps a call with no blocked onto a MANIFEST carrying no blocked field at all', () => {
  const manifest = manifestFrom(VALID_INPUT)

  expect(manifest).toEqual({ intentRef: 'docs/x.md', branch: 'work/a-real-task' })
  expect('blocked' in manifest).toBe(false)
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: A call with a blocked list maps to a MANIFEST whose blocked is exactly that list, entry for entry
// GIVEN a call whose blocked lists two entries, each naming another TASK with a reason of its own
// WHEN the call is mapped onto a MANIFEST
// THEN the MANIFEST's blocked is exactly those two entries, in the order given, each with its own task and reason, and the MANIFEST holds nothing beside intentRef, branch, and blocked
it('maps a call with a blocked list onto a MANIFEST whose blocked is exactly that list, entry for entry', () => {
  const input: EnqueueTaskInput = { ...VALID_INPUT, blocked: TWO_BLOCKERS }

  const manifest = manifestFrom(input)

  expect(manifest).toEqual({
    intentRef: 'docs/x.md',
    branch: 'work/a-real-task',
    blocked: [
      { task: 'other-task', reason: 'rewrites the same spec' },
      { task: 'earlier-task', reason: 'waits behind its landing' },
    ],
  })
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: A call whose blocked is an empty list is refused, naming why, and writes nothing
// GIVEN a TASK name the queue does not hold, and a call for it whose blocked is an empty list
// WHEN enqueue_task is called
// THEN it answers a refusal as a value naming the empty blocked list, never a thrown error, and no queue entry exists for that TASK name
it('refuses a call whose blocked is an empty list, naming why, and writes nothing', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, blocked: [] }, {})

  expect(result.ok).toBe(false)
  const reason = result.ok ? '' : result.reason
  expect(reason).toContain('blocked')
  expect(reason).toContain('empty')
  await expect(access(join(repo.root, '.proofspec', 'dispatch', 'a-real-task'))).rejects.toThrow()
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: An empty blocked list is refused before the queue is consulted, even for a name already in the queue
// GIVEN a TASK already in the queue, and a second call for the same name whose blocked is an empty list
// WHEN enqueue_task is called again
// THEN the refusal names the empty blocked list, not the name collision, and the existing entry is unchanged
it('refuses an empty blocked list before the queue is consulted, even for a name already in the queue', async () => {
  const repo = await makeRepo({})
  await runEnqueueTask(repo.root, VALID_INPUT, {})
  const attempted: EnqueueTaskInput = { ...VALID_INPUT, intentRef: 'docs/y.md', blocked: [] }

  const result = await runEnqueueTask(repo.root, attempted, {})

  expect(result.ok).toBe(false)
  const reason = result.ok ? '' : result.reason
  expect(reason).toContain('blocked')
  expect(reason).toContain('empty')
  expect(reason).not.toContain('already in the queue')
  expect(await manifestOf(repo.root, 'a-real-task')).toEqual({ intentRef: 'docs/x.md', branch: 'work/a-real-task' })
  expect(await stateOf(repo.root, 'a-real-task')).toBe('queued')
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: The enqueue_task tool declares blocked as an optional list of entries, each a task and a reason
// GIVEN the enqueue_task tool as it is offered to a caller
// WHEN its declared input is read
// THEN blocked is optional, and is declared as a list whose every entry carries a task and a reason
it('declares blocked as an optional list of entries, each a task and a reason', () => {
  const parameters = offeredParameters('enqueue_task')

  expect(parameters.required).not.toContain('blocked')
  expect(parameters.properties.blocked).toMatchObject({
    type: 'array',
    items: {
      type: 'object',
      properties: { task: { type: 'string' }, reason: { type: 'string' } },
      required: expect.arrayContaining(['task', 'reason']),
    },
  })
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: A call with no target maps to a MANIFEST carrying no target field at all
// GIVEN a call with target left out, once with no blocked and once with a blocked list
// WHEN the call is mapped onto a MANIFEST
// THEN neither MANIFEST holds a target field
it('maps a call with no target onto a MANIFEST carrying no target field at all', () => {
  const unblocked = manifestFrom(VALID_INPUT)
  const blocked = manifestFrom({ ...VALID_INPUT, blocked: TWO_BLOCKERS })

  // The key itself must be absent: `toEqual` alone would let `target: undefined` pass.
  expect('target' in unblocked).toBe(false)
  expect('target' in blocked).toBe(false)
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: A call with a target maps to a MANIFEST whose target is exactly that name
// GIVEN a call whose target names a branch, once with no blocked and once with a blocked list
// WHEN the call is mapped onto a MANIFEST
// THEN each MANIFEST's target is exactly that name, and its intentRef, branch, and blocked are
//      those of the call
it('maps a call with a target onto a MANIFEST whose target is exactly that name', () => {
  const unblocked = manifestFrom({ ...VALID_INPUT, target: 'release/2.x' })
  const blocked = manifestFrom({ ...VALID_INPUT, target: 'release/2.x', blocked: TWO_BLOCKERS })

  expect(unblocked).toEqual({ intentRef: 'docs/x.md', branch: 'work/a-real-task', target: 'release/2.x' })
  expect(blocked).toEqual({
    intentRef: 'docs/x.md',
    branch: 'work/a-real-task',
    target: 'release/2.x',
    blocked: [
      { task: 'other-task', reason: 'rewrites the same spec' },
      { task: 'earlier-task', reason: 'waits behind its landing' },
    ],
  })
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: A target naming the BASE_BRANCH is written like any other
// GIVEN a TASK name the queue does not hold, and a call for it whose target names the BASE_BRANCH
// WHEN enqueue_task is called
// THEN the MANIFEST in its queue entry holds that name as its target
it('writes a target naming the BASE_BRANCH like any other', async () => {
  const repo = await makeGitRepo({ 'specs/cli.md': '# cli\n' })
  await repo.git(['branch', 'work/a-real-task'])

  const result = await runEnqueueTask(repo.root, { ...VALID_INPUT, target: 'main' }, {})

  expect(result.ok).toBe(true)
  expect(await manifestOf(repo.root, 'a-real-task')).toHaveProperty('target', 'main')
})

// Requirement: enqueue_task maps its input onto the exact Manifest shape readManifest parses
// Scenario: The enqueue_task tool declares target as an optional name
// GIVEN the enqueue_task tool as it is offered to a caller
// WHEN its declared input is read
// THEN target is optional, and is declared as a string
it('declares target as an optional name', () => {
  const parameters = offeredParameters('enqueue_task')

  expect(parameters.properties.target).toMatchObject({ type: 'string' })
  expect(parameters.required).not.toContain('target')
})

// Requirement: enqueue_task answers enqueue()'s own result faithfully, without throwing
// Scenario: A TASK not already in the queue is enqueued with no blocked and state queued
// GIVEN a TASK name not already in the queue, with no blocked given
// WHEN enqueue_task is called
// THEN a queue entry now exists for it with no blocked and state queued
it('enqueues a fresh TASK with no blocked and state queued', async () => {
  const repo = await makeRepo({})

  const result = await runEnqueueTask(repo.root, VALID_INPUT, {})

  expect(result).toMatchObject({ ok: true, task: 'a-real-task' })
  const manifest = await manifestOf(repo.root, 'a-real-task')
  expect(manifest).toEqual({ intentRef: 'docs/x.md', branch: 'work/a-real-task' })
  expect('blocked' in manifest).toBe(false)
  expect(await stateOf(repo.root, 'a-real-task')).toBe('queued')
})

// Requirement: enqueue_task answers enqueue()'s own result faithfully, without throwing
// Scenario: A TASK not already in the queue is enqueued with the given blocked recorded exactly
// GIVEN a TASK name not already in the queue, with a blocked listing two entries, each naming another TASK with a reason of its own
// WHEN enqueue_task is called
// THEN the queue entry's MANIFEST records that list exactly, entry for entry and in the order given
it('enqueues a fresh TASK with its given blocked recorded exactly', async () => {
  const repo = await makeRepo({})
  const input: EnqueueTaskInput = { ...VALID_INPUT, blocked: TWO_BLOCKERS }

  const result = await runEnqueueTask(repo.root, input, {})

  expect(result).toMatchObject({ ok: true, task: 'a-real-task' })
  expect(await manifestOf(repo.root, 'a-real-task')).toEqual({
    intentRef: 'docs/x.md',
    branch: 'work/a-real-task',
    blocked: [
      { task: 'other-task', reason: 'rewrites the same spec' },
      { task: 'earlier-task', reason: 'waits behind its landing' },
    ],
  })
})

// Requirement: enqueue_task answers enqueue()'s own result faithfully, without throwing
// Scenario: A TASK whose name an archived entry already holds is refused as a value naming the archive, with the archived entry untouched
// GIVEN an archived entry already stands for a TASK name, and a different TASK sits queued and ready in the queue
// WHEN enqueue_task is called with the spent name
// THEN it reports the refusal as a value naming the archive, never a thrown error, the archived entry is untouched, and no scheduling pass runs — the ready TASK is still queued, undisturbed by the tripwire actions a wrongly-triggered pass would have thrown from
it('refuses a TASK name an archived entry already holds, naming the archive, leaving the archive untouched', async () => {
  const repo = await makeGitRepo({ 'specs/b.md': '# b\n' })
  await repo.git(['branch', 'work/a-real-task'])
  await enterTask(repo, 'other', { edit: 'specs/b.md' })
  await writeArchived(repo.root, 'a-real-task')
  const refusing: ScheduleActions = {
    startSession: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
    countSessions: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
    judge: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
    notifyHuman: async () => { throw new Error('a refused enqueue must never reach a scheduling pass') },
  }

  const result = await runEnqueueTask(repo.root, VALID_INPUT, refusing)

  expect(result).toEqual({ ok: false, reason: expect.stringContaining('archive') })
  await expect(readFile(join(repo.root, '.proofspec', 'archive', 'a-real-task', 'MANIFEST'), 'utf8')).resolves.toBe(
    JSON.stringify({ intentRef: 'docs/old.md', branch: 'work/a-real-task' }),
  )
  await expect(readFile(join(repo.root, '.proofspec', 'archive', 'a-real-task', 'state'), 'utf8')).resolves.toBe('merged')
  await expect(readFile(join(repo.root, '.proofspec', 'dispatch', 'other', 'state'), 'utf8')).resolves.toBe('queued')
  await expect(access(join(repo.root, '.proofspec', 'dispatch', 'a-real-task'))).rejects.toThrow()
})

// Requirement: enqueue_task answers enqueue()'s own result faithfully, without throwing
// Scenario: A TASK already in the queue is refused, naming the collision, and its existing entry is untouched
// GIVEN a TASK name already in the queue
// WHEN enqueue_task is called again for it
// THEN it refuses, naming the collision, and the existing entry is unchanged
it('refuses a TASK name already in the queue, leaving its entry untouched', async () => {
  const repo = await makeRepo({})
  await runEnqueueTask(repo.root, VALID_INPUT, {})
  const attempted: EnqueueTaskInput = { ...VALID_INPUT, intentRef: 'docs/y.md', branch: 'work/a-real-task-2' }

  const result = await runEnqueueTask(repo.root, attempted, {})

  expect(result).toEqual({ ok: false, reason: expect.stringMatching(/a-real-task.*already in the queue/) })
  expect(await manifestOf(repo.root, 'a-real-task')).toEqual({
    intentRef: 'docs/x.md',
    branch: 'work/a-real-task',
  })
  expect(await stateOf(repo.root, 'a-real-task')).toBe('queued')
})
