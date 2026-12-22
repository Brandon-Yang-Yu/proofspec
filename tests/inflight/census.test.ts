// Capability: inflight

import { afterEach, expect, it } from 'vitest'
import { runCensusInFlight } from '../../src/handoff/extension.ts'
import { computeCensus } from '../../src/inflight/index.ts'
import type { CapabilityRead, Census, TaskCapabilityReads, TaskFailure, TaskRewrite } from '../../src/inflight/index.ts'
import type { CapabilitySpec, RequirementSpec } from '../../src/spec-file/index.ts'
import { cleanupRepos, makeGitRepo } from '../cli/support.ts'
import type { GitRepo } from '../cli/support.ts'

afterEach(cleanupRepos)

function requirement(name: string, description: string): RequirementSpec {
  return { requirement: name, description, scenarios: [] }
}

function spec(options: { readonly requirements?: readonly RequirementSpec[]; readonly terms?: readonly { readonly term: string; readonly definition: string }[] } = {}): CapabilitySpec {
  return { capability: 'cli', requirements: options.requirements ?? [], terms: options.terms ?? [] }
}

function read(before: CapabilitySpec, after: CapabilitySpec): CapabilityRead {
  return { capability: 'cli', before, after }
}

function taskRead(task: string, capabilities: readonly CapabilityRead[]): TaskCapabilityReads {
  return { task, branch: `work/${task}`, capabilities }
}

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A rewritten requirement's description is answered as reworded, carrying both texts
// GIVEN a TASK whose branch rewrote one requirement's description
// WHEN the census is computed
// THEN that requirement is answered as reworded, carrying the description as it stood where the
//      branch left its TARGET_BRANCH and as the branch now has it
it('answers a rewritten requirement as reworded, carrying both texts', () => {
  const before = spec({ requirements: [requirement('A bare command answers something', 'the old text')] })
  const after = spec({ requirements: [requirement('A bare command answers something', 'the new text')] })

  const census = computeCensus({ reads: [taskRead('b', [read(before, after)])], failures: [] })

  expect(census).toEqual({
    tasks: [
      {
        task: 'b',
        branch: 'work/b',
        capabilities: [
          {
            capability: 'cli',
            requirements: [
              { kind: 'reworded', requirement: 'A bare command answers something', before: 'the old text', after: 'the new text' },
            ],
            terms: [],
          },
        ],
      },
    ],
    failures: [],
  })
})

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A requirement the branch added is answered as new, carrying only the after text
// GIVEN a TASK whose branch added a requirement that was not declared where the branch left its TARGET_BRANCH
// WHEN the census is computed
// THEN that requirement is answered as new, carrying only the text the branch now has
it('answers an added requirement as new, carrying only the after text', () => {
  const before = spec({})
  const after = spec({ requirements: [requirement('A new promise', 'the new text')] })

  const census = computeCensus({ reads: [taskRead('b', [read(before, after)])], failures: [] })

  expect(census.tasks[0]?.capabilities).toEqual([
    { capability: 'cli', requirements: [{ kind: 'new', requirement: 'A new promise', after: 'the new text' }], terms: [] },
  ])
})

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A requirement the branch removed is answered as gone, carrying only the before text
// GIVEN a TASK whose branch removed a requirement that was declared where the branch left its TARGET_BRANCH
// WHEN the census is computed
// THEN that requirement is answered as gone, carrying only the text it had where the branch left its TARGET_BRANCH
it('answers a removed requirement as gone, carrying only the before text', () => {
  const before = spec({ requirements: [requirement('An old promise', 'the old text')] })
  const after = spec({})

  const census = computeCensus({ reads: [taskRead('b', [read(before, after)])], failures: [] })

  expect(census.tasks[0]?.capabilities).toEqual([
    { capability: 'cli', requirements: [{ kind: 'gone', requirement: 'An old promise', before: 'the old text' }], terms: [] },
  ])
})

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A requirement neither end moved is absent from the census entirely
// GIVEN a TASK whose branch left one requirement's description exactly as it stood where the branch left its TARGET_BRANCH
// WHEN the census is computed
// THEN that TASK is absent from the census entirely, because it rewrote nothing
it('leaves a TASK that rewrote nothing out of the census entirely', () => {
  const before = spec({ requirements: [requirement('Unmoved', 'same text')] })
  const after = spec({ requirements: [requirement('Unmoved', 'same text')] })

  const census = computeCensus({ reads: [taskRead('b', [read(before, after)])], failures: [] })

  expect(census.tasks).toEqual([])
})

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A rewritten TERM is answered beside that file's rewritten requirements
// GIVEN a TASK whose branch reworded both a TERM and a requirement defined in the same capability file
// WHEN the census is computed
// THEN that TERM is answered beside the rewritten requirement of the file it lives in
it('answers a rewritten TERM beside that file\'s requirements', () => {
  const before = spec({
    requirements: [requirement('A bare command answers something', 'the old text')],
    terms: [{ term: 'MANIFEST', definition: 'old' }],
  })
  const after = spec({
    requirements: [requirement('A bare command answers something', 'the new text')],
    terms: [{ term: 'MANIFEST', definition: 'new' }],
  })

  const census = computeCensus({ reads: [taskRead('b', [read(before, after)])], failures: [] })

  expect(census.tasks[0]?.capabilities).toEqual([
    {
      capability: 'cli',
      requirements: [{ kind: 'reworded', requirement: 'A bare command answers something', before: 'the old text', after: 'the new text' }],
      terms: [{ kind: 'reworded', term: 'MANIFEST', before: 'old', after: 'new' }],
    },
  ])
})

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A TASK whose own census could not be read is a named problem, and every other TASK still answers
// GIVEN a queue holding one TASK whose branch could not be read and one whose branch rewrote a requirement
// WHEN the census is computed
// THEN the unreadable TASK is answered as a named problem, and the other TASK's census still answers
it('answers an unreadable TASK as a named problem, and still answers the rest', () => {
  const before = spec({ requirements: [requirement('X', 'old')] })
  const after = spec({ requirements: [requirement('X', 'new')] })
  const failure: TaskFailure = { task: 'broken', reason: 'work/broken is not a revision this repository has' }

  const census = computeCensus({ reads: [taskRead('b', [read(before, after)])], failures: [failure] })

  expect(census.failures).toEqual([failure])
  expect(census.tasks.map(task => task.task)).toEqual(['b'])
})

const SPEC_PATH = 'specs/cli.md'

/** Four requirements and a TERM, each worded so one can be rewritten without touching the rest. */
const ORIGINAL_SPEC = [
  '# cli',
  '',
  '### Term: GREETING',
  '',
  'original GREETING',
  '',
  ...['Exits', 'Greets', 'Logs', 'Parses'].flatMap(name => [`### Requirement: ${name}`, '', `original ${name}`, '']),
].join('\n')

/** Commits new wording on a branch for the named requirements and TERMs, leaving the rest as they stood. */
async function reword(
  repo: GitRepo,
  options: { readonly branch: string; readonly names: readonly string[]; readonly wording: string },
): Promise<void> {
  await repo.git(['checkout', options.branch])
  const before = await repo.read(SPEC_PATH)
  const after = options.names.reduce(
    (text, name) => text.replace(new RegExp(`^\\w+ ${name}$`, 'm'), `${options.wording} ${name}`),
    before,
  )
  await repo.write(SPEC_PATH, after)
  await repo.git(['commit', '-m', `${options.branch}: reword`, '--', SPEC_PATH])
  await repo.git(['checkout', 'main'])
}

/** Queues a TASK whose branch, cut from `cutFrom`, rewrote one requirement. */
async function enterRewrite(
  repo: GitRepo,
  options: { readonly task: string; readonly cutFrom: string; readonly rewrites: string; readonly target?: string },
): Promise<void> {
  const branch = `work/${options.task}`
  await repo.git(['branch', branch, options.cutFrom])
  await reword(repo, { branch, names: [options.rewrites], wording: options.task })

  const target = options.target === undefined ? {} : { target: options.target }
  await repo.write(
    `.proofspec/dispatch/${options.task}/MANIFEST`,
    JSON.stringify({ intentRef: 'docs/x.md', branch, ...target }),
  )
  await repo.write(`.proofspec/dispatch/${options.task}/state`, 'queued')
}

async function censusOf(repo: GitRepo): Promise<Census> {
  const read = await runCensusInFlight(repo.root)
  if (!read.ok) throw new Error(`expected a census, got a refusal: ${read.reason}`)
  return read.census
}

/** The census of a TASK that rewrote exactly one requirement, from its original wording. */
function onlyRewrite(task: string, name: string): TaskRewrite {
  const requirements = [{ kind: 'reworded', requirement: name, before: `original ${name}`, after: `${task} ${name}` }] as const
  return { task, branch: `work/${task}`, capabilities: [{ capability: 'cli', requirements, terms: [] }] }
}

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: Each TASK's census is measured from its merge-base with its own TARGET_BRANCH
// GIVEN a queue holding a TASK whose `target` names a branch that rewrote a requirement and a TERM
//       the BASE_BRANCH still holds in their old words, and a TASK that names no `target`, with
//       each TASK's branch cut from its own TARGET_BRANCH and rewriting a different requirement,
//       and each TARGET_BRANCH having since rewritten that same requirement and one more
// WHEN the census is computed for the queue
// THEN each TASK's census names only the requirement its own branch rewrote, and the text before is
//      the one that stood where the branch left its TARGET_BRANCH, not the one that stands there now
it('measures each TASK from its merge-base with its own TARGET_BRANCH', async () => {
  const repo = await makeGitRepo({ [SPEC_PATH]: ORIGINAL_SPEC })
  await repo.git(['branch', 'release'])
  await reword(repo, { branch: 'release', names: ['Greets', 'GREETING'], wording: 'released' })
  await enterRewrite(repo, { task: 'targeted', cutFrom: 'release', rewrites: 'Parses', target: 'release' })
  await enterRewrite(repo, { task: 'untargeted', cutFrom: 'main', rewrites: 'Exits' })
  await reword(repo, { branch: 'release', names: ['Parses', 'Logs'], wording: 'later' })
  await reword(repo, { branch: 'main', names: ['Exits', 'Logs'], wording: 'later' })

  const census = await censusOf(repo)

  expect(census).toEqual({
    tasks: [onlyRewrite('targeted', 'Parses'), onlyRewrite('untargeted', 'Exits')],
    failures: [],
  })
})

/** The census of a queue whose first TASK names a deleted target, and whose second names none. */
async function censusWithDeletedTarget(leftBehind: 'nothing' | 'a tag of that name'): Promise<Census> {
  const repo = await makeGitRepo({ [SPEC_PATH]: ORIGINAL_SPEC })
  await repo.git(['branch', 'release'])
  await reword(repo, { branch: 'release', names: ['Greets'], wording: 'released' })
  await enterRewrite(repo, { task: 'orphaned', cutFrom: 'release', rewrites: 'Parses', target: 'release' })
  await enterRewrite(repo, { task: 'standing', cutFrom: 'main', rewrites: 'Exits' })
  await repo.git(['branch', '-D', 'release'])
  // On the TASK's own work, so taking the tag for the branch would find nothing rewritten and no problem.
  if (leftBehind === 'a tag of that name') await repo.git(['tag', '--no-sign', 'release', 'work/orphaned'])
  return censusOf(repo)
}

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A TASK whose TARGET_BRANCH does not exist carries a named problem, and every other TASK's census still answers
// GIVEN a queue holding a TASK whose `target` names a branch that has been deleted, once with no
//       tag of that name and once with one, and another TASK whose branch rewrote a requirement
// WHEN the census is computed for the queue
// THEN the first TASK carries a named problem and no rewrite measured from the BASE_BRANCH, and the
//      other TASK's rewrite is answered
it('answers a TASK whose TARGET_BRANCH is gone as a named problem, and still answers the rest', async () => {
  const untagged = await censusWithDeletedTarget('nothing')
  const tagged = await censusWithDeletedTarget('a tag of that name')

  const expected = {
    tasks: [onlyRewrite('standing', 'Exits')],
    failures: [{ task: 'orphaned', reason: expect.stringMatching(/\S/) }],
  }
  // Compared together, so a failure in one case never hides the other.
  expect({ untagged, tagged }).toEqual({ untagged: expected, tagged: expected })
})

// Requirement: The census names every requirement and TERM a TASK's branch rewrote, relative to its TARGET_BRANCH
// Scenario: A TASK that names no `target` carries a named problem in the census when the BASE_BRANCH does not exist
// GIVEN a settings file whose baseBranch names a branch the repository does not have, a TASK that
//       names no `target`, and another TASK whose `target` names a branch that exists and whose
//       branch rewrote a requirement
// WHEN the census is computed for the queue
// THEN the first TASK carries a named problem and no rewrite, and the other TASK's rewrite is answered
it('answers a TASK naming no target as a named problem when the BASE_BRANCH is missing', async () => {
  const repo = await makeGitRepo({ [SPEC_PATH]: ORIGINAL_SPEC })
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'missing-base' }))
  await repo.git(['branch', 'release'])
  await reword(repo, { branch: 'release', names: ['Greets'], wording: 'released' })
  await enterRewrite(repo, { task: 'untargeted', cutFrom: 'main', rewrites: 'Exits' })
  await enterRewrite(repo, { task: 'targeted', cutFrom: 'release', rewrites: 'Parses', target: 'release' })

  const census = await censusOf(repo)

  expect(census).toEqual({
    tasks: [onlyRewrite('targeted', 'Parses')],
    failures: [{ task: 'untargeted', reason: expect.stringMatching(/\S/) }],
  })
})
