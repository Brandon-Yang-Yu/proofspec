# glossary

Answers what the spec's own words mean, and what happens when one of them changes.

A spec speaks in words — a turn, the margin — and two readers can hear two things in the
same one. A TERM fixes a meaning once, the way a legal document defines its defined terms:
the vocabulary is written once, in the glossary, and a requirement uses a TERM in the exact
form it was defined in — capitals, singular, unchanged — so a reader always knows which
words carry a meaning of their own.

The other half is the price of that. A definition is part of every PROMISE that uses the
word: rewrite it and the PROMISE behind it has not moved a line of its tests, but what
that test is claimed to prove has changed underneath it. This capability is what keeps
that change from passing unreviewed.

A TERM is not one of the format's reserved words. `### Requirement:`, `### Term:`, and the
Gherkin step keywords are the tool's — written in backticks, defined by the capabilities
that parse them, and meaning the same thing in every repository. A TERM is this project's:
defined in a CAPABILITY_FILE, used in the exact form, and owned by whoever owns that repo's
spec.

### Term: TERM

A word defined once, in a Term section, that means that one thing everywhere. A requirement
uses a TERM in the exact form it was defined in — capitals, singular, unchanged — so a
reader always knows which words carry a meaning of their own.

### Term: CAPABILITY_FILE

The committed markdown file that holds one capability: the descriptions of its requirements,
the TERM sections it defines, and the generated block that records where their scenarios are
proven.

### Term: CLAIM

The behaviour text of a PROOF_SITE: its scenario title and its GIVEN, WHEN and THEN steps,
read as the assertion its PROOF has to keep. A CLAIM sits above the code, not inside it, so
editing the code never silently rewrites what was claimed.

### Term: KEY

The digest a judgement is filed under, made of the CLAIM, the PROOF, the STANDARD, and the
definition of every TERM the STANDARD uses. What line anything sits on is no part of a KEY,
so a file reformatted moves no judgement.

### Term: LEASE

A time-bounded hold scoped to one TASK, taken before starting its executor session so
that two scheduling passes finding the same ready TASK do not both start one. A LEASE is not
renewed and carries no notion of whether the process behind it is still alive: it expires,
and becomes reclaimable, once a short grace period passes without the TASK's state
advancing to `building`.

### Term: LEDGER

The append-only record of judgements: one line per reviewed PROMISE, filed under the KEY it
was judged under. A line is a fact about a KEY, so two branches that both reviewed both keep
their lines.

### Term: BASE_BRANCH

The branch named by the `baseBranch` key of the project's settings file,
`.proofspec/config.json`. It is `main` when that file names no branch. It is the
TARGET_BRANCH of every TASK that names no target.

It is the base a repo chooses to build on, not the main branch under another name. Where
work travels after it lands there is the repo's own flow, and no concern of the queue.

### Term: TARGET_BRANCH

The branch one TASK's work is cut from, measured against, merged into, and settled into.
It is the branch the `target` field of the TASK's MANIFEST names. When the MANIFEST has no
`target`, it is the BASE_BRANCH.

A TARGET_BRANCH that a `target` names exists only as a local branch. When no local branch has
that name, the TARGET_BRANCH does not exist, even if a tag has the same name. A tag is never
read in the branch's place.

Each TASK has its own TARGET_BRANCH, and two TASKs in one queue may differ in it. A TASK's
branch landing in its own TARGET_BRANCH ends the TASK's life in the queue. Landing in any
other branch does not.

### Term: MANIFEST

The JSON hand-off a TASK's own worktree carries: an `intentRef` saying where the change
intent is written, a `branch` on which the TASK's work is built, and a `blocked` field
saying which TASKs, if any, this TASK waits behind. The field is absent when nothing
blocks the TASK. Its branch is then cut from the TARGET_BRANCH like any other. When
something does block it, the field is a list that is never empty:
`blocked: [{task, reason}, ...]`. Each entry names one TASK in `task`. Its `reason` says
why this TASK must wait behind that one. The reason travels with the name because the
choice to wait is a decision about order, and the branches alone do not record it. A
TASK blocked by nothing carries no reason, because building from the TARGET_BRANCH is the
normal course and needs no argument.

A MANIFEST that still holds the older single form, `blocked: {task, reason}`, reads as a
list of one entry. Nothing already on disk needs rewriting.

The field was named `base` before this change. The MANIFEST files standing in live
queue entries are rewritten to the new field mechanically, and nothing is lost: queue
files are untracked, so no commit pins the old spelling.

A MANIFEST may also hold a `target` field: the name of the local branch that is this
TASK's TARGET_BRANCH. The field is absent when the TASK names no target. An older MANIFEST
has no `target`, so it reads as naming none, and it needs no rewriting.

The `intentRef` is read by one rule with two shapes. The reserved name `INTENT` names
the TASK's own queue entry's `INTENT` file — `.proofspec/dispatch/<task>/INTENT`, a
conventional file name in the family of `MANIFEST`, `state`, `LEASE`, and `heartbeat`.
Any other value names a file on the TASK's `branch`. A TASK whose intent is the settled
spec file itself — the normal case — writes no extra document at all: its `intentRef`
names that file on the branch, where the investigation agent committed the real spec
and TERM text. A TASK whose intent does not fit in `specs/*.md` — a persona, a docs
page, a change spanning several files — keeps its intent document as the queue entry's
own `INTENT` file, committed nowhere, so its branch may reach `enqueue_task` carrying
zero commits. The MANIFEST does not restate the intent's text either way, because a
description of an edit can disagree with the edit: the branch is the record for a file
named on it, and the queue entry's `INTENT` file is the record for the reserved name.
An untracked record can be rewritten with no trace, so an executor reads what the file
says now, not the text a commit pins. Once the TASK merges and a scheduling pass prunes its
queue entry, the record moves whole into the archive — `.proofspec/archive/<task>/` — with
the rest of the entry, and stays readable there (`specs/schedule.md`): the per-TASK record
of what was settled is kept with the finished TASK.

### Term: PROMISE

One scenario claimed at one PROOF_SITE: its CLAIM, its PROOF, and the STANDARD it is judged
against, bound into the one unit the gate holds. Change any of the three and the PROMISE that
was judged is not this one.

### Term: PROOF

The code a CLAIM is proven by: everything from the CLAIM to the last line of its test. A
PROOF is what a change to the tests puts its hands on, and what a PROMISE stands on.

### Term: PROOF_SITE

One place that claims to prove a scenario: a whole test, or a tagged block of assertions
inside one. A parameterised test is one PROOF_SITE however many rows its table has.

### Term: STANDARD

The description of a requirement — what every scenario under it is judged against. The
definition of every TERM the STANDARD uses is part of it, so a redefined word is a different
question asked of every PROMISE beneath it.

### Term: TASK

One unit of in-flight work: a branch, the MANIFEST committed to it, and the state word its
queue entry currently holds.

### Requirement: A TERM is used when it appears in the exact form it was defined in

Finding every TERM a PROMISE's words use SHALL be a whole-word match of each TERM in the
exact form it was defined in, across the PROMISE's requirement heading and description,
its scenario title and steps, and other TERM definitions.

The convention is the matcher. A TERM written in capitals and used in capitals needs no
case folding, no plurals, no stemming: TURN matches TURN and nothing else, because the form
is the agreement. A word that merely contains the TERM — TURNING — or spells it differently
— turn, Turns — is not a use, and reading one as such would re-open a PROMISE the
vocabulary never reached.

<!-- scenarios: generated -->
- "A TERM is used when it appears as a whole word in the exact form it was defined in" → tests/glossary/use.test.ts
- "A word that merely contains the TERM, or spells it differently, is not a use" → tests/glossary/use.test.ts
<!-- /scenarios -->

### Requirement: The words of a phrase TERM are joined by underscores

A TERM of more than one word SHALL join its words with underscores — PROOF_SITE —
so that one TERM is one token: a reader can tell a defined word from two words
standing beside each other, and the matcher can treat it as a single whole word
with no rule of its own.

<!-- scenarios: generated -->
- "A TERM heading that spaces its words fails the build" → tests/glossary/underscore.test.ts
- "A phrase TERM joined by underscores is one word to the matcher" → tests/glossary/underscore.test.ts
<!-- /scenarios -->

### Requirement: A TERM is changed when its definition is not what it was

Comparing the vocabulary as it stands against the base revision, a TERM SHALL count as
changed when its definition is not the one that revision held — reworded, newly defined, or
gone.

The comparison is by word and whole definition. A definition moved to another file, or
re-ordered beside its neighbours, is the same definition and changes nothing: a TERM's
identity is the word, not where it is written.

<!-- scenarios: generated -->
- "A TERM the base revision does not have is changed" → tests/glossary/change.test.ts
- "A TERM the base revision had and this one does not is changed" → tests/glossary/change.test.ts
- "A reworded definition changes the TERM" → tests/glossary/change.test.ts
<!-- /scenarios -->

### Requirement: A changed TERM re-opens every PROMISE that uses it

A change to a TERM's definition SHALL count as reaching every PROMISE whose STANDARD uses
that TERM — directly, or through another TERM's definition — exactly as a change to the
tests does: the same work list, the same gate, the same reviewing.

A TERM used in a requirement's heading or description re-opens every scenario under that
requirement, because the description is the STANDARD each of them is judged against. A TERM
used in one scenario's title or steps re-opens that scenario alone: the others share the
action, not the sentence. A TERM used only inside another TERM's definition re-opens that
TERM's users, because a defined word built on a word that moved has moved with it.

A changed TERM no PROMISE uses re-opens nothing. The vocabulary is allowed to hold words
nobody leans on yet; only a PROMISE whose STANDARD moved is a PROMISE worth judging again.

<!-- scenarios: generated -->
- "A TERM used in a requirement's heading or description re-opens every scenario under it" → tests/glossary/reopen.test.ts
- "A TERM used in one scenario's title or steps re-opens that scenario alone" → tests/glossary/reopen.test.ts
- "A TERM used only inside another TERM's definition re-opens that TERM's users" → tests/glossary/reopen.test.ts
- "A changed TERM no PROMISE uses re-opens nothing" → tests/glossary/reopen.test.ts
<!-- /scenarios -->
