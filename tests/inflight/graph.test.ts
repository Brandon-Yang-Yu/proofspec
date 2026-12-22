// Capability: inflight

import { afterEach, expect, it } from 'vitest'
import { inflight } from '../../src/cli/index.ts'
import { computeGraph } from '../../src/inflight/index.ts'
import type { TaskChange, TaskEntry } from '../../src/inflight/index.ts'
import { cleanupRepos, makeGitRepo } from '../cli/support.ts'
import type { GitRepo } from '../cli/support.ts'

afterEach(cleanupRepos)

function change(task: string, options: Partial<TaskChange> = {}): TaskChange {
  return {
    task,
    editedCapabilities: [],
    changedTerms: [],
    blockedBy: [],
    ...options,
  }
}

type Files = Readonly<Record<string, string>>

/** A glossary defining two TERMs, neither in terms of the other. */
function glossaryOf(definitions: { readonly foo: string; readonly bar: string }): string {
  return `### Term: FOO\n\n${definitions.foo}\n\n### Term: BAR\n\n${definitions.bar}\n`
}

async function commitOnNewBranch(repo: GitRepo, branch: string, files: Files): Promise<void> {
  await repo.git(['checkout', '-b', branch])
  for (const [path, content] of Object.entries(files)) await repo.write(path, content)
  await repo.git(['add', 'specs'])
  await repo.git(['commit', '-m', `${branch}: edit`])
}

/**
 * Queues TASK `a` with `target: 'release'`: `release` is cut from `main` and commits its own
 * files, then `work/a` is cut from `release` and commits its own. `main` never takes the work
 * of `release`, so a graph measured from `main` would charge the TASK with both commits.
 */
async function enterTaskOnRelease(repo: GitRepo, edits: { readonly release: Files; readonly task: Files }): Promise<void> {
  await commitOnNewBranch(repo, 'release', edits.release)
  await commitOnNewBranch(repo, 'work/a', edits.task)
  await repo.git(['checkout', 'main'])
  const manifest = { intentRef: 'docs/x.md', branch: 'work/a', target: 'release' }
  await repo.write('.proofspec/dispatch/a/MANIFEST', JSON.stringify(manifest))
  await repo.write('.proofspec/dispatch/a/state', 'queued')
}

async function readTaskEntry(repo: GitRepo, task: string): Promise<TaskEntry | undefined> {
  const outcome = await inflight({ cwd: repo.root })
  if (outcome.kind !== 'inflight') throw new Error(`expected an inflight report, got ${outcome.kind}`)
  return outcome.report.tasks.find(one => one.task === task)
}

// Requirement: The graph reports a writes edge for every CAPABILITY_FILE and TERM a TASK's branch changed
// Scenario: A writes edge is reported for every CAPABILITY_FILE the branch edited
// GIVEN a TASK whose branch edited the cli and guard capability files
// WHEN the graph is computed
// THEN it reports a writes edge from the TASK to each of them
it('reports a writes edge for every CAPABILITY_FILE the branch edited', () => {
  const graph = computeGraph({
    changes: [change('a', { editedCapabilities: ['cli', 'guard'] })],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a'],
  })

  const task = graph.tasks.find(one => one.task === 'a')
  expect(task?.writes).toEqual([
    { kind: 'capability', name: 'cli' },
    { kind: 'capability', name: 'guard' },
  ])
})

// Requirement: The graph reports a writes edge for every CAPABILITY_FILE and TERM a TASK's branch changed
// Scenario: A writes edge is reported for every TERM whose definition the branch changed
// GIVEN a TASK whose branch changed the definition of TERM MANIFEST
// WHEN the graph is computed
// THEN it reports a writes edge from the TASK to that TERM
it('reports a writes edge for every TERM whose definition changed', () => {
  const graph = computeGraph({
    changes: [change('a', { changedTerms: ['MANIFEST'] })],
    failures: [],
    vocabulary: { terms: [{ term: 'MANIFEST', definition: 'a hand-off' }], capabilities: [] },
    queue: ['a'],
  })

  const task = graph.tasks.find(one => one.task === 'a')
  expect(task?.writes).toEqual([{ kind: 'term', name: 'MANIFEST' }])
})

// Requirement: The graph reports a writes edge for every CAPABILITY_FILE and TERM a TASK's branch changed
// Scenario: No writes edge is reported for what the TASK's own TARGET_BRANCH already changed
// GIVEN a TASK whose `target` names a branch that edited one CAPABILITY_FILE and changed one TERM
//       since it left the BASE_BRANCH, and whose own branch, cut from there, edited another
//       CAPABILITY_FILE and changed another TERM
// WHEN the inflight command is run
// THEN the TASK's writes edges name what its own branch edited and changed, and neither the
//      CAPABILITY_FILE nor the TERM its TARGET_BRANCH had already changed
it('reports no writes edge for what its own TARGET_BRANCH already changed', async () => {
  const repo = await makeGitRepo({
    'specs/cli.md': '# cli\n',
    'specs/guard.md': '# guard\n',
    'specs/glossary.md': glossaryOf({ foo: 'The first foo.', bar: 'The first bar.' }),
  })
  await enterTaskOnRelease(repo, {
    release: {
      'specs/cli.md': '# cli\n\nchanged by release\n',
      'specs/glossary.md': glossaryOf({ foo: 'The second foo.', bar: 'The first bar.' }),
    },
    task: {
      'specs/guard.md': '# guard\n\nchanged by a\n',
      'specs/glossary.md': glossaryOf({ foo: 'The second foo.', bar: 'The second bar.' }),
    },
  })

  const task = await readTaskEntry(repo, 'a')

  // The glossary is here because the TASK's own branch edited it to change BAR.
  expect(task?.writes).toEqual([
    { kind: 'capability', name: 'glossary' },
    { kind: 'capability', name: 'guard' },
    { kind: 'term', name: 'BAR' },
  ])
})

// Requirement: The graph reports a reopened edge to every other CAPABILITY_FILE a changed TERM reaches
// Scenario: A reopened edge reaches a CAPABILITY_FILE whose requirement words use a changed TERM
// GIVEN a TASK that changed TERM MANIFEST, and a capability file whose requirement uses MANIFEST
// WHEN the graph is computed
// THEN it reports a reopened edge from the TASK to that capability file
it('reaches a CAPABILITY_FILE whose requirement words use a changed TERM', () => {
  const graph = computeGraph({
    changes: [change('a', { changedTerms: ['MANIFEST'] })],
    failures: [],
    vocabulary: {
      terms: [{ term: 'MANIFEST', definition: 'a hand-off' }],
      capabilities: [{ capability: 'inflight', texts: ['A MANIFEST that cannot stand is refused'] }],
    },
    queue: ['a'],
  })

  const task = graph.tasks.find(one => one.task === 'a')
  expect(task?.reopened).toEqual([{ kind: 'capability', name: 'inflight' }])
})

// Requirement: The graph reports a reopened edge to every other CAPABILITY_FILE a changed TERM reaches
// Scenario: A reopened edge reaches a CAPABILITY_FILE whose requirement words use a TERM that is
//           itself defined in terms of a changed one
// GIVEN a TASK that changed TERM MANIFEST, a TERM TASK defined using MANIFEST, and a capability
//       file whose requirement uses TASK but never MANIFEST
// WHEN the graph is computed
// THEN it reports a reopened edge from the TASK to that capability file
it('reaches a CAPABILITY_FILE whose requirement uses a TERM defined in terms of a changed one', () => {
  const graph = computeGraph({
    changes: [change('a', { changedTerms: ['MANIFEST'] })],
    failures: [],
    vocabulary: {
      terms: [
        { term: 'MANIFEST', definition: 'a hand-off' },
        { term: 'TASK', definition: 'a branch and the MANIFEST committed to it' },
      ],
      capabilities: [{ capability: 'inflight', texts: ['Every other TASK still answers'] }],
    },
    queue: ['a'],
  })

  const task = graph.tasks.find(one => one.task === 'a')
  expect(task?.reopened).toEqual([{ kind: 'capability', name: 'inflight' }])
})

// Requirement: The graph reports a reopened edge to every other CAPABILITY_FILE a changed TERM reaches
// Scenario: A CAPABILITY_FILE both edited and reopened carries only the writes edge
// GIVEN a TASK that edited a capability file its own changed TERM would otherwise reopen
// WHEN the graph is computed
// THEN that file appears only under writes, never under reopened
it('reports only the writes edge for a CAPABILITY_FILE both edited and reopened', () => {
  const graph = computeGraph({
    changes: [change('a', { editedCapabilities: ['inflight'], changedTerms: ['MANIFEST'] })],
    failures: [],
    vocabulary: {
      terms: [{ term: 'MANIFEST', definition: 'a hand-off' }],
      capabilities: [{ capability: 'inflight', texts: ['A MANIFEST that cannot stand is refused'] }],
    },
    queue: ['a'],
  })

  const task = graph.tasks.find(one => one.task === 'a')
  expect(task?.writes).toEqual([{ kind: 'capability', name: 'inflight' }, { kind: 'term', name: 'MANIFEST' }])
  expect(task?.reopened).toEqual([])
})

// Requirement: The graph reports a reopened edge to every other CAPABILITY_FILE a changed TERM reaches
// Scenario: A TERM the TASK's own TARGET_BRANCH already changed reopens nothing for the TASK
// GIVEN a TASK whose `target` names a branch that changed one TERM since it left the BASE_BRANCH,
//       whose own branch, cut from there, changed another TERM, and one CAPABILITY_FILE using each
// WHEN the inflight command is run
// THEN the TASK's reopened edges reach the CAPABILITY_FILE that uses the TERM its own branch
//      changed, and not the one that uses only the TERM its TARGET_BRANCH had already changed
it('reopens nothing through a TERM its own TARGET_BRANCH already changed', async () => {
  const repo = await makeGitRepo({
    'specs/uses-foo.md': '### Requirement: Something about FOO\n\nUses FOO in its own words.\n',
    'specs/uses-bar.md': '### Requirement: Something about BAR\n\nUses BAR in its own words.\n',
    'specs/glossary.md': glossaryOf({ foo: 'The first foo.', bar: 'The first bar.' }),
  })
  await enterTaskOnRelease(repo, {
    release: { 'specs/glossary.md': glossaryOf({ foo: 'The second foo.', bar: 'The first bar.' }) },
    task: { 'specs/glossary.md': glossaryOf({ foo: 'The second foo.', bar: 'The second bar.' }) },
  })

  const task = await readTaskEntry(repo, 'a')

  expect(task?.reopened).toEqual([{ kind: 'capability', name: 'uses-bar' }])
})

// Requirement: The graph draws a blockedBy edge straight from the MANIFEST
// Scenario: One `blockedBy` edge is drawn for each entry of `blocked`, each carrying its own reason
// GIVEN a TASK whose `blocked` lists two TASKs standing in flight on the queue, each entry with a
//       different reason
// WHEN the graph is computed
// THEN two blockedBy edges run from the waiting TASK, one to each named TASK, each carrying
//      exactly the reason its own entry records, and no problem is reported
it('draws one blockedBy edge for each entry of blocked, each carrying its own reason', () => {
  const graph = computeGraph({
    changes: [
      change('a'),
      change('b'),
      change('c', {
        blockedBy: [
          { task: 'a', reason: "needs a's parser" },
          { task: 'b', reason: "needs b's schema" },
        ],
      }),
    ],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b', 'c'],
  })

  const task = graph.tasks.find(one => one.task === 'c')
  expect(task?.blockedBy).toEqual([
    { task: 'a', reason: "needs a's parser" },
    { task: 'b', reason: "needs b's schema" },
  ])
  expect(task?.problems).toEqual([])
})

// Requirement: The graph draws a blockedBy edge straight from the MANIFEST
// Scenario: A `blockedBy` edge is drawn though neither branch is an ancestor of the other
// GIVEN a blocked TASK where neither its branch nor the blocker's branch is an ancestor of
//       the other — a fact the computation's input never carries, holding only names, edits,
//       and the manifest fact itself
// WHEN the graph is computed
// THEN the edge is drawn anyway and no problem is reported for it — nothing is verified in git
it('draws a blockedBy edge though neither branch is an ancestor of the other', () => {
  const graph = computeGraph({
    changes: [
      change('a'),
      change('b', { blockedBy: [{ task: 'a', reason: "needs a's parser" }] }),
    ],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b'],
  })

  const task = graph.tasks.find(one => one.task === 'b')
  expect(task?.blockedBy).toEqual([{ task: 'a', reason: "needs a's parser" }])
  expect(task?.problems).toEqual([])
})

// Requirement: The graph draws a blockedBy edge straight from the MANIFEST
// Scenario: Every TASK a waiting TASK's edges name joins it in one group, so the blockers'
//           shared file raises no relationship
// GIVEN a TASK blocked on two TASKs, the two blockers having both written the same
//       CAPABILITY_FILE, with no edge between the two blockers themselves; and, beside that,
//       the same queue with a further TASK blocked by nothing that also wrote the file
// WHEN the graph is computed over each
// THEN over the first no relationship is raised on that file, because the two blockers stand
//      in the waiting TASK's one group; over the second, one relationship names every TASK
//      that wrote the file
it('joins every TASK a waiting TASK names into one group, so its blockers raise no relationship', () => {
  const waitingOnTwo = [
    change('a', { editedCapabilities: ['cli'] }),
    change('b', { editedCapabilities: ['cli'] }),
    change('w', {
      blockedBy: [
        { task: 'a', reason: "needs a's parser" },
        { task: 'b', reason: "needs b's schema" },
      ],
    }),
  ]
  const grouped = computeGraph({
    changes: waitingOnTwo,
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b', 'w'],
  })
  expect(grouped.relationships).toEqual([])

  const withUnblocked = computeGraph({
    changes: [...waitingOnTwo, change('z', { editedCapabilities: ['cli'] })],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b', 'w', 'z'],
  })
  expect(withUnblocked.relationships).toEqual([{ node: { kind: 'capability', name: 'cli' }, tasks: ['a', 'b', 'z'] }])
})

// Requirement: A relationship is a shared CAPABILITY_FILE or TERM with no blockedBy edge already explaining it
// Scenario: A node a `blockedBy` edge already explains is not reported
// GIVEN two TASK joined by a blockedBy edge and a third, unblocked TASK, all three sharing
//       one spec file
// WHEN relationships are computed
// THEN the blocked pair sharing the file alone raises no relationship — sequencing by design —
//      and the third TASK's overlap with either does raise one, naming all three
it('does not report a node a blockedBy edge already explains', () => {
  const blockedPair = [
    change('a', { editedCapabilities: ['cli'] }),
    change('b', { editedCapabilities: ['cli'], blockedBy: [{ task: 'a', reason: "needs a's parser" }] }),
  ]
  const pair = computeGraph({
    changes: blockedPair,
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b'],
  })
  expect(pair.relationships).toEqual([])

  const withThird = computeGraph({
    changes: [...blockedPair, change('c', { editedCapabilities: ['cli'] })],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b', 'c'],
  })
  expect(withThird.relationships).toEqual([{ node: { kind: 'capability', name: 'cli' }, tasks: ['a', 'b', 'c'] }])
})

// Requirement: A relationship is a shared CAPABILITY_FILE or TERM with no blockedBy edge already explaining it
// Scenario: A node two in-flight TASK are attached to is one relationship naming both
// GIVEN two in-flight TASK that both wrote the same CAPABILITY_FILE, with no blockedBy edge between them
// WHEN the graph is computed
// THEN one relationship names both TASK on that node
it('reports one relationship naming both TASK sharing a node', () => {
  const graph = computeGraph({
    changes: [change('a', { editedCapabilities: ['cli'] }), change('b', { editedCapabilities: ['cli'] })],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b'],
  })

  expect(graph.relationships).toEqual([{ node: { kind: 'capability', name: 'cli' }, tasks: ['a', 'b'] }])
})

// Requirement: A relationship is a shared CAPABILITY_FILE or TERM with no blockedBy edge already explaining it
// Scenario: A node three TASK share is named once, not as three pairs
// GIVEN three in-flight TASK that all wrote the same CAPABILITY_FILE
// WHEN the graph is computed
// THEN one relationship names all three, not three separate pairs
it('names a node three TASK share once, not as three pairs', () => {
  const graph = computeGraph({
    changes: [
      change('a', { editedCapabilities: ['cli'] }),
      change('b', { editedCapabilities: ['cli'] }),
      change('c', { editedCapabilities: ['cli'] }),
    ],
    failures: [],
    vocabulary: { terms: [], capabilities: [] },
    queue: ['a', 'b', 'c'],
  })

  expect(graph.relationships).toEqual([{ node: { kind: 'capability', name: 'cli' }, tasks: ['a', 'b', 'c'] }])
})

// Requirement: A relationship is a shared CAPABILITY_FILE or TERM with no blockedBy edge already explaining it
// Scenario: Two TASK that both changed only unrelated TERM do not relate on the glossary file alone
// GIVEN two in-flight TASK that each changed a different, unrelated TERM
// WHEN the graph is computed
// THEN no relationship is reported on the glossary capability file
it('does not relate two TASK on the glossary file alone', () => {
  const graph = computeGraph({
    changes: [
      change('a', { editedCapabilities: ['glossary'], changedTerms: ['MANIFEST'] }),
      change('b', { editedCapabilities: ['glossary'], changedTerms: ['STANDARD'] }),
    ],
    failures: [],
    vocabulary: {
      terms: [
        { term: 'MANIFEST', definition: 'a hand-off' },
        { term: 'STANDARD', definition: 'a judged description' },
      ],
      capabilities: [],
    },
    queue: ['a', 'b'],
  })

  expect(graph.relationships).toEqual([])
})
