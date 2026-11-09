import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentEndEvent, ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { readState, writeState } from '../cli/queue.ts'
import type { FireSchedulingPass } from '../cli/settle.ts'
import { createToolCore, piExecute, registrationsFor, resolveCore, resolveReportEnv, refreshHeartbeat } from '../mcp/core.ts'
import type { CoreOptions, PiToolResult, ToolCore, ToolName } from '../mcp/core.ts'
import { BUILDING } from '../schedule/types.ts'
import guardNameKill from './name-kill.ts'

/**
 * The `pi` adapter for the progress tools (`specs/progress.md`, `specs/mcp.md`). Every rule —
 * `report_task_state`, `report_task_phase`, `settle_task`, and the heartbeat write — lives in
 * the one core both transports answer from (`src/mcp/core.ts`); this entry point only
 * registers the tools against `pi` and subscribes the heartbeat to the six observable-move
 * events, carrying every call straight to the core and every answer straight back. One act
 * is this transport's own, outside the shared contract: the provider-error watch, which
 * parks a `building` TASK for a human when its `pi` session stops for good on a provider
 * error.
 */

// The rules' one home is the core; these re-exports keep their proofs where they stand
// (`tests/progress/*` imports them here).
export {
  REPORTABLE_STATES,
  refreshHeartbeat,
  resolveReportEnv,
  runReportTaskPhase,
  runReportTaskState,
  runSettleTask,
} from '../mcp/core.ts'
export type {
  ReportableState,
  ReportEnv,
  ReportTaskPhaseInput,
  ReportTaskPhaseResult,
  ReportTaskStateResult,
} from '../mcp/core.ts'

/** The tools this adapter registers — the progress third of the one surface table. */
const PROGRESS_TOOLS: readonly ToolName[] = ['report_task_state', 'report_task_phase', 'settle_task']

/**
 * The core the pi boundary functions below answer from. A fresh real core, so calling one of
 * them behaves exactly like calling the registered tool: same rules, same answers, with no
 * test-injected core in between.
 */
function defaultCore(fireSchedulingPass?: FireSchedulingPass): ToolCore {
  return createToolCore({ fireSchedulingPass })
}

/** `report_task_state`'s pi boundary — pulled out so a test can call it directly with a
 *  constructed `ExtensionContext` and prove the queue and TASK are resolved from the
 *  environment, never from `ctx.cwd`. Resolves from `process.env`, never from `ctx.cwd`. */
export function executeReportTaskState(
  toolCallId: string,
  params: Readonly<Record<string, unknown>>,
  signal: AbortSignal | undefined,
  onUpdate: unknown,
  ctx: ExtensionContext,
): Promise<PiToolResult> {
  return piExecute(defaultCore(), 'report_task_state')(toolCallId, params, signal, onUpdate, ctx)
}

/** `report_task_phase`'s pi boundary, pulled out for the same reason `executeReportTaskState`
 *  is: a test calls it with a constructed `ExtensionContext` and proves the write lands under
 *  `PROOFSPEC_QUEUE_ROOT`, never under `ctx.cwd`. */
export function executeReportTaskPhase(
  toolCallId: string,
  params: Readonly<Record<string, unknown>>,
  signal: AbortSignal | undefined,
  onUpdate: unknown,
  ctx: ExtensionContext,
): Promise<PiToolResult> {
  return piExecute(defaultCore(), 'report_task_phase')(toolCallId, params, signal, onUpdate, ctx)
}

/** `settle_task`'s pi boundary, pulled out for the same reason: a test calls it with a
 *  constructed `ExtensionContext` and proves the settle resolves its queue from the
 *  environment, never from `ctx.cwd`. The settle itself is the shared one the scheduling pass
 *  runs — the tool adds no conditions of its own and skips none. The five leading params are
 *  the execute signature pi imposes; what this boundary adds of its own rides the trailing
 *  options object, so the addition never compounds the imposed positionals (style rule 4). */
export function executeSettleTask(
  toolCallId: string,
  params: Readonly<Record<string, unknown>>,
  signal: AbortSignal | undefined,
  onUpdate: unknown,
  ctx: ExtensionContext,
  options?: { readonly fireSchedulingPass?: FireSchedulingPass },
): Promise<PiToolResult> {
  return piExecute(defaultCore(options?.fireSchedulingPass), 'settle_task')(toolCallId, params, signal, onUpdate, ctx)
}

/** What the extension can be handed: a `CoreInjection` — the core both transports answer
 *  from, bare or as `{ core }`. */
export type ProgressInjection = ToolCore | CoreOptions

/** The QUESTION a parked TASK carries: the provider's own error text — the `errorMessage`
 *  pi records on a failed reply, or its text content — else a line saying the provider
 *  stopped the session, so the QUESTION still tells a human why the TASK stopped. */
function errorTextFrom(message: unknown): string {
  const errorMessage = (message as { readonly errorMessage?: unknown } | undefined)?.errorMessage
  if (typeof errorMessage === 'string' && errorMessage !== '') return errorMessage
  const content = (message as { readonly content?: unknown } | undefined)?.content
  if (typeof content === 'string' && content !== '') return content
  if (Array.isArray(content)) {
    const text = content
      .filter((block): block is { readonly text: string } =>
        typeof block === 'object' && block !== null && typeof (block as { readonly text?: unknown }).text === 'string')
      .map(block => block.text)
      .join('')
    if (text !== '') return text
  }
  return 'The provider stopped this session on an error.'
}

/** The watch's act at the stop for good: when the TASK is `building`, park it for a human —
 *  the provider's error into the entry's `QUESTION`, then the state word
 *  `blocked-on-question` — the same park the Claude Code `StopFailure` hook writes
 *  (`src/mcp/provider-error.ts`). No executor is switched and no session is started: with
 *  no second harness to fall back to, what runs next is a human's call. The queue entry is
 *  resolved the way `report_task_state` resolves it, and an unset variable means this
 *  session is not one the queue started, so nothing is guessed. The QUESTION path mirrors
 *  `QUEUE_DIR` the way the provider-error entry does (`src/mcp/provider-error.ts`). */
async function parkOnProviderError(message: unknown): Promise<void> {
  const envResult = resolveReportEnv(process.env)
  if (!envResult.ok) return
  const { queueRoot, task } = envResult.env
  if ((await readState(queueRoot, task)) !== BUILDING) return
  await writeFile(join(queueRoot, '.proofspec', 'dispatch', task, 'QUESTION'), errorTextFrom(message))
  await writeState(queueRoot, task, 'blocked-on-question')
}

/** Whether a run ended on a provider error: its last message is a reply pi recorded with
 *  `stopReason: 'error'` — the provider refusing, as opposed to finishing, running out of
 *  length, handing over to a tool, or being aborted. */
function endedOnProviderError(event: AgentEndEvent): boolean {
  const last = event.messages.at(-1)
  if (last === undefined || !('role' in last) || last.role !== 'assistant') return false
  return last.stopReason === 'error'
}

/**
 * The real `pi` extension: registers the four limbs `specs/progress.md` names —
 * `report_task_state` and `report_task_phase` (the words an executor session reports back),
 * `settle_task` (the one act among the four), and the heartbeat (the fact refreshed on every
 * move) — so a session tells the queue where it stands without ever needing to know where
 * its own worktree sits relative to the main checkout. An injected core (the MCP server's
 * own, say) makes the two transports answer from one core. Beside them it subscribes the
 * provider-error watch (`parkOnProviderError`) and the name-kill guard (`./name-kill.ts`).
 */
export default function progressExtension(pi: ExtensionAPI, injection?: ProgressInjection): void {
  guardNameKill(pi)

  // The heartbeat limb: the same zero-argument step subscribed to every move a session can be
  //  seen making — the six events the requirement pins and no others. A function of no
  //  parameters fits each handler signature, so no casts are needed.
  pi.on('turn_start', refreshHeartbeat)
  pi.on('turn_end', refreshHeartbeat)
  pi.on('tool_execution_start', refreshHeartbeat)
  pi.on('tool_execution_update', refreshHeartbeat)
  pi.on('tool_execution_end', refreshHeartbeat)
  pi.on('message_update', refreshHeartbeat)

  // The provider-error watch: `agent_end` says how each run ended, `agent_settled` that pi
  // will not go on by itself. Only the run ending last counts — a failed run pi then retried
  // past ends again on the retry, clearing the held reply before the stop.
  let failedReply: unknown
  pi.on('agent_end', event => {
    failedReply = endedOnProviderError(event) ? event.messages.at(-1) : undefined
  })
  pi.on('agent_settled', async () => {
    if (failedReply === undefined) return
    await parkOnProviderError(failedReply)
  })

  const core = resolveCore(injection)
  for (const registration of registrationsFor(PROGRESS_TOOLS)) {
    pi.registerTool({ ...registration, execute: piExecute(core, registration.name) })
  }
}
