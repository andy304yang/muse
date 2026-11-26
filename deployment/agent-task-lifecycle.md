# Goal-level task completion (2026-11-12)

Local and cloud ExecutionAgent runs now require `task_outcome` before emitting a
normal final result. The tool records `completed`, `waiting_for_user`, or `blocked`,
a complete answer/question, and verification or blocker evidence. A prose-only
model exit re-enters the same ADK session, up to three corrective continuations.
This continues from existing tool results; it never resubmits the original task.
The original time/control/approval gates remain active, with a shared model-call
budget across continuation rounds. Further tools invalidate an earlier outcome.

For essential missing information, the current agent retains the unfinished goal
and injects it with the user's next answer. Explicit stop and new-chat reset clear
that pending goal. Process restart does not auto-resume pending actions; existing
inbox recovery marks interrupted work for review. This is not a durable background
job queue or an independent factual evaluator: the model supplies evidence, and
its correctness must still be judged against actual tool observations.

DesktopChat forwards task status; TaskMessages records waiting and blocked states
instead of treating any answer as a successful return. Both Mac and phone cloud
clients use the same worker, so this server change needs no client install.

Cloud deployment uses a snapshot and hash check of current files, changes only
this feature, backs up touched files, and restarts only when the worker is idle.
The cloud executor has other differences from local development; do not replace
it with the full local development file.

## Validation

- 61 focused tests passed. One unrelated existing transport test was excluded:
  `test_rebind_routes_cached_callbacks_confirmation_and_result_to_new_peer`
  expects no `agent_confirmation_status` event, but the existing transport emits it.
- Live Baidu Windows worker: one request opened a new browser tab, attempted to
  fill the address, recovered from an input error by observing again, successfully
  navigated to example.com, read it, and returned `task_status=completed` with a
  title, Chinese summary and source URL. No intermediate user reply was supplied.
- Both scoped cloud updates were applied only after the worker reported idle.
  Mac local source is updated; the already-running Mac sidecar was not restarted.
