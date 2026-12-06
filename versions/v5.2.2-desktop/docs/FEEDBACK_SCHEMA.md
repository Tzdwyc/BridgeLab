# Local board feedback (schema 1)

The existing table tools menu saves `BridgeLab-feedback-board-N.json` through the existing desktop/Android native file bridge or a browser download. It does not upload, send messages, or add telemetry. Existing GameRecord, session, analysis, match, backup, and history formats are unchanged.

## Bundle

`format` is `bridgelab.feedback`; `version` is `1`. A full bundle includes the canonical unmodified GameRecord (seed/custom setup, complete auction/play/claim action list, frozen bidding system and agreement version), export app version, and bounded decision-time reason records. Model weights are identified by the actual bid trace profile and SHA-256, never embedded in the bundle.

`visibility` specifies the available evidence:

- `local-full`: local practice or the current local match table, including an unfinished board.
- `lan-host-completed`: settled room record with the host's applied robot traces.
- `lan-completed`: settled, authenticated canonical room record received from an older host without on-demand traces; absent traces are explicitly missing.
- `lan-player-visible`: unfinished room snapshot containing only the viewer's hand and public information. There is no seed, complete deal, other robot observation, or full GameRecord.

The room's existing authenticated snapshot includes the optional `completedRecord` only when `isFinished(game)` is true. It is absent in the lobby and at every unfinished position. Before a player's full bundle is constructed, its canonical record is replayed and compared with the visible board, system/agreement, auction, play, settlement, score, and viewer hand. An unfinished record cannot be unlocked by a forged completion flag. This new field never enters an AI observation.

A player saving feedback after settlement sends one existing authenticated `poll` with `includeFeedback: true`. A supporting host returns the bounded host bundle in the top-level optional `completedFeedback` response field only after `isFinished(game)`. It never appears in normal polling or in the snapshot itself. The completed bundle is decoded and bound to both the returned and clicked public positions before saving; its original host app version, actual profile/SHA and applied robot traces are preserved. An older host can omit the field, in which case the canonical completed record retains explicit missing-trace coverage. Unfinished requests, even with the flag, reveal no host diagnostic record or hidden observation. The actual UTF-8 response envelope is limited to 240 KiB to fit the existing Android relay's 256 KiB reader. If needed, only the oldest diagnostic rows are omitted and coverage explicitly reports them missing; the canonical record remains intact, while the host-local export retains its larger cache. This does not add a transport method, native permission or network service.

## Decision provenance

A pending diagnostic captures the frozen system/agreement, executing app version, selected/loaded model identity, and the exact observation boundary before strategy execution. An applied reason record contains its action index, SHA-256 of the exact canonical action prefix, actual applied action, original observation, original SL bid trace (including penalty assessment when returned), and original PlayDecision when available. The trace's actual profile and verified weight SHA override a pre-load model snapshot. Model profile/SHA and encoded call identity are validated against the frozen known profile manifest.

The recorder runs only after existing authority epoch/revision checks accept the computation and the action has been applied. Canceled, stale, illegal, and merely proposed computations are absent. A robot continuation held behind a claim proposal is recorded only if that continuation is actually executed after the player rejects the claim. Restoring/replaying a save never generates retrospective reasons.

Local and reference-table traces occupy distinct lanes. Each exported reason must match the exact action prefix and applied choice of its own canonical record. Older actions, human actions, unavailable trace kinds, evicted rows, and finished player exports without host traces are represented as missing; there is no invented historical explanation. `coverage` lists captured and missing action indices, and records `not-captured` or `private-host-only` where applicable.

## Bounded storage and restoration

The optional feedback cache uses only `bridgelab.feedback.v1`: at most three board lanes, 400 reasons per board, and 1,800,000 serialized UTF-16 code units (at most 3,600,000 UTF-16 bytes for the value). Whole-cache persistence is coalesced for 300 ms; page hiding, page exit, and local export flush pending data. A crash before a flush can lose the latest diagnostics and the subsequent export marks them missing. Per-row size caching avoids serializing the entire history for every applied action.

The normal session save has priority. On QuotaExceededError it removes only the optional feedback cache, retries the original normal save once, and suspends feedback persistence for that page lifetime. Bounded in-memory feedback remains exportable. Non-quota storage errors do not remove any key. Feedback-cache read/write failures never repair, overwrite, or delete normal sessions, backups, analysis documents, or match archives.

`decodeFeedback` caps input at 2,000,000 characters before parsing, checks schema/version, replays full records, validates each prefix/observation/action/profile, rejects duplicate or inconsistent positions, and verifies coverage. Partial room imports are strictly sanitized and cannot restore a playable unknown deal. Validation does not modify any save or diagnostic history. A completed full feedback bundle can be opened through the analysis room's existing import control; it creates an independent analysis document and does not resume or overwrite the original game.

## Verification boundary

The independent feedback tests use the same previously transcribed 52-card user board and existing explicit diagnostic auction prefix. They verify provenance, profile identity, stale/cross-board rejection, restoration/old-save compatibility, bounded eviction, native/browser file handling, unfinished room privacy, authenticated completed-player replay, and normal-save quota priority. These functional reproduction checks do not measure playing strength. All AI decision and weight files remain byte-identical to the v3.6.1 baseline.
