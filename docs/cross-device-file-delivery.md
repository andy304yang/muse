# Phone-to-Mac task delivery

Protocol design reference: https://nanomuse.cn/docs/hub (reviewed 2026-11-11).
Implementation extends Jerry's existing paired WebRTC transport; no NanoMuse code was imported.

## Implemented

- Task-correlated agent events (`task_id`, `event_id`), bounded in-process duplicate request suppression.
- Confirmation status comes from the server; disconnected sends do not optimistically approve a card. Pending confirmation requests are replayed when a peer adopts an active agent.
- `send_file_to_phone` is registered as an agent tool and passes the existing evaluator. It reads a bounded immutable snapshot of an ordinary file, rejects configured restricted paths, and asks the phone to approve the name, path, size and digest.
- At most 1 MiB per file, split into 12 KiB chunks. The phone assembles validated chunks, writes the file to its app documents directory, verifies its byte length and sends a task-scoped receipt. Only receipt completes delivery. The phone card opens the system save/share sheet.
- Pending transfers replay after peer adoption. Approval rejection and receipt failure do not report success.

## Limits

This is the existing paired phone-to-Mac route, not a new account/device Hub. No arbitrary multi-device orchestration, durable process-restart recovery or large-file resume is implemented. Task IDs and pending transfers live in memory. Receipt confirms app-local storage, not that the user exported the file through the share sheet. The digest is displayed for the approved immutable snapshot; the mobile receiver validates length rather than independently recomputing SHA-256.

## Verification

- Server suite (execution agent, timeout, peer, artifacts): 58 passed before the final extra roundtrip test.
- Artifact suite including real file search and peer-dispatch roundtrip with a simulated phone: 6 passed.
- Mobile artifact assembly, store, confirmation card, WebRTC suites: 111 passed.
- Mobile application TypeScript check passed.
- Physical iPhone Release build succeeded and was installed; the Mac relay was restarted with current source. See the acceptance evidence below.

## Physical acceptance

2026-11-11, approximately 14:10–14:14 Asia/Shanghai:

1. From the installed Jerry app on the physical paired iPhone, requested `~/Downloads/jerry-transfer-acceptance-20261111.txt` from the Mac. This was a dedicated non-sensitive fixture.
2. The agent initially asked a conversational confirmation. A follow-up requested actual tool execution; the phone then displayed the real approval card with path, 149-byte size and SHA-256.
3. Approved on the phone. The file card appeared, and the final response explicitly reported the phone storage receipt. The task finished successfully.
4. Opened the native iOS save/share sheet, which recognized a 149-byte text document. Attempting “Save to Files” coincided with iPhone Mirroring disconnecting because the phone was in use; an external Files export was not verified.
5. Independently copied the received app-container file through `devicectl`, compared it byte-for-byte with the Mac fixture, and verified equality. SHA-256: `a95f05f4f3069383a65ec57d6100671e90edaf442e8b89fdff8f635ba4580e8b`.

Physical phone initiation → Mac file lookup → interactive phone approval → app-local file delivery → receipt → final result passed. Rejection and reconnect replay have automated coverage; they were not repeated on the physical phone in this run. The native share sheet currently exposes the internal UUID-prefixed filename.
