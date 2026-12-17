# 19. Cycle cameras: pictures of every cycle, uploaded to GCS

**Status: APPROVED by the owner (2026-12-17). CM0 is built (0.18.0).** Reviewed by eight independent judges
(design, codebase facts, structure, implementation readiness, big picture, alternatives, clarity, style);
their findings are folded in. New decisions are **D17 to D33** (§5). Your answers of 2026-12-17 are in §12.
Questions Q43 to Q48 are all answered (§12) and move to [11-open-questions.md](11-open-questions.md) on approval.
Releases are **CM0 to CM3** in [15-execution-plan.md](15-execution-plan.md).

## 1. Goal

At the main moments of each cycle, take a picture from each of the 6 cameras, upload them to GCS, and when the
cycle ends tell the backend the file names. A fault in any of this loses pictures only. It must never stop,
slow or crash the controller.

## 2. Words used

| Word                   | Meaning                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Moment                 | One point in a cycle where pictures are taken: `detected`, `entering`, `positioned`, `weighed`, `exiting`, `exited` |
| Shot                   | One picture from one camera at one moment                                                                           |
| Spool                  | A folder on disk where shots wait until they are uploaded                                                           |
| Sidecar                | The second container, `wb-camera`, that does all of this                                                            |
| Ledger                 | The controller's event file `events.jsonl` (18 §7.6)                                                                |
| Arrival end / exit end | The end of the bridge the truck comes from / leaves by. It depends on the cycle side                                |

## 3. What was measured on the real cameras (2026-12-17, from wb1 and wb2)

All 12 cameras (6 per site) answer on RTSP port 554 from their own host, in 0 to 13 ms.

| Fact                                          | Result (both sites)                                                                                                                                                                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol                                      | RTSP only. No snapshot URL is known, so a frame is taken from the stream with `ffmpeg`                                                                                                                                                                  |
| Stream used (your choice)                     | `/live/ch0` for all 6. Tested: all 12 give 2688×1520 at 25 fps (HEVC; wb1 `camera-2` is H.264)                                                                                                                                                          |
| PNG size of a good frame                      | **5.6 to 7.8 MB** (3 grabs each of all 12 cameras)                                                                                                                                                                                                      |
| Time for one frame (new session, skip frames) | 2.4 to 2.7 s. 6 cameras in parallel: about 3 to 5 s in total                                                                                                                                                                                            |
| **First frame is often incomplete**           | About 1 grab in 3 gives a nearly empty frame: 2 to 13 KB at 720×576, and 70 to 210 KB at 2688×1520 (about 3% of a good frame). Skipping the first 8 frames gave a full frame every time (12 of 12 at 720×576, 36 of 36 at 2688×1520), at the same speed |
| Third video session                           | Allowed, up to 100 sessions (your answer)                                                                                                                                                                                                               |

Other facts: both hosts have `ffmpeg` on the **host**, but the controller image does not (`node:24-bookworm-slim`
plus `alsa-utils`). Both hosts have 6 CPU cores and about 7.6 GB RAM. Free disk: wb1 52 GB (77% used), wb2 169 GB.
The ANPR project already records one camera per site to GCS bucket `tmsvideo`.

**Volume, from your numbers.** 18 shots × about 6 MB is about **110 MB per truck**. At 500 trucks a day that is
about **55 GB a day per site**, about **1.6 TB a month per site**, and about 3.3 TB a month for both. The uplink
(many Gb/s, your answer) is not the limit. Disk in the bucket and its cost are (Q43).

## 4. Rules

| Rule | Behaviour                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------- |
| CR1  | The controller never waits on, calls, or depends on the sidecar. The only link is the ledger it already writes |
| CR2  | A camera, upload or backend failure loses pictures only. It never changes a cycle                              |
| CR3  | One `config.json`. The sidecar reads no env vars. The `cameras` key is its own (D20)                           |
| CR4  | No secret in git, docs, tests, or logs. Camera URLs are masked in every log line                               |
| CR5  | `src/camera/**` imports nothing from the controller layers. ESLint enforces it, like `src/checker/**`          |
| CR6  | Default off. TDD. Strict TypeScript. KISS: files on disk are the state (D21)                                   |

## 5. Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Changes                                                                                                                                               | Status                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| D17 | A second container `wb-camera`, same image tag and release, command `node dist/camera.js`, in `deploy/docker-compose.yml`                                                                                                                                                                                                                                                                                                                                                                                                                       | Isolation is a process, not a thread. Auto-update ships both together                                                                                 | Approved                                                              |
| D18 | The hand-off is a new ledger event `cycle_phase` `{cycleId, phase, side, backendId, lateOf?}`. No HTTP, no socket                                                                                                                                                                                                                                                                                                                                                                                                                               | Needs `ledger.enabled`. A lost event means missing pictures, which is accepted (CR2)                                                                  | Approved                                                              |
| D19 | Phases and where they come from: `detected` = `cycle_started`; `entering` = entry boom opened; `positioned` = pad stable; `weighed` = kiosk pass (outcome pass only); `exiting` = exit boom opened; `exited` = pad clear                                                                                                                                                                                                                                                                                                                        | Four are new emits in the coordinator and workflow (§6)                                                                                               | Approved                                                              |
| D20 | The controller schema accepts `cameras: z.unknown().optional()`. The sidecar validates its own key in `src/camera/schema.ts`, reading only that key of `config.json`                                                                                                                                                                                                                                                                                                                                                                            | An old image still crash-loops on the new key, so CM0 ships first. After CM0 a bad `cameras` block can never stop the controller                      | Approved                                                              |
| D21 | Files are the state. A shot waiting to upload is a file in `spool/<cycle>/`. **As soon as it is uploaded the picture is deleted** and an empty file of the same name is kept in `uploaded/` as the record for the POST. A `cycle.json` header and `ended`, `posting` and `posted` markers close it. No manifest to parse or repair                                                                                                                                                                                                              | Removes manifest corruption and the two-sources-of-truth risk. The spool only holds pictures not yet uploaded, so it stays small (your answer to Q45) | Approved                                                              |
| D22 | Capture is `ffmpeg` over RTSP/TCP on `/live/ch0`, skip the first 8 frames, keep one full-size frame as PNG (no scaling, for data labelling later), and reject a frame under 1 MB. 6 cameras in parallel, 10 s hard stop each                                                                                                                                                                                                                                                                                                                    | `ffmpeg` must be in the sidecar (D23)                                                                                                                 | Decided (your answer) for stream, PNG and size. Approved for the rest |
| D23 | `ffmpeg` is added to the image. Measure the size increase in CM1. If large, build a second image for the sidecar                                                                                                                                                                                                                                                                                                                                                                                                                                | Release script and CI would change in that case                                                                                                       | Approved                                                              |
| D24 | Upload to GCS by hand-written REST and a service-account JWT using `node:crypto` and `fetch`, behind an `ObjectStore` port. No `@google-cloud/storage`                                                                                                                                                                                                                                                                                                                                                                                          | About 150 lines. Avoids about 100 packages and `GOOGLE_APPLICATION_CREDENTIALS`                                                                       | Approved                                                              |
| D25 | Upload is **create-only** (`ifGenerationMatch=0`). A repeat of an existing object counts as done                                                                                                                                                                                                                                                                                                                                                                                                                                                | The sidecar never replaces a picture. The key you gave can read and write, so the bucket itself cannot enforce this (Q47)                             | Approved                                                              |
| D26 | The backend POST is sent **at most once** per cycle, after the cycle ends (your answer: `add-images` is not safe to call twice). It lists only uploaded objects. A `posting` marker is written **before** the call. After a crash with `posting` and no `posted`, the cycle is `uncertain`: not sent again, listed in `status.json` for a person to check. Retry only when the call certainly did not arrive (connection refused, DNS failure, 502/503/504). A timeout after sending is `uncertain`. 4xx is `rejected`. No `backendId`: no POST | Pictures are never lost, but a backend list may be missing after a crash                                                                              | Decided (your answer) for once-only. Approved for the retry rules     |
| D27 | Cycle end = `exited`, or `cycle_completed` / `cycle_aborted` plus a 60 s grace, or a 30 min limit, whichever is first                                                                                                                                                                                                                                                                                                                                                                                                                           | Queue mode ends the cycle at the pass, so `cycle_completed` alone is too early                                                                        | Approved                                                              |
| D28 | The sidecar reports problems by a `status.json` file and by logs. `wb-controller status` shows them. No WhatsApp alert in CM1 to CM3                                                                                                                                                                                                                                                                                                                                                                                                            | The watchman stays in the controller. Alerts can be added later                                                                                       | Approved                                                              |
| D29 | The spool is on its **own** volume (`camera`), not the controller's `data` volume, with a size cap (15 GB) and an age cap (72 h)                                                                                                                                                                                                                                                                                                                                                                                                                | A full spool can never block the ledger. 15 GB is about 140 cycles, so 5 to 6 hours of trucks if the upload stops (Q45)                               | Approved                                                              |
| D30 | Release order CM0 (controller emits phases, tolerant key) → CM1 (capture to spool only) → CM2 (upload) → CM3 (backend POST). CM2 waits for Q47, CM3 for Q46                                                                                                                                                                                                                                                                                                                                                                                     | Each default off                                                                                                                                      | Approved                                                              |
| D31 | Names are fixed: folder `vehicle-cycles` and the moment `weighed` (your answer: fix the spelling). The camera **IP** is in the file name instead of a camera name (your answer)                                                                                                                                                                                                                                                                                                                                                                 | The old spellings `vechicle-cycles` and `weighted` are not used anywhere: not in code, the ledger or the bucket                                       | Decided (your answer)                                                 |
| D32 | `seq` is a plain counter per cycle, 1 to 18                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Two cycles for the same `backendId` on one day (tare, then gross) share a folder, so the Unix time in the name keeps them apart                       | Approved                                                              |
| D33 | A cycle with no `backendId` gets no pictures and no POST (your answer: ANPR will always send one)                                                                                                                                                                                                                                                                                                                                                                                                                                               | Replaces the `unknown-<cycleId>` folder. A late-pass cycle is joined to its cycle by `lateOf`                                                         | Approved                                                              |

## 6. Architecture

```
 controller container                         wb-camera container
 ┌────────────────────────┐   events.jsonl    ┌─────────────────────────────────────┐
 │ coordinator / workflow │ ── cycle_phase ─► │ EventTail ─► reconcile loop          │
 │ ledger writer          │   (read-only)     │   capture (ffmpeg ×6) ─► spool/      │
 └────────────────────────┘                   │   upload (GCS)        ─► uploaded/   │
                                              │   post (backend)      ─► posted      │
                                              └─────────────────────────────────────┘
```

- **Read-only link.** The ledger directory is mounted read-only. The sidecar keeps its own cursor in its
  own volume. If the sidecar is down, the controller does not notice.
- **One reconcile loop.** Events create or update cycle folders. A single loop then advances every folder:
  capture, upload, post, clean up. A restart is the normal path: it just runs the loop again. This covers
  crash and update at any step.
- **Ports** (each returns a result and never throws, as in 04 §3): `EventSource`, `Camera`, `ObjectStore`,
  `BackendPort`, `Clock`, `Files`. The file system and `ffmpeg` calls are the only real I/O; all are faked in tests.
- **Tail contract.** At-least-once. The cursor is the file inode plus a byte offset, advanced only after the
  cycle folder is written. Only complete lines (ending in `\n`) are read. A rotated file is finished before
  the new one. Events older than 2 minutes at first start are ignored, so a restart never photographs an
  empty bridge. Repeats of `(cycleId, phase)` are ignored, using the files as memory.
- **Where the controller must change (CM0), from the code:**
  - `entering`, `positioned`, `exiting` are logged today but **not** in the ledger. `LEDGER_EVENTS` gains `cycle_phase`.
  - `entering` and `exiting` are logged after the whole boom pulse (about 2 s), not at its start.
  - `positioned` is not logged when the cycle is forced, and not at all in an exit-only cycle.
  - `exited` (`platform_clear`) is logged only in classic mode. In queue mode, which both sites use, the cycle ends
    at the pass and the pad is tracked elsewhere (`Leaving`). CM0 must add the emit at the moment the pad is seen clear.
  - A late pass creates a new `cycleId` with no `backendId`. It must carry `lateOf` so the sidecar joins it to its cycle.
  - `backendId` is set once from the ANPR record and never changes (first one wins), so it is read from the cycle when each phase is emitted.

## 7. Which cameras, when

Names follow your drawing. The ANPR config ids are the same at both sites. All IPs are `172.19.22.x`.
**The mapping is confirmed by you.** The short names are only used in the config; the files carry the IP (§8).

| Short name | Your drawing              | ANPR id                         | wb1 IP | wb2 IP | Stream                |
| ---------- | ------------------------- | ------------------------------- | ------ | ------ | --------------------- |
| `lf-l`     | Left camera facing left   | `default-camera`                | .2     | .17    | `/live/ch0` 2688×1520 |
| `lf-r`     | Left camera facing right  | `default-camera-watching-right` | .3     | .19    | `/live/ch0` 2688×1520 |
| `top1`     | Top camera 1              | `top`                           | .4     | .12    | `/live/ch0` 2688×1520 |
| `top2`     | Top camera 2              | `top-2`                         | .8     | .13    | `/live/ch0` 2688×1520 |
| `rt-l`     | Right camera facing left  | `right-camera-watching-left`    | .6     | .15    | `/live/ch0` 2688×1520 |
| `rt-r`     | Right camera facing right | `camera-2`                      | .5     | .16    | `/live/ch0` 2688×1520 |

| Moment       | Cameras                                     | Note                                                                                                                            |
| ------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `detected`   | the 2 at the arrival end                    | Arrives about 2.5 to 5 s after the event (capture time)                                                                         |
| `entering`   | the 2 at the arrival end                    |                                                                                                                                 |
| `positioned` | all 4 side cameras                          | The file name says `positioned`                                                                                                 |
| `top`        | `top1`, `top2`                              | Taken together with `positioned`. This is a **label** for the top cameras, not a separate moment (the first draft had it twice) |
| `weighed`    | `top1`, `top2` and the 2 at the arrival end | The kiosk reported a pass                                                                                                       |
| `exiting`    | the 2 at the exit end                       |                                                                                                                                 |
| `exited`     | the 2 at the exit end                       |                                                                                                                                 |

That is 18 shots for a full cycle: 2 + 2 + 4 + 2 + 4 + 2 + 2. All 6 cameras are used. The shots are the main
driver of storage (Q44).

## 8. Names and order

`gs://linqhaul-production/vehicle-cycles/{yyyy}/{mm}/{dd}/{backendId}/{seq}-{event}-{ip}-{unix}.png`
(for example `…/2026/12/17/12345/7-weighed-172.19.22.4-1781700000.png`)

- `{yyyy}/{mm}/{dd}` is the **calendar date** in the config time zone of the first shot of the cycle
  (a cycle over midnight keeps its first date). It is not the 06:00 site day.
- `seq` counts the shots of one cycle: 1 to 18. It gives the order. The IP says which camera.
- `unix` is the capture time. The time of the event is kept in the spool file name, so a picture taken late can be seen.
- `backendId` is cleaned to letters, digits, `-` and `_` before use (never a path separator).
- The spelling is fixed to `vehicle-cycles` and `weighed` (D31). The full names go to the backend in the POST, so it
  follows whatever is uploaded. If the backend already expects the old spelling, tell me before CM2.
- Upload never replaces an object (D25).

## 9. Config (all optional, `cameras` key)

| Key                                         | Default       | Rule                                                                                                                                                                             |
| ------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cameras.enabled`                           | `false`       | Missing key or `false`: the sidecar exits 0 and stays stopped                                                                                                                    |
| `cameras.cameras.<name>.url`                | none          | RTSP URL (`…/live/ch0`), may carry the password. Masked in every log. The IP in the file name comes from it                                                                      |
| `cameras.engine`                            | `auto`        | `auto`: GStreamer hardware decode first, `ffmpeg` if that gives no picture. Or `gst`, or `ffmpeg` only (D34). The moment-to-camera map is fixed in code (D35), not in the config |
| `cameras.gcs.bucket`, `.prefix`, `.keyFile` | none          | `keyFile` is a path inside the container (D39), mode 600 on the host, not the key itself                                                                                         |
| `cameras.backend.url`, `.token`             | none          | The token lives only here                                                                                                                                                        |
| `cameras.skipFrames`                        | 8             | Frames dropped before the kept one                                                                                                                                               |
| `cameras.captureTimeoutMs`                  | 10000         | Hard stop per camera                                                                                                                                                             |
| `cameras.minFrameBytes`                     | 1000000       | Below 1 MB a frame counts as incomplete (incomplete ones measured 70 to 210 KB; good ones 5.6 MB or more). A dark night frame might be smaller: measured in CM1                  |
| `cameras.spoolMaxMb`                        | 15360         | Cap of the spool volume (15 GB)                                                                                                                                                  |
| `cameras.spoolMaxHours`                     | 72            | Age cap for unposted cycles                                                                                                                                                      |
| `cameras.timeZone`                          | `Asia/Muscat` | Time zone of the calendar date in the object name (D39)                                                                                                                          |
| `cameras.uploadConcurrency`                 | 4             | Parallel uploads                                                                                                                                                                 |

Rollout: image first (CM0), then add the key. Rollback: remove the key, restart, then revert the image.
`checkconfig` shows the `cameras` errors. Changing the key needs a restart of `wb-camera` (D20).

## 10. Edge cases

`CM-P` positive, `CM-N` negative. "Test" means a named failing test first.

### Positive

| ID     | Situation                                                      | Expected                                                                  |
| ------ | -------------------------------------------------------------- | ------------------------------------------------------------------------- |
| CM-P1  | Normal cycle, arrival from the left                            | 6 moments, correct cameras, one POST, spool deleted                       |
| CM-P2  | Normal cycle, arrival from the right                           | Camera choice mirrored                                                    |
| CM-P3  | Two trucks close together                                      | Separate folders. Truck A's `exited` is still taken while B is `detected` |
| CM-P4  | Sidecar restarts after any step (capture, upload, before post) | Resumes from the files. No shot repeated, no seq reused, at most one POST |
| CM-P5  | The same object is uploaded again after a crash                | "Already exists" counts as done (create-only)                             |
| CM-P6  | Re-weigh: two `weighed` moments in one cycle                   | `seq` continues. Nothing overwritten                                      |
| CM-P7  | A late-pass (exit-only) cycle                                  | Joined to its cycle with `lateOf`. Only moments that happen are taken     |
| CM-P8  | Fewer than 6 cameras in the config                             | The rest work. One POST                                                   |
| CM-P9  | No `cameras` key, or `enabled:false`                           | Sidecar exits 0. Controller unchanged                                     |
| CM-P10 | Ledger rotates while the sidecar reads                         | No event lost, none read twice                                            |
| CM-P11 | Sidecar started before the controller made `events.jsonl`      | Waits. Does not exit                                                      |
| CM-P12 | Controller down, sidecar up                                    | Idle. Finishes what is already queued                                     |

### Negative

| ID     | Situation                                                                                                    | Expected                                                                                                                                          | Level              |
| ------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| CM-N1  | One camera down, slow, or refused                                                                            | That shot is skipped and logged. The others continue                                                                                              | handled            |
| CM-N2  | All cameras down for several cycles                                                                          | No upload, `status.json` says so. No alert in CM1 to CM3                                                                                          | risk (D28)         |
| CM-N3  | A frame is incomplete (under 1 MB), HTML, empty, or all one colour                                           | Rejected, one retry, then a miss                                                                                                                  | handled            |
| CM-N4  | A camera hangs after connecting                                                                              | Killed at the hard stop, no zombie `ffmpeg`                                                                                                       | handled            |
| CM-N5  | Same picture many times (frozen stream)                                                                      | Identical hashes in a row are flagged as a miss                                                                                                   | handled            |
| CM-N6  | A camera refuses a session (the limit is 100, so this means a fault)                                         | That shot is a miss and is logged                                                                                                                 | handled            |
| CM-N7  | GCS 5xx, timeout, DNS                                                                                        | Retry with a capped backoff. Files stay on disk                                                                                                   | handled            |
| CM-N8  | GCS 401 or 403 (key revoked, wrong role)                                                                     | Long backoff, no hot loop, `status.json` says so                                                                                                  | handled            |
| CM-N9  | Backend refused the connection, DNS failed, or answered 502/503/504                                          | The call certainly did not count: retry with backoff. Never after a timeout (CM-N11)                                                              | handled            |
| CM-N10 | Backend 4xx                                                                                                  | Marked `rejected` and kept, no retry loop                                                                                                         | handled            |
| CM-N11 | The call may have arrived but we do not know: a timeout after sending, or a crash after the `posting` marker | Marked `uncertain`. Not sent again (the endpoint is not safe twice). Shown in `status.json` for a person to check. The pictures are in the bucket | handled (D26)      |
| CM-N12 | No `backendId` (ANPR must always send it, your answer to Q48)                                                | The cycle gets **no pictures and no POST**. The sidecar logs `camera_skipped no_backend_id` with the cycle id. No `unknown-` folder               | handled (D33)      |
| CM-N13 | The `backendId` is empty at the start and filled later                                                       | The folder uses the id at the first shot. The POST uses the id at the end. Both are in `cycle.json`                                               | handled            |
| CM-N14 | Cycle aborted                                                                                                | Pictures that exist are still uploaded and posted                                                                                                 | decision (default) |
| CM-N15 | Kiosk refuses the weighment                                                                                  | No `weighed` shot (only a pass takes it)                                                                                                          | handled            |
| CM-N16 | Spool over the cap (15 GB) or the disk is full                                                               | Stop new captures. Delete oldest already-posted first, then oldest unposted. Status says so. The controller volume is separate                    | handled            |
| CM-N17 | Spool folder not writable                                                                                    | Capture disabled, logged                                                                                                                          | handled            |
| CM-N18 | Power cut mid-write                                                                                          | Files written to a temp name, then renamed. Leftover temp files are deleted at start                                                              | handled            |
| CM-N19 | Clock jumps or is wrong at boot                                                                              | `seq` orders shots. A clock before 2024 stops capture and says so                                                                                 | handled            |
| CM-N20 | Sidecar crashes mid-cycle                                                                                    | That cycle has fewer or no pictures. Controller unaffected                                                                                        | handled            |
| CM-N21 | Sidecar out of memory                                                                                        | Frames go to disk, not kept in memory. The container memory cap is the backstop                                                                   | handled            |
| CM-N22 | Sidecar restart loop                                                                                         | Capped restart. A bad `cameras` block only affects the sidecar (D20)                                                                              | handled            |
| CM-N23 | Old image and new `cameras` key                                                                              | The old strict schema crashes the controller. Hence CM0 first, then the key                                                                       | risk               |
| CM-N24 | A ledger event is lost (the writer drops the oldest above 1000, or while the disk fails)                     | A moment is missing and the sidecar cannot tell (the drop count is only inside the controller). Documented, accepted (CR2)                        | risk               |
| CM-N25 | Replay: restart reads old events                                                                             | Events older than 2 minutes at first start are skipped                                                                                            | handled            |
| CM-N26 | A phase is missing or out of order                                                                           | Take what arrives. Never wait for a missing phase. The end rule (D27) closes the cycle                                                            | handled            |
| CM-N27 | A cycle never ends                                                                                           | Closed after 30 minutes                                                                                                                           | handled            |
| CM-N28 | A shot is taken long after the event (slow cameras)                                                          | Dropped if older than 15 s. The truck has moved                                                                                                   | handled            |
| CM-N29 | A burst of cycles                                                                                            | Bounded: 6 captures at a time, 4 uploads at a time                                                                                                | handled            |
| CM-N30 | A strange `backendId` (slash, dots, spaces)                                                                  | Cleaned before use as a folder or object name                                                                                                     | handled            |
| CM-N31 | Cleanup runs while an upload is open                                                                         | Never delete a cycle that is not `posted`, `rejected` or `uncertain`                                                                              | handled            |
| CM-N32 | A busy hour: 20 trucks an hour, 110 MB each, while the upload is slow                                        | The spool grows to its cap, then new captures stop (CM-N16). Nothing else is affected                                                             | handled            |
| CM-N33 | Too many files for one POST                                                                                  | A cycle has at most 18 files, so one POST. More than 50 is refused as a bug                                                                       | handled            |
| CM-N34 | Update restarts the sidecar mid-upload                                                                       | Same as CM-P4                                                                                                                                     | handled            |
| CM-N35 | Camera password appears in an error or log                                                                   | Masked before logging. Tested                                                                                                                     | handled            |
| CM-N36 | Ledger not enabled, or `cameras` without `ledger`                                                            | The sidecar refuses to start, and says why in its log                                                                                             | handled            |
| CM-N37 | Bucket grows without limit (about 1.6 TB a month per site)                                                   | The sidecar never deletes from the bucket. A lifecycle rule is the bucket owner's (Q43)                                                           | risk               |
| CM-N38 | A real night frame is smaller than 1 MB and is rejected as incomplete                                        | One retry, then a miss. Measured at night in CM1 to set the limit. The limit is a config key                                                      | open               |

### CM1 as built (decisions made while building, 2026-12-17)

| Id  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D34 | You asked for the Jetson pipeline (`rtspsrc ! … nvv4l2decoder ! nvvidconv ! … videorate 1 fps ! multifilesink`) first and `ffmpeg` as the fallback. `pngenc` replaces `jpegenc` (PNG is required, D22). `decodebin` replaces the fixed `depay ! parse` chain, so H.264 and HEVC cameras both work. `engine: auto` tries GStreamer per shot and falls back to `ffmpeg` for that shot. The GStreamer process is stopped once the file is stable and at least `minFrameBytes`.                                                                                                                                                                      |
| D35 | `cameras.map` is dropped. The moment-to-camera map is fixed in `src/camera/shots.ts` (§7). `cameras.cameras` is keyed by the short names and a missing camera is skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| D36 | The sidecar is a compose override, `docker-compose.camera.yml`. The wrapper adds it only when `config.json` has a `"cameras"` key and the host has the `nvidia` Docker runtime. Removing the key and restarting removes the sidecar (`--remove-orphans`), so an image rollback no longer meets a `camera.js` that the old image does not have.                                                                                                                                                                                                                                                                                                   |
| D37 | **Camera watch (asked 2026-12-17).** The sidecar probes each camera every 30 s with the RTSP greeting (`OPTIONS`, no password, no picture). A camera silent for 60 s raises one WhatsApp message (same gateway, template and numbers as the controller watchman's `watchman.whatsapp`, read from the same `config.json`), with a reminder every 30 min and a `FIXED` message after 30 s of good answers. Several cameras that fail together are one message. A camera that answers but gave no picture 3 times in a row is raised as `no_picture`. At most 20 messages an hour. No WhatsApp block: logs and `status.json` only.                  |
| D38 | **A failed camera never stops the others.** While the watch says a camera is down no picture is tried from it (`shot_missed`, reason `camera_down`), so the 10 s wait is not spent on it. The other cameras are taken as usual and the cycle is posted with the pictures it has. The watch runs beside the capture loop and never blocks it. `status.json` lists `problems`.                                                                                                                                                                                                                                                                     |
| D39 | **CM2 as built.** `cameras.gcs` is `{bucket, keyFile, prefix}`. `keyFile` is a path **inside the container**: the key lives in the sidecar's own volume at `/app/camera/gcs-key.json` (mode 600, copied in with `docker cp`, never in git). It is not in `config/`, which is root-owned on the hosts, and it survives updates. `prefix` defaults to `vehicle-cycles`. `cameras.timeZone` (default `Asia/Muscat`) sets the calendar date in the object name. `cameras.uploadConcurrency` is 4. A key file that cannot be read stops only the upload (`upload_off` in the log); pictures still go to the spool.                                    |
| D40 | Upload scans the spool every second and sends any finished `N-event-ip-unix.png` (never a `.part`), oldest cycle and lowest `seq` first, without waiting for the cycle to end. Result of one `put`: created or "already there" (412) = done; 5xx, 408, 429, a slow or absent network, a broken token server = **retry** with a wait of 5 s doubling to 5 min, **no new upload is started** while it waits; 401 gets one new token, then any other 4xx or a refused token or a key that cannot sign = **auth**, a 15 min wait, shown in `status.json` (`upload.problem`). One success clears the waits. Token is kept until 5 min before it ends. |
| D41 | The spool folder of a cycle is not removed by CM2. With nothing left to upload it holds only `cycle.json`, `ended` and the empty records in `uploaded/`; the 72 h age cap clears it. CM3 (the POST) is what closes and deletes a cycle.                                                                                                                                                                                                                                                                                                                                                                                                          |

**Checked live (2026-12-17, 0.20.0).** wb1: a real cycle gave 18 of 18 shots (about 120 MB, `ended` written at `exited`), with no camera down. After the key and `cameras.gcs` were added, wb1 and wb2 uploaded their backlog (28 and 36 pictures) with no failure, then went to 0 pending. Sidecar RAM peaked at about 220 MB with 4 uploads open, CPU under 1%. The camera watch probe reads a live camera as up and a dead address as down.

**Measured on wb1 (6 cameras in parallel, `/live/ch0`)**: GStreamer hardware decode took 3 to 5 s wall and about 12.7 s CPU;
`ffmpeg` took about 3.8 s wall and about 10.7 s CPU. The hardware decoder gives **no gain**: PNG encoding of a 2688×1520 frame
and the RTSP set-up dominate. **Image size (D23):** the `apt` layer grew from about 30 MB to 590 MB (`ffmpeg` and the GStreamer plugins), so the image is about 1.2 GB on disk. That is one layer, pulled once; later releases reuse it. One image is kept, a second image was not worth the release changes.
GStreamer is still first, as asked. If a later measurement shows no use, set `engine: ffmpeg`.

## 11. Releases

| Rel | Version | Name                                                           | Default change                             | Flag              |
| --- | ------- | -------------------------------------------------------------- | ------------------------------------------ | ----------------- |
| CM0 | 0.18.0  | Controller emits `cycle_phase`, accepts `cameras` (D18 to D20) | none. Writes more lines to the ledger only | none              |
| CM1 | 0.19.0  | Sidecar captures to the spool, no upload                       | none: needs `cameras.enabled`              | `cameras.enabled` |
| CM2 | 0.20.0  | Upload to GCS                                                  | none                                       | `cameras.gcs`     |
| CM3 | 0.21.0  | Post to the backend                                            | none                                       | `cameras.backend` |

| Rel | Code                                                                                                | Tests first                                                                                                                                                                  | Done when                                                                                            | Rollback                  |
| --- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------- |
| CM0 | `cycle_phase` at 6 code points, `LEDGER_EVENTS`, `maskSecrets` names, controller `cameras: unknown` | each phase emitted once with `side` and `backendId`; forced, exit-only and late-pass cases; queue-mode `exited`; a full ledger does not block; an old reader skips the event | 18 §7.6 doc updated; both hosts show `cycle_phase` lines in a live cycle                             | revert the image          |
| CM1 | `src/camera/**`, `camera.ts`, compose service, eslint layer, `ffmpeg`                               | tail cursor and rotation; skip-frames; frame under 1 MB rejected; cycle folder rules; masked URLs; spool caps; names with IP                                                 | One real cycle on wb1 gives 18 shots you can look at. CPU, RAM and image size measured on the Jetson | remove `cameras`, restart |
| CM2 | `ObjectStore`, JWT, retry                                                                           | RS256 test key made in the test; create-only; 401 long backoff; resume of unfinished shots                                                                                   | Objects visible in the bucket under the right path                                                   | remove `cameras.gcs`      |
| CM3 | `BackendPort`, post                                                                                 | at most once; `posting` marker before the call; 4xx parked; connection failure retried; timeout `uncertain`; no id; crash after marker                                       | Backend shows the images for one real cycle                                                          | remove `cameras.backend`  |

Tests use a fake `Camera`, fake `ObjectStore`, fake `BackendPort`, fake clock and real temp folders.

## 12. Your answers and what is still open

### Answered (2026-12-17)

| Topic               | Your answer                                                                 | Where it lands |
| ------------------- | --------------------------------------------------------------------------- | -------------- |
| Stream and format   | Use `/live/ch0` for all 6. PNG is required, because of data labelling later | D22, §3        |
| Camera mapping      | My reading of the drawing is correct                                        | §7             |
| `add-images`        | Not safe twice. Call once per cycle, after the cycle ends                   | D26            |
| Volume and uplink   | 500 trucks a day per site. Upload is very fast                              | §3, D29        |
| Third video session | Allowed, up to 100                                                          | §3, CM-N6      |
| Bucket access       | The key can read and write                                                  | D25, Q47       |
| File name           | Add the camera IP instead of the camera name                                | §8, D31        |
| Spelling            | Fix it                                                                      | D31            |

### Still open (each has a default)

| #   | Question                                                                                                                                               | Default  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Q43 | Answered: leave it for now. The sidecar never deletes from the bucket                                                                                  | none     |
| Q44 | Answered: keep every moment, 18 shots per truck                                                                                                        | §7       |
| Q45 | Answered: pictures are deleted from the host after each upload, so the spool does not grow. The 15 GB cap stays as a safety limit for an upload outage | D21, D29 |
| Q46 | Answered: 2xx is success, 4xx is rejected                                                                                                              | D26      |
| Q47 | Answered: use the key you gave (read and write), mode 600, never logged                                                                                | D25      |
| Q48 | Answered: not acceptable. ANPR will always send a `backendId`. A cycle without one gets no pictures                                                    | D33      |

The backend token was pasted in a chat. Rotate it before go-live.

## 13. What the judges changed

- **Kept:** the separate container and the ledger link (all judges agreed it protects the controller).
- **Changed:** the manifest became files-on-disk (D21); the tolerant controller key (D20); the spool on its own
  volume (D29); create-only upload (D25); cycle end is not `cycle_completed` (D27); no `top` moment (§7); a status
  file instead of an impossible watchman link (D28).
- **Added from measuring:** skip-frames and incomplete-frame rejection (§3, D22), `ffmpeg` in the image (D23),
  full-size PNG volume (§3, Q43).
- **Deferred (YAGNI):** persistent RTSP sessions or a ring buffer (better freshness for `detected` and `entering`,
  but constant decoding of 2688×1520 streams: decide after CM1 measures it. The cameras allow 100 sessions, so it is
  possible), WhatsApp alerts from the sidecar, signed-URL upload through the backend (needs a backend change).
