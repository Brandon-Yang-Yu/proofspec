// Capability: cli

import { rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { check, exitCodeOf, renderAnswer, review, touched } from '../../src/cli/index.ts'
import type {
  Outcome,
  TouchedReport,
  TouchedRequirement,
  TouchedScenarioReport,
  TouchedSummary,
  TouchedUnmatched,
} from '../../src/cli/index.ts'
import { REVIEW_PROTOCOL, requirementKey } from '../../src/review/index.ts'
import { CAPABILITY, cleanupRepos, makeGitRepo, makeRepo, REQUIREMENT, sharedTestFile, specFile, testFile, TEST_PATH } from './support.ts'
import type { GitRepo } from './support.ts'

afterEach(cleanupRepos)

const FIRST = 'A first behavior'
const SECOND = 'A second behavior'

/** The address the fixture's one requirement is asked for by. */
const KEY = requirementKey({ capability: CAPABILITY, requirement: REQUIREMENT })

/** A repo under git whose one capability file records both scenarios its test proves. */
function inSync(): Readonly<Record<string, string>> {
  return {
    [`specs/${CAPABILITY}.md`]: specFile({ recorded: [FIRST, SECOND] }),
    [TEST_PATH]: testFile([FIRST, SECOND]),
  }
}

/**
 * The report an outcome carries. Naming what came back instead rather than returning nothing:
 * an answer of the wrong shape must not read as an answer of this one with nothing in it.
 */
function reportOf(outcome: Outcome): TouchedReport {
  if (outcome.kind !== 'touched') throw new Error(`expected a touched report, got ${outcome.kind}`)
  return outcome.report
}

function summaryOf(outcome: Outcome): TouchedSummary {
  const report = reportOf(outcome)
  if (report.kind !== 'summary') throw new Error(`expected the work list, got ${report.kind}`)
  return report
}

function requirementOf(outcome: Outcome): TouchedRequirement {
  const report = reportOf(outcome)
  if (report.kind !== 'requirement') throw new Error(`expected one requirement, got ${report.kind}`)
  return report
}

function unmatchedOf(outcome: Outcome): TouchedUnmatched {
  const report = reportOf(outcome)
  if (report.kind !== 'unmatched') throw new Error(`expected the unmatched lines, got ${report.kind}`)
  return report
}

/** The fixture's one requirement, asked for in full. */
async function requirementIn(cwd: string): Promise<TouchedRequirement> {
  return requirementOf(await touched({ cwd, ask: { kind: 'requirement', key: KEY } }))
}

/** Every scenario that requirement holds, in the file order the report keeps them in. */
function scenariosOf(report: TouchedRequirement): readonly TouchedScenarioReport[] {
  return report.scenarios
}

/** The fixture's test file with one line inside the first proof's body rewritten. */
function bodyEdited(): string {
  return testFile([FIRST, SECOND]).replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)')
}

/** A pass over the first pending promise of the fixture's requirement, citing a line of its proof. */
async function passFirst(cwd: string, proves: number): Promise<Outcome> {
  const [scenario] = scenariosOf(await requirementIn(cwd))
  return review({
    cwd,
    review: { key: scenario?.key ?? '', verdict: 'ok', proves, note: undefined, by: 'a reviewer' },
  })
}

/** One piece of committed work in the TARGET_BRANCH fixtures, each a PROOF of its own requirement. */
type Work = 'later work' | 'own work' | 'target work after the cut' | 'target work before the cut' | 'unpublished work'

const ALL_WORK: readonly Work[] = [
  'later work',
  'own work',
  'target work after the cut',
  'target work before the cut',
  'unpublished work',
]

/** The branch the fixtures' TASKs name as their `target`. */
const TARGET = 'release'

function workPath(work: Work): string {
  return `tests/${work.replaceAll(' ', '-')}.test.ts`
}

function workFile(work: Work): string {
  return testFile([`The ${work} holds`], { requirement: work })
}

/** Rewrites one PROOF on a branch and commits it, answering the commit. Leaves the branch checked out. */
async function commitWork(repo: GitRepo, options: { readonly on: string; readonly work: Work }): Promise<string> {
  await repo.git(['checkout', options.on])
  await repo.write(workPath(options.work), workFile(options.work).replace('expect(true).toBe(true)', 'expect(1 + 1).toBe(2)'))
  // Only the tests are added: the queue stands untracked in the same checkout.
  await repo.git(['add', 'tests'])
  await repo.git(['commit', '-m', options.work])
  return repo.git(['rev-parse', 'HEAD'])
}

/** A CAPABILITY_FILE whose one PROMISE is worded with a TERM, given that TERM's definition. */
function wordingSpec(definition: string): string {
  return [
    '# wording',
    '',
    '### Term: TURN',
    '',
    definition,
    '',
    '### Requirement: A worded promise',
    '',
    'The tool SHALL answer every TURN.',
    '',
  ].join('\n')
}

type TargetRepo = {
  readonly repo: GitRepo
  /** Where main stands: the branch point a fallback to the BASE_BRANCH would measure from. */
  readonly main: string
  /** Where the target stands, one piece of work ahead of main. */
  readonly target: string
}

/**
 * A repo whose target branch holds work main does not, so an answer measured from main names
 * that work and one measured from the target does not.
 */
async function makeTargetRepo(): Promise<TargetRepo> {
  const repo = await makeGitRepo({
    ...inSync(),
    ...Object.fromEntries(ALL_WORK.map(work => [workPath(work), workFile(work)])),
    'specs/wording.md': wordingSpec('One exchange of request and reply.'),
    'tests/wording.test.ts': testFile(['A worded behavior'], { capability: 'wording', requirement: 'A worded promise' }),
  })
  const main = await repo.git(['rev-parse', 'main'])
  await repo.git(['branch', TARGET])
  const target = await commitWork(repo, { on: TARGET, work: 'target work before the cut' })
  return { repo, main, target }
}

/** The same repo with a branch cut from the target that has committed work of its own, checked out. */
async function makeTaskBranch(branch: string): Promise<TargetRepo> {
  const fixture = await makeTargetRepo()
  await fixture.repo.git(['branch', branch, TARGET])
  await commitWork(fixture.repo, { on: branch, work: 'own work' })
  return fixture
}

/** Writes a queue entry in the main checkout. A `target` of `undefined` is left out of the MANIFEST. */
async function queueEntry(
  repo: GitRepo,
  entry: { readonly task: string; readonly branch: string; readonly target: string | undefined },
): Promise<void> {
  const manifest = { intentRef: 'docs/x.md', branch: entry.branch, target: entry.target }
  await repo.write(`.proofspec/dispatch/${entry.task}/MANIFEST`, JSON.stringify(manifest))
  await repo.write(`.proofspec/dispatch/${entry.task}/state`, 'queued')
}

/** Checks a branch out in a worktree named under `.proofspec/worktrees`, freeing the main checkout first. */
async function addWorktree(repo: GitRepo, options: { readonly name: string; readonly branch: string }): Promise<string> {
  const path = join(repo.root, '.proofspec', 'worktrees', options.name)
  await repo.git(['checkout', 'main'])
  await repo.git(['worktree', 'add', path, options.branch])
  return path
}

/** Records where a branch was last published, and has the branch track it as a clone would. */
async function publishAt(repo: GitRepo, options: { readonly branch: string; readonly commit: string }): Promise<void> {
  await repo.git(['update-ref', `refs/remotes/origin/${options.branch}`, options.commit])
  await repo.git(['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'])
  await repo.git(['config', `branch.${options.branch}.remote`, 'origin'])
  await repo.git(['config', `branch.${options.branch}.merge`, `refs/heads/${options.branch}`])
}

/** What a run measured from, and the requirements it reached by name. */
function measured(outcome: Outcome): { readonly base: string; readonly reached: readonly string[] } {
  const summary = summaryOf(outcome)
  return { base: summary.base, reached: summary.requirements.map(one => one.requirement) }
}

/**
 * Holds a run with no revision named to the cannot-run code, which carries no answer at all, and
 * gives its reason. The same run with a revision named has to answer first, so a repo that
 * could not be read for some other cause does not pass for one whose base could not be settled.
 */
async function refusalIn(cwd: string): Promise<string> {
  expect((await touched({ cwd, since: 'HEAD' })).kind).toBe('touched')

  const outcome = await touched({ cwd })
  expect(outcome.kind).toBe('cannot-run')
  expect(exitCodeOf(outcome)).toBe(2)
  if (outcome.kind !== 'cannot-run') throw new Error(`expected cannot-run, got ${outcome.kind}`)
  return outcome.reason
}

// Requirement: A command says which scenarios a change touched
// Scenario: The touched command answers with one entry for each requirement it reached
// GIVEN a repo under git whose test and CAPABILITY_FILE agree, with one line rewritten inside a PROOF
// WHEN the touched command runs with nothing in particular asked for
// THEN it answers with the requirement counted rather than written out, because this is the
//      answer read on every run and one that carried the CLAIM would be the whole branch again
it('answers with a count for each requirement the change reached', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(summary.requirements).toEqual([
    { key: KEY, capability: CAPABILITY, requirement: REQUIREMENT, scenarios: 1, gone: 0, pending: 1 },
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: On main the default base is where main's upstream stands
// GIVEN a repo under git whose change is committed on main, ahead of its upstream, with a clean tree
// WHEN the touched command runs with nothing in particular asked for
// THEN it measures from the upstream tip rather than from HEAD itself, because on main the
//      branch point is HEAD and would answer nothing over what the next push publishes
it('measures from the upstream tip when it runs on main', async () => {
  const repo = await makeGitRepo(inSync())
  // Origin's main stands a commit behind the upstream, which is another remote's, so the
  // base tells the two apart.
  await repo.git(['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  await repo.write('docs/published.md', 'published to the upstream alone\n')
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'published'])
  const published = await repo.git(['rev-parse', 'HEAD'])
  await repo.git(['update-ref', 'refs/remotes/fork/main', published])
  // The fetch refspec is what lets `main@{upstream}` resolve to that tracking ref; a
  // clone has it, a hand-built fixture does not until it is written here.
  await repo.git(['config', 'remote.fork.fetch', '+refs/heads/*:refs/remotes/fork/*'])
  await repo.git(['config', 'branch.main.remote', 'fork'])
  await repo.git(['config', 'branch.main.merge', 'refs/heads/main'])
  await repo.write(TEST_PATH, bodyEdited())
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'change'])

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(summary.base).toBe(published)
  expect(summary.requirements).toEqual([
    { key: KEY, capability: CAPABILITY, requirement: REQUIREMENT, scenarios: 1, gone: 0, pending: 1 },
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A main with no configured upstream measures from where origin stands
// GIVEN a repo under git whose change is committed on main, ahead of a remote-tracking
//      origin main it never told its own main to track, with a clean tree
// WHEN the touched command runs with nothing in particular asked for
// THEN it measures from where origin's main stands, because a repo can carry that tip from
//      its fetches without ever having configured an upstream
it('measures from the origin tracking ref when no upstream is configured', async () => {
  const repo = await makeGitRepo(inSync())
  const published = await repo.git(['rev-parse', 'HEAD'])
  await repo.git(['update-ref', 'refs/remotes/origin/main', published])
  await repo.write(TEST_PATH, bodyEdited())
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'change'])

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(summary.base).toBe(published)
  expect(summary.requirements).toEqual([
    { key: KEY, capability: CAPABILITY, requirement: REQUIREMENT, scenarios: 1, gone: 0, pending: 1 },
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A change inside a PROOF names the scenario and where its requirement is written
// GIVEN a repo under git whose test and CAPABILITY_FILE agree, with one line rewritten inside a PROOF
// WHEN that requirement is asked for in full
// THEN the scenario that PROOF proves is named, with the requirement it proves and the line
//      of the CAPABILITY_FILE that requirement is written on, so the reader lands on the PROMISE
it('names the scenario a changed proof proves and where its requirement is written', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const report = await requirementIn(repo.root)

  expect(report).toEqual(
    expect.objectContaining({
      key: KEY,
      capability: CAPABILITY,
      requirement: REQUIREMENT,
      spec: expect.objectContaining({ file: `specs/${CAPABILITY}.md`, line: 3 }),
      scenarios: [
        {
          key: expect.any(String),
          scenario: FIRST,
          // The site opens at its `// Requirement:` line, three lines above the test itself.
          file: TEST_PATH,
          from: 3,
          to: 8,
          changed: 'proof',
          claim: [{ keyword: 'THEN', text: 'the demonstrated claim holds', line: 5 }],
          proof: [{ from: 6, to: 8, source: 'it("A first behavior", () => {\n  expect(1 + 1).toBe(2)\n})' }],
          reviewed: undefined,
        },
      ],
      gone: [],
    }),
  )
})

// Requirement: A command says which scenarios a change touched
// Scenario: A KEY no touched requirement carries cannot run
// GIVEN a change that reached one requirement, and an address that names none of them
// WHEN that address is asked for
// THEN it is cannot-run rather than an empty requirement, because a stale KEY handed back as
//      "nothing to judge here" is how a reviewer works through a list and reviews nothing
it('reports cannot-run for an address no touched requirement carries', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const outcome = await touched({ cwd: repo.root, ask: { kind: 'requirement', key: 'ffffffffffff' } })

  expect(outcome.kind).toBe('cannot-run')
  expect(exitCodeOf(outcome)).toBe(2)
})

// Requirement: A command says which scenarios a change touched
// Scenario: A change committed since the branch left the BASE_BRANCH is counted
// GIVEN a branch no queue entry names that has committed a change to a PROOF since it left the BASE_BRANCH
// WHEN the touched command runs
// THEN its requirement counts the scenario among those reached, because the question is what
//      this branch touched rather than what is uncommitted
it('counts a change committed on the branch since it left the BASE_BRANCH', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.git(['checkout', '-b', 'work'])
  await repo.write(TEST_PATH, bodyEdited())
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'edit a proof'])

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(summary.requirements.map(one => one.scenarios)).toEqual([1])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A revision given on the command line replaces the branch point
// GIVEN a branch that has committed a change, and a run asked to compare against HEAD
// WHEN the touched command runs
// THEN the committed change is not named, because the comparison is against the revision
//      given rather than where the branch left main
it('compares against the revision given instead of the branch point', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.git(['checkout', '-b', 'work'])
  await repo.write(TEST_PATH, bodyEdited())
  await repo.git(['add', '-A'])
  await repo.git(['commit', '-m', 'edit a proof'])

  const summary = summaryOf(await touched({ cwd: repo.root, since: 'HEAD' }))

  expect(summary.requirements).toEqual([])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A test file not yet added to git is counted
// GIVEN a new test file written but never added to git
// WHEN the touched command runs
// THEN every scenario it proves is counted, because a file git has never seen is new in whole,
//      CLAIM and PROOF alike
it('counts a test file that git has never seen', async () => {
  const repo = await makeGitRepo(inSync())
  // More than one scenario, so a count of one cannot pass for "every scenario it proves".
  const untracked = ['A third behavior', 'A fourth behavior', 'A fifth behavior']
  await repo.write('tests/extra.test.ts', testFile(untracked))

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(summary.requirements.map(one => one.scenarios)).toEqual([untracked.length])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A PROOF the change removed is named from the base revision
// GIVEN a change that deleted one of the two PROOF in a test file
// WHEN that requirement is asked for in full
// THEN the scenario it used to prove is named as gone, read out of the base revision, so a
//      PROMISE left with nothing behind it surfaces at review time
it('names a proof the change removed', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, testFile([FIRST]))
  await repo.write(`specs/${CAPABILITY}.md`, specFile({ recorded: [FIRST] }))

  const report = await requirementIn(repo.root)

  expect(report.gone).toEqual([
    { key: expect.any(String), scenario: SECOND, file: TEST_PATH, reviewed: undefined },
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A line deleted from a PROOF reaches the scenario it proved
// GIVEN a change that only deletes an assertion from a PROOF that still stands
// WHEN the touched command runs, and then that requirement is asked for in full
// THEN the scenario is named with its PROOF changed and waits to be judged, because a test that
//      lost an assertion may no longer prove what its CLAIM says
it('reaches a scenario whose proof only lost a line', async () => {
  const weakened = testFile([FIRST, SECOND])
  const full = weakened.replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)\n  expect(true).toBe(true)')
  const repo = await makeGitRepo({ ...inSync(), [TEST_PATH]: full })
  await repo.write(TEST_PATH, weakened)

  const summary = summaryOf(await touched({ cwd: repo.root }))
  const report = await requirementIn(repo.root)

  expect(summary.requirements).toEqual([
    { key: KEY, capability: CAPABILITY, requirement: REQUIREMENT, scenarios: 1, gone: 0, pending: 1 },
  ])
  expect(scenariosOf(report).map(one => [one.scenario, one.changed])).toEqual([[FIRST, 'proof']])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A step deleted from the Gherkin says the CLAIM changed
// GIVEN a change that only deletes a step from the Gherkin above a PROOF
// WHEN that requirement is asked for in full
// THEN the scenario is named with its CLAIM changed, because a PROMISE with a step fewer says
//      something else
it('says the claim changed when a step was only deleted', async () => {
  const shorter = testFile([FIRST, SECOND])
  const full = shorter.replace('// THEN the demonstrated', '// GIVEN a step\n// THEN the demonstrated')
  const repo = await makeGitRepo({ ...inSync(), [TEST_PATH]: full })
  await repo.write(TEST_PATH, shorter)

  const report = await requirementIn(repo.root)

  expect(scenariosOf(report).map(one => [one.scenario, one.changed])).toEqual([[FIRST, 'claim']])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A step deleted beside an edited PROOF says both changed
// GIVEN a change that deletes a step from the Gherkin and rewrites a line of the PROOF below it
// WHEN that requirement is asked for in full
// THEN the scenario is named once, with both its CLAIM and its PROOF changed
it('says both changed when a step was deleted and the proof edited', async () => {
  const full = testFile([FIRST, SECOND]).replace('// THEN the demonstrated', '// GIVEN a step\n// THEN the demonstrated')
  const repo = await makeGitRepo({ ...inSync(), [TEST_PATH]: full })
  await repo.write(TEST_PATH, bodyEdited())

  const report = await requirementIn(repo.root)

  expect(scenariosOf(report).map(one => [one.scenario, one.changed])).toEqual([[FIRST, 'both']])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A line deleted outside every PROOF reaches no scenario
// GIVEN a change that only deletes a helper standing between two PROOF in a test file
// WHEN the touched command runs
// THEN no requirement is named, because neither PROOF lost a line
it('reaches no scenario when the deleted line was outside every proof', async () => {
  const without = testFile([FIRST, SECOND])
  const helped = without.replace('})\n//', '})\n\nconst helper = 1\n\n//')
  const repo = await makeGitRepo({ ...inSync(), [TEST_PATH]: helped })
  await repo.write(TEST_PATH, without)

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(helped).not.toBe(without)
  expect(summary.requirements).toEqual([])
})

// Requirement: A command says which scenarios a change touched
// Scenario: The lines that prove nothing are counted in the work list and asked for on their own
// GIVEN a change to a helper file beside the tests, which no PROOF owns
// WHEN the touched command runs, and then those lines are asked for
// THEN the work list carries their number and nothing else, and asking for them gives the runs
//      themselves — they are not work anyone judges, and on a real branch there are more of
//      them than there are PROMISE to read
it('counts the lines that prove nothing, and gives them when they are asked for', async () => {
  const repo = await makeGitRepo({ ...inSync(), 'tests/support.ts': 'export const helper = 1\n' })
  await repo.write('tests/support.ts', 'export const helper = 2\n')

  const summary = summaryOf(await touched({ cwd: repo.root }))
  const lines = unmatchedOf(await touched({ cwd: repo.root, ask: { kind: 'unmatched' } }))

  expect(summary).toEqual({ kind: 'summary', base: expect.any(String), requirements: [], unmatched: 1 })
  expect(lines.lines).toEqual([
    { file: 'tests/support.ts', from: 1, to: 1, source: 'export const helper = 2' },
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A changed run that is nothing but blank lines is not reported
// GIVEN a change that only adds a blank line to a helper beside the tests
// WHEN the lines that prove nothing are asked for
// THEN none are given, because git hands a blank line back with every block inserted beside it
//      and they would outnumber the edits worth reading
it('reports nothing for a changed run that is only blank lines', async () => {
  const repo = await makeGitRepo({ ...inSync(), 'tests/support.ts': 'export const helper = 1\n' })
  await repo.write('tests/support.ts', 'export const helper = 1\n\n')

  const lines = unmatchedOf(await touched({ cwd: repo.root, ask: { kind: 'unmatched' } }))

  expect(lines.lines).toEqual([])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A changed file that cannot be read back cannot run
// GIVEN a changed file git names but that cannot be read back from the working tree
// WHEN the touched command runs
// THEN it is cannot-run, because carrying its lines as blank would be a CLAIM about them and
//      a wrong one
it('reports cannot-run when a changed file cannot be read back', async () => {
  const repo = await makeGitRepo({ ...inSync(), 'tests/support.ts': 'export const helper = 1\n' })
  await rm(join(repo.root, 'tests/support.ts'))
  await symlink('nowhere.ts', join(repo.root, 'tests/support.ts'))

  const outcome = await touched({ cwd: repo.root })

  expect(outcome.kind).toBe('cannot-run')
  expect(exitCodeOf(outcome)).toBe(2)
})

// Requirement: A command says which scenarios a change touched
// Scenario: A directory that is not a git repository cannot run
// GIVEN a repo laid out correctly but never put under git
// WHEN the touched command runs
// THEN it is cannot-run with a reason, told apart from a report of nothing touched, so CI
//      cannot read "no changes" out of "I could not look"
it('reports cannot-run where there is no git repository to read', async () => {
  const repo = await makeRepo(inSync())

  const outcome = await touched({ cwd: repo.root })

  expect(outcome).toMatchObject({
    kind: 'cannot-run',
    reason: `${repo.root} is not a git repository`,
  })
  expect(exitCodeOf(outcome)).toBe(2)
})

// Requirement: A command says which scenarios a change touched
// Scenario: A touched scenario carries the source of the lines that prove it
// GIVEN a repo under git whose test and CAPABILITY_FILE agree, with one line rewritten inside a PROOF
// WHEN that requirement is asked for in full
// THEN the scenario carries the proving lines as they are written, so an agent judging whether
//      the test still does what its CLAIM says needs no second read of the file
it('carries the source of the lines that prove a touched scenario', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const report = await requirementIn(repo.root)

  expect(scenariosOf(report).map(one => one.proof)).toEqual([
    [{ from: 6, to: 8, source: 'it("A first behavior", () => {\n  expect(1 + 1).toBe(2)\n})' }],
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: The requirement a touched scenario proves carries the prose written under it
// GIVEN a repo under git whose test and CAPABILITY_FILE agree, with one line rewritten inside a PROOF
// WHEN that requirement is asked for in full
// THEN it comes back with the prose its CAPABILITY_FILE writes under it, so the CLAIM can be
//      judged against the STANDARD it serves without opening the file the report points at
it('carries the prose written under the requirement a touched scenario proves', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const report = await requirementIn(repo.root)

  expect(report.spec).toEqual({
    file: `specs/${CAPABILITY}.md`,
    line: 3,
    description: 'The tool SHALL demonstrate the pipeline end to end.',
  })
})

// Requirement: A command says which scenarios a change touched
// Scenario: One requirement holds every scenario of it the change touched
// GIVEN a change that rewrites a line inside both PROOF of one requirement
// WHEN that requirement is asked for in full
// THEN both scenarios come back under it, so its prose is written once however many of its
//      PROMISE the change reached
it('holds every touched scenario of a requirement under one entry', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, testFile([FIRST, SECOND]).replaceAll('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)'))

  const report = await requirementIn(repo.root)

  expect(report.requirement).toBe(REQUIREMENT)
  expect(scenariosOf(report).map(one => one.scenario)).toEqual([FIRST, SECOND])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A requirement no CAPABILITY_FILE declares carries no prose
// GIVEN a change inside a PROOF whose requirement no CAPABILITY_FILE declares
// WHEN that requirement is asked for in full
// THEN the scenario is still named under it, with nothing where the position and the prose
//      would be: none is written, and the check is what reports the gap
it('carries no prose for a requirement no capability file declares', async () => {
  const undeclared = testFile([FIRST], { requirement: 'A promise nobody wrote down' })
  const repo = await makeGitRepo({
    [`specs/${CAPABILITY}.md`]: specFile({ recorded: [] }),
    [TEST_PATH]: undeclared,
  })
  await repo.write(TEST_PATH, undeclared.replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)'))
  const key = requirementKey({ capability: CAPABILITY, requirement: 'A promise nobody wrote down' })

  const report = requirementOf(await touched({ cwd: repo.root, ask: { kind: 'requirement', key } }))

  expect(report.spec).toBeUndefined()
  expect(scenariosOf(report).map(one => one.scenario)).toEqual([FIRST])
})

// Requirement: A command says which scenarios a change touched
// Scenario: A scenario proven inside a shared test carries every run of lines that prove it
// GIVEN a change inside one block of a test proving two scenarios
// WHEN that requirement is asked for in full
// THEN the block carries the setup its test shares as well as its own statements, and none of
//      its sibling's, because judging a CLAIM against another's evidence is the error to avoid
it('carries both runs of lines that prove a scenario inside a shared test', async () => {
  const shared = sharedTestFile([FIRST, SECOND])
  const repo = await makeGitRepo({
    [`specs/${CAPABILITY}.md`]: specFile({ recorded: [FIRST, SECOND] }),
    [TEST_PATH]: shared,
  })
  await repo.write(TEST_PATH, shared.replace('  expect(outcome.first).toBe(true)', '  expect(outcome.first).toBe(1)'))

  const report = await requirementIn(repo.root)

  expect(scenariosOf(report).map(one => one.proof)).toEqual([
    [
      { from: 5, to: 7, source: "it('one action, two promises', () => {\n  const outcome = act()\n" },
      { from: 11, to: 12, source: '  expect(outcome.first).toBe(1)\n' },
    ],
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: Touched scenarios come back in file order
// GIVEN a change reaching PROOF in two test files, the later-named file listed first by git
// WHEN that requirement is asked for in full
// THEN the scenarios come back in file order rather than the order the diff arrived in, so two
//      runs of the same branch are comparable
it('names touched scenarios in file order', async () => {
  const second = testFile([SECOND])
  const repo = await makeGitRepo({
    [`specs/${CAPABILITY}.md`]: specFile({ recorded: [FIRST, SECOND] }),
    'tests/b.test.ts': second,
  })
  await repo.write('tests/b.test.ts', second.replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)'))
  await repo.write('tests/a.test.ts', testFile([FIRST]))

  const report = await requirementIn(repo.root)

  expect(scenariosOf(report).map(one => one.file)).toEqual(['tests/a.test.ts', 'tests/b.test.ts'])
})

// Requirement: The touched command holds the gate until every PROMISE it reached has been judged
// Scenario: A work list with a PROMISE left unjudged exits non-zero
// GIVEN a change that touched a PROOF nobody has judged
// WHEN the work list is asked for and its exit code is taken
// THEN it is non-zero, which is what lets a hook hold the gate. It is not the tool judging the
//      change: it is the tool saying nobody has, and the two commands that exit non-zero send
//      a reader to different places — the check to the spec, this to the review
it('exits non-zero while a promise it reached is unjudged', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const outcome = await touched({ cwd: repo.root })

  expect(summaryOf(outcome).requirements.map(one => one.pending)).toEqual([1])
  expect(exitCodeOf(outcome)).toBe(1)
})

// Requirement: The touched command holds the gate until every PROMISE it reached has been judged
// Scenario: A work list with every PROMISE judged exits zero
// GIVEN a change whose one touched scenario has been passed by a reviewer
// WHEN the work list is asked for and its exit code is taken
// THEN it is zero, and the requirement still appears with nothing pending, because the list is
//      also the record of what this branch reached
it('exits zero once every promise it reached has been judged', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())
  await passFirst(repo.root, 7)

  const outcome = await touched({ cwd: repo.root })

  expect(summaryOf(outcome).requirements.map(one => one.pending)).toEqual([0])
  expect(exitCodeOf(outcome)).toBe(0)
})

// Requirement: The touched command holds the gate until every PROMISE it reached has been judged
// Scenario: Asking for one requirement exits zero however much is unjudged
// GIVEN a change that touched a PROOF nobody has judged
// WHEN that requirement is asked for in full and its exit code is taken
// THEN it is zero, because fetching the work is not the gate — an agent partway through the
//      reviewing would read every fetch as a broken tool, and stop
it('exits zero when a requirement is fetched, however much of it is unjudged', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const outcome = await touched({ cwd: repo.root, ask: { kind: 'requirement', key: KEY } })

  expect(requirementOf(outcome).scenarios.map(one => one.reviewed)).toEqual([undefined])
  expect(exitCodeOf(outcome)).toBe(0)
})

// Requirement: The requirement asked for carries how its scenarios are to be judged
// Scenario: The requirement asked for carries how its scenarios are to be judged
// GIVEN a change that touched a PROOF
// WHEN that requirement is asked for in full
// THEN it carries how to judge what is under it, because a reviewer asked "is this CLAIM
//      honest?" answers yes and one asked to find the overstatement goes looking, and which of
//      the two gets asked cannot be left to whoever remembers to ask
it('carries how its scenarios are to be judged', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const report = await requirementIn(repo.root)

  expect(report.review).toEqual(REVIEW_PROTOCOL)
})

// Requirement: Any answer can be given in a form a program can read
// Scenario: The touched command answers as JSON when no format is asked for
// GIVEN a touched report and no format named on the command line
// WHEN the answer is rendered
// THEN it comes back as JSON, because this report is read by an agent far more often than by
//      a person, and an agent should not have to remember a flag to be answered in its language
it('answers a touched report as JSON when no format is named', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const answer = renderAnswer(await touched({ cwd: repo.root }), {})

  expect(JSON.parse(answer)).toEqual(expect.objectContaining({ kind: 'summary' }))
})

// Requirement: Any answer can be given in a form a program can read
// Scenario: A verdict still answers as text when no format is asked for
// GIVEN a check's verdict and no format named on the command line
// WHEN the answer is rendered
// THEN it comes back as text, because what a person reads in the log of a build that just
//      failed is a verdict, and the default follows the kind of answer rather than the tool
it('answers a verdict as text when no format is named', async () => {
  const repo = await makeRepo(inSync())

  const answer = renderAnswer(await check({ cwd: repo.root }), {})

  expect(answer).toBe('pass')
})

// Requirement: Any answer can be given in a form a program can read
// Scenario: A format named on the command line is the one used
// GIVEN a touched report and text named as the format
// WHEN the answer is rendered
// THEN it comes back as text rather than the JSON the report defaults to, so naming a format
//      is always the one that decides
it('gives the answer in the format named rather than the default', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const answer = renderAnswer(await touched({ cwd: repo.root }), { format: 'text' })

  // The requirement's name alone would not tell the two apart: it is a field value in the
  // JSON as well, so an ignored format would pass that check. Only the text form opens on a
  // sentence, and only the JSON form parses.
  expect(answer).toMatch(/^touched since \w+ — 1 promise\(s\) still unjudged/)
  expect(() => JSON.parse(answer)).toThrow()
})

// Requirement: Any answer can be given in a form a program can read
// Scenario: The JSON answer is laid out over indented lines when a person asks for it
// GIVEN a touched report and a caller asking for the answer laid out
// WHEN the answer is rendered
// THEN it comes back over indented lines carrying the same report, because a person reading it
//      in a terminal would otherwise reach for another tool to reformat it
it('lays the JSON answer out over indented lines when asked', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())
  const outcome = await touched({ cwd: repo.root })

  const answer = renderAnswer(outcome, { layout: 'indented' })

  expect(answer).toContain('\n  "kind": "summary"')
  expect(JSON.parse(answer)).toEqual(JSON.parse(renderAnswer(outcome, {})))
})

// Requirement: Any answer can be given in a form a program can read
// Scenario: The JSON answer stays on one line when no layout is asked for
// GIVEN a touched report and no layout asked for
// WHEN the answer is rendered
// THEN it is one line, which is what a program parses and what a pipe carries, so no script
//      reading the answer today notices the layout exists
it('keeps the JSON answer on one line when no layout is asked for', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())

  const answer = renderAnswer(await touched({ cwd: repo.root }), {})

  expect(answer.split('\n')).toHaveLength(1)
})

// Requirement: A command says which scenarios a change touched
// Scenario: The terminal form of one requirement says how to record either verdict
// GIVEN a change that touched a PROOF, and that requirement asked for as text
// WHEN the answer is rendered
// THEN it carries both commands that record a judgement, not only the question to judge by,
//      because the terminal form is the one a person reads and it is the person who otherwise
//      has to go and find out how to answer
it('says how to record either verdict in the terminal form of one requirement', async () => {
  const repo = await makeGitRepo(inSync())
  await repo.write(TEST_PATH, bodyEdited())
  const outcome = await touched({ cwd: repo.root, ask: { kind: 'requirement', key: KEY } })

  const answer = renderAnswer(outcome, { format: 'text' })

  expect(answer).toContain(REVIEW_PROTOCOL.judge)
  expect(answer).toContain(REVIEW_PROTOCOL.pass)
  expect(answer).toContain(REVIEW_PROTOCOL.report)
})

// Requirement: A command says which scenarios a change touched
// Scenario: The terminal form of the lines that prove nothing carries them
// GIVEN a change to a helper beside the tests that no PROOF owns, asked for as text
// WHEN the answer is rendered
// THEN the changed line is in it as written, so the terminal form of this shape says what its
//      JSON says rather than pointing at a file for two lines
it('carries the lines that prove nothing in the terminal form', async () => {
  // Indented on purpose. A flush-left fixture cannot tell "as written" from "trimmed", which
  // is how a trim in the terminal form went unnoticed: the indentation is part of what changed.
  const helper = (value: number): string => `export const held = {\n  helper: ${value},\n}\n`
  const repo = await makeGitRepo({ ...inSync(), 'tests/support.ts': helper(1) })
  await repo.write('tests/support.ts', helper(2))
  const outcome = await touched({ cwd: repo.root, ask: { kind: 'unmatched' } })

  const answer = renderAnswer(outcome, { format: 'text' })

  expect(answer).toContain('tests/support.ts:2')
  expect(answer).toContain('      helper: 2,')
})

// Requirement: A command says which scenarios a change touched
// Scenario: Requirements come back in capability then requirement order
// GIVEN a change reaching three requirements that their CAPABILITY_FILE, their capabilities, and their
//       own names each order differently
// WHEN the work list is asked for
// THEN they come back by capability and then by requirement, rather than in the order the diff
//      arrived in — git lists what it tracks ahead of what it has never seen and then goes by
//      path, so the order a diff arrives in is not an order at all, and a report read again on
//      the next run has to be comparable with the last one
it('orders the work list by capability and then by requirement', async () => {
  // Three orders that disagree, so neither half of the sort can be dropped without failing
  // here. Files a, b, c hold zeta, alpha/Z, alpha/Y, so the path order the diff has already
  // applied is wrong; and the requirement names alphabetise A, Y, Z, which puts zeta's first
  // rather than last, so ordering on the requirement alone is wrong too.
  const zeta = testFile(['A zeta behavior'], { capability: 'zeta', requirement: 'A zeta promise' })
  const second = testFile(['A second behavior'], { capability: 'alpha', requirement: 'Z second alpha promise' })
  const first = testFile(['A first behavior'], { capability: 'alpha', requirement: 'Y first alpha promise' })
  const repo = await makeGitRepo({
    'specs/zeta.md': specFile({ capability: 'zeta', requirement: 'A zeta promise', recorded: [] }),
    'specs/alpha.md': specFile({ capability: 'alpha', requirement: 'Y first alpha promise', recorded: [] }),
    'tests/a.test.ts': zeta,
    'tests/b.test.ts': second,
    'tests/c.test.ts': first,
  })
  await repo.write('tests/a.test.ts', zeta.replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)'))
  await repo.write('tests/b.test.ts', second.replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)'))
  await repo.write('tests/c.test.ts', first.replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)'))

  const summary = summaryOf(await touched({ cwd: repo.root }))

  expect(summary.requirements.map(one => [one.capability, one.requirement])).toEqual([
    ['alpha', 'Y first alpha promise'],
    ['alpha', 'Z second alpha promise'],
    ['zeta', 'A zeta promise'],
  ])
})

// Requirement: A command says which scenarios a change touched
// Scenario: On a TASK's branch the change is measured from where it left the TASK's TARGET_BRANCH
// GIVEN a queue entry in the main checkout whose `target` names a branch with work the BASE_BRANCH
//       does not hold, and the TASK's own worktree, whose branch was cut from that target and has
//       committed a change to another PROOF, with the target having gained more work since
// WHEN the touched command runs in that worktree with no `--since`
// THEN the TASK's own change is counted, and no work of its TARGET_BRANCH is, neither what it held
//      before the cut nor what it gained after
it("measures a TASK's branch from where it left its target", async () => {
  const { repo } = await makeTargetRepo()
  // The target also redefines a TERM: the PROMISE worded with it is the target's to reopen, and
  // a changed TERM is read from a diff of its own, which has to start at the same commit.
  await repo.write('specs/wording.md', wordingSpec('One exchange, reply included.'))
  await repo.git(['add', 'specs'])
  await repo.git(['commit', '-m', 'the target redefines TURN'])
  const target = await repo.git(['rev-parse', TARGET])
  await repo.git(['branch', 'work/task', TARGET])
  await commitWork(repo, { on: 'work/task', work: 'own work' })
  await commitWork(repo, { on: TARGET, work: 'target work after the cut' })
  await queueEntry(repo, { task: 'task', branch: 'work/task', target: TARGET })
  const cwd = await addWorktree(repo, { name: 'task', branch: 'work/task' })

  expect(measured(await touched({ cwd }))).toEqual({ base: target, reached: ['own work'] })
})

// Requirement: A command says which scenarios a change touched
// Scenario: The TASK is found by the branch checked out, wherever that checkout stands
// GIVEN a TASK whose `target` names a branch other than the BASE_BRANCH, and whose branch is checked
//       out, in turn, in the main checkout and in a worktree outside `.proofspec/worktrees`
// WHEN the touched command runs there with no `--since`
// THEN it compares against the branch point with the TASK's TARGET_BRANCH
it('finds the TASK by its branch in the main checkout and in a worktree elsewhere', async () => {
  const { repo, target } = await makeTaskBranch('work/task')
  await queueEntry(repo, { task: 'task', branch: 'work/task', target: TARGET })

  const inMainCheckout = await touched({ cwd: repo.root })

  const elsewhere = join((await makeRepo({})).root, 'checkout')
  await repo.git(['checkout', 'main'])
  await repo.git(['worktree', 'add', elsewhere, 'work/task'])
  const inWorktree = await touched({ cwd: elsewhere })
  // The entry is found by its MANIFEST alone, whatever its state word says and with none at all.
  await repo.write('.proofspec/dispatch/task/state', 'merged')
  const onceMerged = await touched({ cwd: elsewhere })
  await rm(join(repo.root, '.proofspec/dispatch/task/state'))
  const withNoState = await touched({ cwd: elsewhere })

  for (const outcome of [inMainCheckout, inWorktree, onceMerged, withNoState]) {
    expect(measured(outcome)).toEqual({ base: target, reached: ['own work'] })
  }
})

// Requirement: A command says which scenarios a change touched
// Scenario: On a branch no queue entry names the change is measured from the BASE_BRANCH
// GIVEN a queue holding a TASK whose `target` names another branch, and a branch no queue entry names,
//       cut from that target, checked out in turn in the main checkout and in a worktree under
//       `.proofspec/worktrees` whose name the queue does not hold
// WHEN the touched command runs there with no `--since`
// THEN it compares against the branch point with the BASE_BRANCH, so the work already in that other
//      branch is counted
it('measures a branch no queue entry names from the BASE_BRANCH', async () => {
  const { repo, main } = await makeTaskBranch('investigation')
  await queueEntry(repo, { task: 'task', branch: 'work/task', target: TARGET })
  const fromMain = { base: main, reached: ['own work', 'target work before the cut'] }

  const inMainCheckout = await touched({ cwd: repo.root })
  const cwd = await addWorktree(repo, { name: 'unqueued', branch: 'investigation' })
  const inWorktree = await touched({ cwd })

  expect(measured(inMainCheckout)).toEqual(fromMain)
  expect(measured(inWorktree)).toEqual(fromMain)
})

// Requirement: A command says which scenarios a change touched
// Scenario: A TASK branch with no commits of its own never counts unpublished work in its TARGET_BRANCH
// GIVEN a TASK whose `target` names a branch other than the BASE_BRANCH, that branch ahead of its
//       published tip, and the TASK's branch just cut from it with no commits of its own
// WHEN the touched command runs on the TASK's branch with no `--since`
// THEN it compares against the branch point with the TARGET_BRANCH, and reaches no requirement
it('reaches nothing on a TASK branch just cut from an unpublished target', async () => {
  const { repo, main, target } = await makeTargetRepo()
  await publishAt(repo, { branch: TARGET, commit: main })
  // The BASE_BRANCH is published too, as in any clone: measuring from its published tip, the
  // way every other branch with no commits does, would count the target's work.
  await publishAt(repo, { branch: 'main', commit: main })
  await queueEntry(repo, { task: 'task', branch: 'work/task', target: TARGET })
  await repo.git(['checkout', '-b', 'work/task', TARGET])

  expect(measured(await touched({ cwd: repo.root }))).toEqual({ base: target, reached: [] })

  // The branch named main is a target like any other where the settings file names another base.
  await repo.git(['branch', 'trunk', main])
  await publishAt(repo, { branch: 'trunk', commit: main })
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'trunk' }))
  const unpublished = await commitWork(repo, { on: 'main', work: 'unpublished work' })
  await queueEntry(repo, { task: 'onto-main', branch: 'work/onto-main', target: 'main' })
  await repo.git(['checkout', '-b', 'work/onto-main', 'main'])

  expect(measured(await touched({ cwd: repo.root }))).toEqual({ base: unpublished, reached: [] })
})

// Requirement: A command says which scenarios a change touched
// Scenario: On any other branch with no commits of its own the change is measured from the BASE_BRANCH's published tip
// GIVEN a BASE_BRANCH ahead of its published tip, and a branch just cut from it with no commits of its
//       own, which is, in turn, that of a TASK that names no `target`, that of a TASK whose `target`
//       names the BASE_BRANCH, and one no queue entry names
// WHEN the touched command runs on that branch with no `--since`
// THEN it compares against the branch point with the published tip, so the unpublished work is counted
it('measures any other branch with no commits from the published tip', async () => {
  const { repo, main: published } = await makeTargetRepo()
  await commitWork(repo, { on: 'main', work: 'unpublished work' })
  await publishAt(repo, { branch: 'main', commit: published })
  await queueEntry(repo, { task: 'plain', branch: 'work/plain', target: undefined })
  await queueEntry(repo, { task: 'explicit', branch: 'work/explicit', target: 'main' })

  for (const branch of ['work/plain', 'work/explicit', 'unnamed']) {
    await repo.git(['checkout', '-b', branch, 'main'])

    expect(measured(await touched({ cwd: repo.root })), branch).toEqual({
      base: published,
      reached: ['unpublished work'],
    })
  }
})

// Requirement: A command says which scenarios a change touched
// Scenario: A TARGET_BRANCH that does not exist cannot run
// GIVEN a TASK whose `target` names a branch that has been deleted, once with no tag of that name and
//       once with one, and whose branch is checked out
// WHEN the touched command runs with no `--since`
// THEN it exits the cannot-run code, and gives no answer measured from the BASE_BRANCH
it('reports cannot-run when the target branch does not exist, tag or no tag', async () => {
  const { repo } = await makeTaskBranch('work/task')
  await queueEntry(repo, { task: 'task', branch: 'work/task', target: TARGET })
  await repo.git(['branch', '-D', TARGET])

  await refusalIn(repo.root)

  // On the TASK's own work, so a run that took the tag for the branch would answer.
  await repo.git(['update-ref', `refs/tags/${TARGET}`, 'work/task'])
  await refusalIn(repo.root)
})

// Requirement: A command says which scenarios a change touched
// Scenario: A TASK that names no `target` cannot run when the BASE_BRANCH does not exist
// GIVEN a settings file whose baseBranch names a branch the repository does not have, and the
//       checked-out branch of a TASK that names no `target`, cut from the branch named main
// WHEN the touched command runs with no `--since`
// THEN it exits the cannot-run code, and gives no answer measured from another branch
it('reports cannot-run for a TASK with no target when the BASE_BRANCH does not exist', async () => {
  const { repo } = await makeTargetRepo()
  await repo.git(['branch', 'work/task', 'main'])
  await commitWork(repo, { on: 'work/task', work: 'own work' })
  await queueEntry(repo, { task: 'task', branch: 'work/task', target: undefined })
  await repo.write('.proofspec/config.json', JSON.stringify({ baseBranch: 'absent' }))

  await refusalIn(repo.root)
})

// Requirement: A command says which scenarios a change touched
// Scenario: A TASK's own worktree whose MANIFEST cannot be read cannot run
// GIVEN a TASK's own worktree under `.proofspec/worktrees`, and a queue entry for the TASK that holds,
//       in turn, no MANIFEST, a MANIFEST that is not valid JSON, and one whose `target` is not a
//       non-empty string
// WHEN the touched command runs in that worktree with no `--since`
// THEN it exits the cannot-run code, and gives no answer measured from the BASE_BRANCH
it("reports cannot-run in a TASK's own worktree when its MANIFEST cannot be read", async () => {
  // The branch says nothing of the TASK's name, so only the worktree's own path tells whose it is.
  const { repo } = await makeTaskBranch('topic/parser')
  const cwd = await addWorktree(repo, { name: 'task', branch: 'topic/parser' })
  await repo.write('.proofspec/dispatch/task/state', 'queued')

  // No MANIFEST stands beside the state yet.
  await refusalIn(cwd)

  const named = { intentRef: 'docs/x.md', branch: 'topic/parser' }
  const unreadable = ['{ not json', JSON.stringify({ ...named, target: '' }), JSON.stringify({ ...named, target: 7 })]
  for (const manifest of unreadable) {
    await repo.write('.proofspec/dispatch/task/MANIFEST', manifest)
    await refusalIn(cwd)
  }
})

// Requirement: A command says which scenarios a change touched
// Scenario: Another TASK's unreadable MANIFEST does not stop the command
// GIVEN a TASK with a readable MANIFEST whose `target` names a branch other than the BASE_BRANCH, and
//       another queue entry whose MANIFEST cannot be read
// WHEN the touched command runs in the first TASK's worktree with no `--since`
// THEN it answers, compared against the branch point with the first TASK's TARGET_BRANCH
it("answers past another TASK's unreadable MANIFEST", async () => {
  const { repo, target } = await makeTaskBranch('work/task')
  await queueEntry(repo, { task: 'task', branch: 'work/task', target: TARGET })
  await repo.write('.proofspec/dispatch/another/MANIFEST', '{ not json')
  await repo.write('.proofspec/dispatch/another/state', 'queued')
  const cwd = await addWorktree(repo, { name: 'task', branch: 'work/task' })

  expect(measured(await touched({ cwd }))).toEqual({ base: target, reached: ['own work'] })
})

// Requirement: A command says which scenarios a change touched
// Scenario: Two queue entries naming the checked-out branch with different TARGET_BRANCHes cannot run
// GIVEN two queue entries whose MANIFESTs name the checked-out branch, and whose TARGET_BRANCHes
//       differ
// WHEN the touched command runs with no `--since`
// THEN it exits the cannot-run code with a reason naming both TASKs
it('reports cannot-run naming both TASKs when their targets differ', async () => {
  const { repo } = await makeTaskBranch('work/shared')
  await repo.git(['branch', 'hotfix', 'main'])
  await queueEntry(repo, { task: 'alpha-task', branch: 'work/shared', target: TARGET })
  // An entry that names no target has the BASE_BRANCH as its TARGET_BRANCH, so it differs too:
  // passing over it for the one entry that names a target would be a quiet choice.
  for (const target of ['hotfix', undefined]) {
    await queueEntry(repo, { task: 'beta-task', branch: 'work/shared', target })

    const reason = await refusalIn(repo.root)

    expect(reason).toContain('alpha-task')
    expect(reason).toContain('beta-task')
  }
}, 15000)

// Requirement: A command says which scenarios a change touched
// Scenario: Two queue entries naming the checked-out branch with the same TARGET_BRANCH do run
// GIVEN two queue entries whose MANIFESTs name the checked-out branch, where in turn both name the
//       same `target`, and one names no `target` while the other names the BASE_BRANCH
// WHEN the touched command runs with no `--since`
// THEN it answers, compared against the branch point with the TARGET_BRANCH the two share
it('answers when two TASKs on one branch share a target', async () => {
  const { repo, main, target } = await makeTaskBranch('work/shared')
  await queueEntry(repo, { task: 'alpha-task', branch: 'work/shared', target: TARGET })
  await queueEntry(repo, { task: 'beta-task', branch: 'work/shared', target: TARGET })
  const bothNamed = await touched({ cwd: repo.root })

  await queueEntry(repo, { task: 'alpha-task', branch: 'work/shared', target: undefined })
  await queueEntry(repo, { task: 'beta-task', branch: 'work/shared', target: 'main' })
  const oneImplied = await touched({ cwd: repo.root })

  expect(measured(bothNamed)).toEqual({ base: target, reached: ['own work'] })
  expect(measured(oneImplied)).toEqual({ base: main, reached: ['own work', 'target work before the cut'] })
})

// Requirement: A command says which scenarios a change touched
// Scenario: A revision given on the command line is used where the TARGET_BRANCH could not be settled
// GIVEN the checked-out branch of a TASK whose TARGET_BRANCH does not exist, then of one whose own
//       worktree has a MANIFEST that cannot be read, then of two whose TARGET_BRANCHes differ
// WHEN the touched command runs with `--since` naming a revision
// THEN each run answers, compared against the revision given
it('uses the revision given where the target could not be settled', async () => {
  // Two commits of its own, so the revision given is neither main's branch point nor the target's.
  const { repo } = await makeTaskBranch('work/task')
  const given = await repo.git(['rev-parse', 'work/task'])
  await commitWork(repo, { on: 'work/task', work: 'later work' })
  const fromGiven = { base: given, reached: ['later work'] }

  await queueEntry(repo, { task: 'task', branch: 'work/task', target: 'absent' })
  const missingTarget = await touched({ cwd: repo.root, since: given })

  const cwd = await addWorktree(repo, { name: 'task', branch: 'work/task' })
  await repo.write('.proofspec/dispatch/task/MANIFEST', '{ not json')
  const unreadableManifest = await touched({ cwd, since: given })

  await queueEntry(repo, { task: 'task', branch: 'work/task', target: TARGET })
  await queueEntry(repo, { task: 'rival', branch: 'work/task', target: 'main' })
  const differingTargets = await touched({ cwd, since: given })

  expect(measured(missingTarget)).toEqual(fromGiven)
  expect(measured(unreadableManifest)).toEqual(fromGiven)
  expect(measured(differingTargets)).toEqual(fromGiven)
})

// Requirement: touched measures the tests a caller gives it
// Scenario: Tests given with their root are scanned and diffed where they live
// GIVEN a repo under git whose one test lives in src/ui as a .test.tsx the conventional walk never reads, with one line rewritten inside a PROOF
// WHEN the touched command runs with that file given as the tests and src/ui as their root
// THEN it answers with the requirement the changed PROOF reaches, which it could only do by
//      reading the given file in place of discovery and scoping the diff to the given root —
//      either half left on the conventional tests/ would see nothing change and judge nothing
it('answers from tests given by the caller, diffed at the root they were given with', async () => {
  const testPath = 'src/ui/demo.test.tsx'
  const repo = await makeGitRepo({
    [`specs/${CAPABILITY}.md`]: specFile({ recorded: [FIRST, SECOND], testPath }),
    [testPath]: testFile([FIRST, SECOND]),
  })
  await repo.write(testPath, testFile([FIRST, SECOND]).replace('  expect(true).toBe(true)', '  expect(1 + 1).toBe(2)'))

  const summary = summaryOf(
    await touched({
      cwd: repo.root,
      tests: { roots: ['src/ui'], files: [{ path: testPath, source: await repo.read(testPath) }] },
    }),
  )

  expect(summary.requirements).toEqual([
    { key: KEY, capability: CAPABILITY, requirement: REQUIREMENT, scenarios: 1, gone: 0, pending: 1 },
  ])
})

// Requirement: touched measures the tests a caller gives it
// Scenario: A test deleted from a given root is read back as no longer proven
// GIVEN a repo under git whose one test lives in src/ui, and a working tree with that file deleted
// WHEN the touched command runs with no files left to give and src/ui as the root
// THEN the PROOF the base revision held is reported as gone and still owes a judgement,
//      because a removal outside the conventional tests/ is exactly the change a gate that
//      diffed only tests/ would wave through
it('reports a deleted given test as gone, through the root it was given with', async () => {
  const testPath = 'src/ui/demo.test.tsx'
  const repo = await makeGitRepo({
    [`specs/${CAPABILITY}.md`]: specFile({ recorded: [FIRST], testPath }),
    [testPath]: testFile([FIRST]),
  })
  await repo.git(['rm', testPath])

  const summary = summaryOf(await touched({ cwd: repo.root, tests: { roots: ['src/ui'], files: [] } }))

  expect(summary.requirements).toEqual([
    { key: KEY, capability: CAPABILITY, requirement: REQUIREMENT, scenarios: 0, gone: 1, pending: 1 },
  ])
})
