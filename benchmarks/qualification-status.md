# Dynamic reference qualification, 2026-11-13

For the current migration and execution summary, see [CURRENT-STATUS.zh.md](CURRENT-STATUS.zh.md). Entries below retain their historical test counts and environment observations.

The first-batch dynamic references are **not frozen**. No formal A/B/C run has started. The unchanged case list remains in `holdout.lock.json`; replacing a case would require a documented pre-run amendment.

## Left-to-right Neutomni exploration, 2026-11-15

The current red entry screen shows scissors on the left and arrows on the right. A left-to-right drag without the recorded CloudFront host mapping failed to reveal the first screen on desktop and touch at `captures/qualification/2026-11-15T13-12-22-105Z/`; both devices logged a CloudFront DNS failure and page error. With the previously documented host mapping, a one-repeat exploratory drag revealed the first screen on both devices at `captures/qualification/2026-11-15T13-14-09-596Z/` (end-frame red fractions 0.184 and 0.236). That attempt exposed an evaluation-tool defect: percentage signs in intermediate capture labels violated the trace filename rule, so its evidence export failed. The collector now uses filename-safe labels.

A further one-repeat mapped drag at `captures/qualification/2026-11-15T13-15-45-200Z/` still left desktop on the red screen (fraction 0.998), while touch revealed the first screen (0.236). The desktop evidence exported; touch export exposed another tool defect because a trusted browser `pointercancel` was not recorded as a pointer release. The reference input recorder now preserves this cancellation as a release, with an explicit `cancelled` flag and a real-browser regression test.

The next mapped one-repeat exploration at `captures/qualification/2026-11-15T13-17-40-368Z/` exported linked screenshot, recording, trace and observation files on both devices. Both end frames show the first screen (red fractions 0.184 and 0.236), but the browser aborted a media range request and the asset collector excluded partial responses for `Scene-2 (1) (1).mp4`. A direct HEAD request to the same original URL returned HTTP 200 with `Content-Length: 46887246`; the full file has not been downloaded, audited or frozen. These explorations demonstrate an observable gesture path, not the locked automatic entry. Reveal success varied across repeats, both media collections remain incomplete, and no three-repeat stable reference or reviewed transition markers exist. Neutomni remains unqualified; the case and acceptance rules are unchanged.

## Recording integrity follow-up, 2026-11-15

An isolation audit found that the current Landlock capsule can read `/proc/1/cmdline`, although `/proc/1/environ` is denied. Removing `/proc` from its read-only paths prevents Chromium from starting because it needs `/proc/self/maps`, CPU information, and other process data. The attempted restriction was reverted. Filesystem and browser-profile isolation tests still pass, but process metadata is not completely isolated on this host. Formal independent runs need a process-isolated host or an independently verified way to prevent cross-run information exposure; the existing model-network and dynamic-reference gates also remain unmet.

The dynamic freeze gate now uses `ffprobe` to verify that each hashed WebM/MP4 contains decodable video frames at the locked desktop or touch dimensions and that the video duration covers the recording-linked transition markers. A file with only a WebM header, a wrong-sized stream, or a marker beyond the recording is rejected. The real Pixel Melbourne recordings inspected for this change report 1440 x 900 and 390 x 844 VP8 streams with durations of 11.56 and 14.24 seconds. This strengthens evidence validation; it does not qualify either reference or prove animation continuity without full-video review.

The benchmark suite passes 64/64 tests, the repository suite passes 19/19, the frozen skill packages match their sources, and `git diff --check` passes. `node benchmarks/verify.mjs` remains in `preparation` with 12 locked cases, 40 planned runs, both first-batch dynamic references unfrozen, and **0/40** formal runs. The local review page responds at `http://127.0.0.1:8765/`. The independent Codex CLI reports `Not logged in`, while a direct connection to `api.openai.com` times out; controlled model access remains unverified. The case list, acceptance thresholds, v0.3 skill, and remote branch were not changed.

The complete three-repeat qualification set is `captures/qualification/2026-11-13T07-57-59-559Z/`. Each repeat used a fresh browser context at 1440 x 900 desktop or 390 x 844 touch, DPR 1, with screenshots, video, observed layout, and browser diagnostics. These captures are eligibility evidence, not a permitted implementation input package.

| Case | Desktop repeats | Touch repeats | Qualification result |
|---|---|---|---|
| Neutomni entry and first screen | End-frame red fraction 0.998, 0.880, 0.998 | 0.962, 0.996, 0.962 | Failed: the intro still covers most of the viewport after 9 seconds in all six captures. |
| Pixel Melbourne menu and Directors | Menu unavailable in 3/3 | Menu unavailable in 3/3 | Failed: the required interaction could not be captured. Each repeat logged two page errors and 11 resource failures. |

Neutomni desktop repeat 2 was originally recorded as `captured-unreviewed`, although its stored visual measurement is 0.880. Under the current qualification rule (red fraction greater than 0.5), it fails. The [end frame](captures/qualification/2026-11-13T07-57-59-559Z/neutomni/desktop/repeat-2/end.png) visibly retains the red entry screen. This report resolves the recorded status inconsistency without altering the original evidence.

An additional Pixel Melbourne attempt at `captures/qualification/2026-11-13T08-01-43-355Z/` reached the menu on desktop, but the Directors interaction failed. Its [menu frame](captures/qualification/2026-11-13T08-01-43-355Z/pixel/desktop/repeat-1/menu-settled.png) still shows the entry splash. This attempt does not establish a stable reference sequence.

A further complete three-repeat check at `captures/qualification/2026-11-13T08-21-19-746Z/` remained inconsistent. The menu opened in only one of three desktop repeats and two of three touch repeats. In the other repeats, the red entry splash covered the menu. The desktop repeat that reached Directors still showed the entry splash behind the menu; the touch Directors captures returned to the splash. These captures remain `captured-unreviewed` where the recorder completed its actions, not qualified reference packages. An exploratory single-repeat check at `captures/qualification/2026-11-13T08-19-31-490Z/` showed the same desktop failure and touch menu opening. The current site is reachable, but reachability alone does not establish the required sequence.

Eligibility remains failed after the additional browser checks. Before formal runs, either obtain a stable three-repeat reference sequence for the required effects or record a reasoned pre-run case-list amendment and freeze replacement inputs. Until then, leave the experiment in preparation. Do not relax timing thresholds based on candidate results. The eight static screenshot hashes and two first-batch static specifications are already verified; neither establishes dynamic-reference readiness.

## Recheck, 2026-11-15

The remote progress branch still points to `252c55e`; its frozen v0.3 skill and package hashes match the experiment configuration. The local, uncommitted evaluation files and screenshot references remain in the target checkout.

Neutomni still showed its solid red cut-along-line entry screen after 9 seconds on both desktop and touch in `captures/qualification/2026-11-15T07-15-04-768Z/`. An exploratory desktop drag along the visible cut line followed by a click at its arrow did not change the red fraction (0.9977 before and after). This does not establish the planned autoplay sequence, and no candidate run should start from it.

Pixel Melbourne's first desktop capture reached the menu, but the touch capture returned to the red PIXEL splash after the Directors action: `captures/qualification/2026-11-15T07-15-04-792Z/`. In the complete three-repeat recheck at `captures/qualification/2026-11-15T07-16-34-490Z/`, the menu was covered by the splash in desktop repeat 1 and touch repeat 2. The remaining touch repeats also returned to the splash at Directors, despite the interaction calls succeeding. The capture script previously marked those latter paths `captured-unreviewed`; a Directors-frame visual check now treats them as qualification failures. Desktop repeats 2 and 3 showed the menu, but the reference sequence still fails the required three-repeat stability check. Several runs logged unavailable script and Vimeo resources and page errors.

Both dynamic cases remain in pre-run qualification, and the locked case list remains unchanged. If the live sites do not recover, an amended case list needs replacement references, three stable captures per device, frozen requirements/assets/hashes, and a recorded reason before formal A/B/C runs. The 16 first-batch and 40 total planned runs have not begun.

## Alternate-case reference audit, 2026-11-15

Palmo and Kavieng were checked as the two dynamic cases already listed for batch two, not as formal replacements. Their completed three-repeat evidence is under `captures/qualification/`: Palmo desktop and Kavieng desktop/touch in `2026-11-15T07-26-29-630Z/`, and the corrected Palmo touch sequence in `2026-11-15T07-40-23-917Z/`. An earlier Palmo touch attempt stayed at scrollY 0 because its gesture hit the page header; it is retained as an exploration failure, not included in the comparison below.

The repeat comparison uses the project's pixelmatch threshold 0.1, with anti-aliased pixels excluded, and reports the largest of the three pairwise full-frame differences. Reproduce each row with `node benchmarks/qualification-compare.mjs benchmarks/captures/qualification/<batch>/<case>/<device>` from the repository root. These numbers measure reference variation, not candidate performance.

| Case and device | Repeatable named states at <=1% | States above 1% (maximum pairwise difference) | Qualification consequence |
|---|---|---|---|
| Palmo desktop | Initial, coconut start, forward 2-3, reverse 1 | Forward 1: 2.86%; forward 4: 1.15%; reverse 2: 11.57% | Endpoint and some intermediate images are measurable; the entire forward/reverse sequence is not yet a strict visual target. |
| Palmo touch | Coconut start, forward 1 and 3-4, reverse 1-2 | Forward 2: 5.27%; initial: 2.20%; several approach frames: up to 1.95% | ScrollY at coconut start was 3136 in all repeats, and the open endpoint was identical, but the opening transition still lacks stable frame alignment. |
| Kavieng desktop | Grid before dragging | Initial: 6.82%; entering: 17.78%; dragged: 15.06%; reversed: 17.69% | The drag result depends on motion timing/inertia; the named post-drag frames cannot support the 1% gate. |
| Kavieng touch | None of the named states | Initial: 13.07%; entering: 17.42%; grid: 13.14%; dragged: 18.86%; reversed: 17.14% | No sampled frame is a strict visual target in these three runs. |

Palmo touch's fixed scroll positions and the visible closed-to-open and reverse sequence support further measurement of trigger position and direction. The named snapshots alone do not establish the timing tolerance, uninterrupted motion, or stable mid-transition frames. Kavieng's visual sequence shows the grid and a response to dragging on both devices, but its observed page scrollY remains 0; card positions must be measured in the rendered scene and aligned to actual pointer timing rather than page scroll. The recordings remain available for that analysis. Until stable timing and state anchors are established, fluctuating frames are diagnostic only and neither site is promoted to a frozen first-batch input package.

The original first-batch cases remain failed at qualification, the 12-case lock is unchanged, and no formal A/B/C run has started. Any amendment must preserve 12 distinct cases, record the reason before runs, and freeze requirements, assets, hashes, and execution environment. The v0.3 skill remains unchanged.

## Evaluation gate, 2026-11-15

The draft manifest has been refreshed from the current lock, with its previous version saved alongside it. The formal-run gate now verifies a complete, hashed dynamic package for both devices and all three repeats, including linked screenshots, recordings, traces, browser observations, capture records, stability findings, and DPR. It also checks the frozen manifest's configuration fields against the lock. The synthetic pass and tampering tests pass, but these tests do not qualify either live site. `node benchmarks/verify.mjs` still reports the two dynamic references and unlocked model/browser version as blockers. Formal runs executed: **0**.

## Network-controlled recheck, 2026-11-15

Normal DNS resolution for `cdn.jsdelivr.net` failed in this environment. A direct request to `104.16.85.20` with the original host name and TLS identity returned HTTP 200. The reference-only collector now accepts `PIXELCLONE_REFERENCE_HOST_MAP=cdn.jsdelivr.net=104.16.85.20` and records this condition in each capture. This does not put the reference script into a reconstruction input package.

With that mapping, Neutomni remained on its red `CUT ALONG LINE` entry screen after nine seconds on both devices: `captures/qualification/2026-11-15T08-25-12-046Z/`. The observed red fractions were 0.998 desktop and 0.996 touch. The required automatic transition into the first screen is still not observable.

Pixel Melbourne reached the Directors state once on desktop in the same exploratory capture, but that capture logged a CloudFront script DNS failure, two page errors, and Vimeo connection failures. Its touch run was still covered by the entry splash. A complete three-repeat check under the same mapping is `captures/qualification/2026-11-15T08-27-47-161Z/`: only desktop repeat 2 reached a visible Directors state; desktop repeats 1 and 3 retained the splash over the menu. Touch repeats 1 and 3 briefly opened the menu but returned to the splash after tapping Directors; touch repeat 2 retained the splash over the menu. The successful desktop path had the same page and resource errors. These outcomes do not satisfy stable three-repeat qualification on either device.

The collector previously used `captured-unreviewed` for a visually complete capture even when page or resource failures were logged. Subsequent captures now mark such cases `qualification-failed`; the earlier JSON evidence remains unchanged and the dynamic freeze verifier already rejects those errors. Neither first-batch dynamic case is frozen. The case list, v0.3 skill, thresholds, and formal-run count remain unchanged.

## Extended timing and touch navigation, 2026-11-15

The reference collector now observes Neutomni at 9, 15, and 25 seconds and records video playback state. The two-device single-repeat capture is `captures/qualification/2026-11-15T08-42-19-333Z/`. Desktop remained on the red `CUT ALONG LINE` screen at 25 seconds (red fraction 0.998), even though its video had `readyState=4`, no media error, and had advanced to 20.8 seconds. Touch entered the first screen by 25 seconds (red fraction 0.236), with the same video playing. Both captures also logged an aborted media request. An exploratory right-to-left pointer drag along the desktop cut line at about 9 seconds did reveal the first screen; its resulting frame is saved at `captures/exploration/neutomni-desktop-cut-2026-11-15/after-drag.png`. This is evidence that desktop entry needs an action in the observed site, not evidence that the specified automatic transition passes. The planned autoplay requirement needs a documented pre-run case amendment or a different stable case; it cannot be silently changed after runs begin.

Pixel's new six-capture set is `captures/qualification/2026-11-15T08-45-08-802Z/`. All three desktop repeats reached a visible Directors menu state, but each logged 9-10 resource failures, including Vimeo document requests that reset their connection. All three touch repeats reached `#directors` after tapping its menu item, but the original 0.7-second snapshot showed the navigation transition and was incorrectly treated as the final state. An exploratory observation showed the Directors page stable after about 2.5 seconds. The collector now retains the transition frame, waits 2.5 seconds for the touch destination, checks the URL, and tests menu reopening and closing there. Its corrected single-repeat capture is `captures/qualification/2026-11-15T08-49-04-818Z/`: the touch destination is visible, while both devices still log 10 resource failures. Direct `curl` access to `player.vimeo.com` also reset the TLS connection from this host. These errors have not been waived or hidden from the qualification gate.

The dynamic inputs and timing stability remain unfrozen, and the formal A/B/C run count remains **0**. The collector change resolves a touch observation error; it does not qualify either reference or justify changing the frozen v0.3 skill. Before formal runs, resolve the required resources and demonstrate three stable captures per device, or document a pre-run replacement and freeze its equivalent evidence.

## Cut-gesture exploration, 2026-11-15

The Neutomni gesture exploration at `captures/qualification/2026-11-15T09-06-01-817Z/` repeated a right-to-left drag across the visible cut line three times per device. All six captures failed qualification. End-frame red coverage was 0.889, 0.998, and 0.998 on desktop, and 0.996 in all three touch repeats. Only one desktop repeat showed a partial visual change; none established a stable reveal or the specified automatic entry sequence. Every repeat recorded a CloudFront DNS failure and a page error (`l is not a function`); each also logged an aborted media request. These captures are exploratory evidence, not a frozen input package.

The recorder now labels Pixel captures `locked-menu`, Neutomni passive captures `locked-autoplay`, and Neutomni gesture exploration with its direction. Earlier capture files are retained unchanged. The original four first-batch case identities and frozen v0.3 skill remain unchanged; formal runs executed: **0**.

## Mapped-host recheck and direction probe, 2026-11-15

An external DNS lookup resolved the CloudFront host to `18.64.181.11`; a direct HTTPS request with the original host name and TLS identity reached CloudFront. The reference collector was run with `PIXELCLONE_REFERENCE_HOST_MAP=cdn.jsdelivr.net=104.16.85.20,d3e54v103j8qbb.cloudfront.net=18.64.181.11`. This is a reference-only network condition, recorded in the capture JSON. It cleared the CloudFront DNS failure and page error in the exploratory Neutomni capture at `captures/qualification/2026-11-15T09-12-13-357Z/`, but both devices still remained on the red intro after the right-to-left drag (red fractions 0.998 and 0.996). Both recorded an aborted media request.

The visible scissors start at the left edge of the cut line, so a separate left-to-right probe was recorded at `captures/qualification/2026-11-15T09-13-36-599Z/`. Desktop advanced into a `NEUT-OMNI` transition frame, but the terminal snapshot still had red coverage 0.587; touch remained at 0.954. Both failed the current terminal-state check. The two gesture directions are explicitly distinguished in new capture records. Neither probe establishes the required automatic entry behavior or a stable three-repeat sequence.

With no gesture and the same host mapping, the 25-second capture at `captures/qualification/2026-11-15T09-14-41-108Z/` still ended predominantly red: 0.973 desktop and 0.996 touch. The desktop video was paused at time zero in its final observation; the touch video was playing at 18.1 seconds. Both also recorded an aborted media request. The observed desktop/touch behavior is inconsistent with a qualified autoplay reference.

Pixel's mapped-host single-repeat capture at `captures/qualification/2026-11-15T09-15-50-929Z/` completed the menu, Directors, return/reopen, and close actions on both devices. Each device nonetheless recorded two aborted media requests and eight `player.vimeo.com` document requests that failed with `ERR_CONNECTION_RESET`. The capture status is `qualification-failed` on both devices. This improves the observed interaction path but does not satisfy the resource and three-repeat qualification gates.

The local environment also denies `unshare` and `bwrap` namespace setup, and no Docker service is available. A complete per-run filesystem/browser isolation mechanism is still needed before reconstruction. The qualification results, case identities, v0.3 skill, and formal-run count remain unchanged; formal runs: **0**.

## Execution environment check, 2026-11-15

The installed Codex CLI reports 0.164.0, its configured `gpt-6-astra` model with medium reasoning completed a read-only probe, and the installed Playwright Chromium reports 145.0.7632.6. These match the experiment configuration. This confirms availability only, not independent reconstruction readiness.

Docker has no running daemon and the Codex Linux sandbox fails its `bwrap` setup on this host. A new Linux Landlock helper and test now demonstrate that a child process can read its permitted capsule while sibling-case reads, symlink traversal, and writes are denied. This is a working filesystem primitive, not a complete run launcher; browser profiles, Codex session state, and input-only mounting still need to be integrated and tested. The two first-batch dynamic references remain unqualified, so formal runs remain **0**.

## Failed-capture comparison, 2026-11-15

The comparison tool now accepts `--diagnostic` for three failed captures with matching snapshot labels. It reports the same pixelmatch measurements while setting `eligibleForQualification: false` and `stableForStrictVisualComparison: false` for every frame. This mode cannot turn a failed capture into an approved reference.

For Pixel Melbourne's `2026-11-15T08-45-08-802Z` set, desktop `directors-settled` frames have 0% maximum pairwise difference, but repeats 1-3 have 9, 10, and 10 page or resource failures. The desktop `initial`, `early`, and `middle` frames differ by up to 99.88%, 5.91%, and 11.89%, respectively, so the full sequence is not visually stable. Touch `directors-settled` differs by up to 1.95%, above the frozen 1% gate, and scrollY differs (708, 708, 757). All three touch records also flag the intro covering the Directors state because this set predates the corrected 2.5-second destination observation. The later corrected single repeat still has resource failures; it does not replace this three-repeat evidence.

The evaluation harness tests pass (44/44), but neither dynamic reference has a qualified, frozen input package. Formal A/B/C runs remain **0**.

## Corrected three-repeat Pixel check, 2026-11-15

The touch observation fix was tested with a new complete desktop/touch set at `captures/qualification/2026-11-15T09-50-17-664Z/`. All six runs completed their planned menu actions, and all six were marked `qualification-failed` because each recorded 10 resource failures: two aborted `cdn.prod.website-files.com` requests and eight `player.vimeo.com` requests reset by the connection. No page errors were recorded in this set. The failures remain part of the evidence; the visually successful interactions do not waive them.

Diagnostic pairwise comparison found identical `directors-settled` images across all three repeats on both devices. Touch scrollY at that state was 1454 in all three runs, resolving the earlier premature-destination-snapshot issue. Desktop named-frame differences stayed at or below 0.91%; touch `middle` differed by 3.86%, above the frozen 1% visual gate, while its other named frames stayed below 1%. These are named-frame measurements, not proof that the full animation meets the event-time or continuity requirements.

Pixel's corrected terminal state is now observable, but the required media resources and a stable touch middle frame are still missing. Neutomni's specified automatic entry remains unobserved. The locked case list and v0.3 skill are unchanged, and formal A/B/C runs remain **0**.

## Evaluation record follow-up, 2026-11-15

The remote `progress/pixelclone-v0.3-2026-11-13` branch and this checkout both point to `252c55ea4a3072cd41d7e0a369b4c24c22effd3c`. The migrated evaluation work remains local and uncommitted. The frozen v0.3 skill and package still pass `npm run check:skills`.

Submission records now preserve failure reasons and optional evidence paths in the per-run summary. Incomplete, timed-out, failed, and infrastructure-error runs can be recorded without inventing an artifact path; completed submissions still require one. The benchmark tests pass (47/47), the repository tests pass (19/19), and `git diff --check` passes.

`node benchmarks/verify.mjs` still reports `neutomni-preloader` and `pixel-menu` as unfrozen. No A/B/C run directory exists, and formal runs remain **0/40**. A clean Codex CLI reports `Not logged in`; no API credential variable is present for an isolated run. Reference qualification and per-run authentication must be resolved before the first-batch manifest can be frozen. Neither the case list nor the skill was changed to bypass these conditions.

## Independent authentication preparation, 2026-11-15

The isolated launcher now accepts credential input over standard input, and `auth.mjs` configures an independently prepared run from `CODEX_ACCESS_TOKEN` or `OPENAI_API_KEY` after the manifest is frozen. Authentication command output is redacted in logs, and an existing run login cannot be overwritten. A temporary capsule using a test-only key verified the local provisioning path and log redaction; it did not make a model request or supply a real credential. The benchmark tests pass (48/48), repository tests pass (19/19), and the skill package check passes. A real model request inside a prepared capsule remains required before formal reconstruction.

The live-site evidence and eligibility decision have not changed: Neutomni's specified automatic entry is unobserved, and Pixel Melbourne still has failed media requests plus an unstable touch middle frame. Neither dynamic input is frozen. The first-batch manifest remains in preparation, and formal runs remain **0/40**. No skill, case identity, threshold, remote branch, or global installation was changed.

## Palmo settled-frame recheck, 2026-11-15

The alternate-case collector waited 650 ms after each scroll action and captured three fresh desktop and three fresh touch contexts at `captures/qualification/2026-11-15T10-15-22-374Z/palmo/`. All six records completed without page or resource failures. At the frozen 1% full-frame reference-repeat threshold, desktop `coconut-start` differed by up to 3.70%, `forward-1` by 3.38%, `reverse-1` by 1.53%, and `reverse-2` by 11.22%. Touch `forward-2` differed by 2.40%, `forward-3` by 5.83%, `forward-4` by 2.97%, and `reverse-1` by 5.82%. Touch `forward-3` scrollY also varied by 14 CSS px. Longer settling therefore did not establish a stable whole-sequence reference. Palmo remains a batch-two case and is not promoted as a first-batch replacement.

The C-group capsule assembly now includes the toolkit files from the already locked candidate commit, so its documented commands can run in isolation. This changes the evaluation launcher only; the frozen skill, case list, acceptance thresholds, and formal-run count remain unchanged at **0/40**.

## Ciao Energy candidate exploration, 2026-11-15

Ciao Energy was explored as a possible dynamic replacement, not added to the locked cases. A first 40-second desktop/touch probe at `captures/exploration/ciao-scroll/2026-11-15T10-41-59-121Z/` reached the product scene on both devices, then completed four forward and two reverse scroll actions without a page or resource failure. The desktop page was still on its loading screen at 15 seconds in the earlier candidate probe, so the later scene cannot be assumed ready at a fixed 15-second deadline.

Three independent desktop and touch contexts were then captured at `captures/exploration/ciao-scroll/2026-11-15T10-45-45-437Z/`, with a one-second pause after each scroll. All six completed with zero recorded page or resource failures. At pixelmatch threshold 0.1, the largest three-way full-frame difference at each desktop scroll endpoint was 0.00%; scrollY matched exactly. Touch scroll endpoints varied by 0.25%-6.90%, exceeding the frozen 1% strict visual gate in five of six states, despite scrollY differing by at most 12 CSS px.

A separate three-context touch recheck with a 2.5-second pause is `captures/exploration/ciao-scroll/2026-11-15T10-53-23-149Z/`. All six forward/reverse endpoints were repeatable at 0.00%-0.01% maximum pairwise difference, and each endpoint's scrollY was identical across repeats. The 5- and 15-second loading frames still differed by up to 4.00% and 22.07% on touch; the first three-context desktop set differed by 1.34% at 5 seconds and 12.52% at 25 seconds. Settled product and scroll endpoints are measurable, while the loading sequence is not a stable strict visual target under these captures.

This is exploratory evidence only. No permitted asset package, event-time analysis, continuous-motion review, or frozen requirements and anchors exist for Ciao yet. Its scroll-driven product scene also differs from Neutomni's specified automatic entry and Pixel Melbourne's Directors menu, so substituting it would require a reasoned pre-run case amendment and a scope-specific qualification. The original first-batch cases, v0.3 skill, thresholds, and formal-run count remain unchanged.

## Isolation and readiness follow-up, 2026-11-15

The migrated checkout remains on `progress/pixelclone-v0.3-2026-11-13` at `252c55e`. The evaluation launcher defaults to offline sockets for reconstruction commands. Its unrestricted mode is now limited to redacted Codex login and status commands, so a caller cannot opt an ordinary reconstruction process into unrestricted network access. This is an evaluation-layer change; the frozen v0.3 skill is unchanged. A controlled path for model traffic has not yet been established, and a clean per-run Codex home still needs independent credentials and a real model-call verification.

The benchmark suite passes (51/51), the repository suite passes (19/19), `npm run check:skills` and `git diff --check` pass. `node benchmarks/verify.mjs` still reports `neutomni-preloader` and `pixel-menu` as unfrozen; its manifest status is preparation. No first-batch A/B/C run has started: **0/40**. The next substantive gate remains stable, complete dynamic reference packages for both devices, followed by controlled model access before formal reconstruction.

## Migration-session verification, 2026-11-15

The target checkout remains on `progress/pixelclone-v0.3-2026-11-13` at `252c55ea4a3072cd41d7e0a369b4c24c22effd3c`; the local evaluation files and earlier evidence remain present and uncommitted. `node benchmarks/verify.mjs` reports 12 locked cases, 40 planned runs, `preparation` status, and both first-batch dynamic references unfrozen. Formal runs remain **0/40**.

The corrected Pixel three-repeat records at `captures/qualification/2026-11-15T09-50-17-664Z/` each contain two aborted Website Files requests and eight Vimeo connection resets. A separate HTTPS request to `player.vimeo.com` also failed during TLS connection with a reset, confirming that this host cannot currently retrieve the required media. This network observation does not waive the resource-failure gate or qualify the reference.

The clean Codex CLI still reports `Not logged in`, and a direct HTTPS connection to `api.openai.com` timed out. An independently authenticated, controlled model path is therefore still unverified. The benchmark tests pass (51/51), repository tests pass (19/19), skill packages match their canonical sources, and `git diff --check` passes. No skill, case identity, acceptance threshold, or remote branch was changed.

## Static specification follow-up, 2026-11-15

The six batch-two screenshot specifications remain drafts outside the locked case manifest. Direct inspection found a visible footer at the bottom of `g20.png`; its draft now includes that footer as a requirement, critical region, and layout anchor. Static specification verification now rejects malformed or out-of-bounds regions and anchors. A temporary, in-memory lock with hashes for all six batch-two drafts verified all eight screenshot specifications against their source image dimensions without freezing batch two.

The benchmark tests pass (52/52), repository tests pass (19/19), and the skill package check passes. `node benchmarks/verify.mjs` still reports `preparation`, 12 locked cases, 40 planned runs, and the two first-batch dynamic references unfrozen. Formal A/B/C runs remain **0/40**. The v0.3 skill, case identities, acceptance thresholds, and remote branch remain unchanged.

## Strict-frame freeze gate, 2026-11-15

The dynamic freeze verifier now checks the actual hashed PNG for every declared strict visual state in each of the three desktop and three touch captures. It checks dimensions and all three pairwise differences at the locked pixelmatch threshold 0.1 and 1% maximum. A test changes one otherwise valid reference frame and confirms that the freeze is rejected. The full benchmark suite passes (56/56), and `node benchmarks/verify.mjs` still reports both first-batch dynamic cases unfrozen.

No new reference was qualified by this tool change. Neutomni's required automatic entry remains unobserved; Pixel Melbourne's corrected captures still contain media request failures and an unstable touch middle frame. Independent model access within a sealed run is also unverified. The formal count remains **0/40**; the skill, case identities, thresholds, and remote branch are unchanged.

## Timed-event freeze gate, 2026-11-15

The dynamic freeze verifier now requires named, recording-linked transition markers for each of the three desktop and touch captures. It checks the event order, browser/video clock alignment, marker uncertainty, and phase-duration variation against the locked `max(100 ms, 5%)` tolerance. A stability report that only asserts `timingMeasurable: true` no longer passes. Markers must be annotated from visible transitions in the recordings and audited against the complete videos; the verifier cannot infer an animation event from a screenshot timestamp or prove continuous motion from metadata. Existing qualification captures have no reviewed event markers and remain ineligible.

The first-batch dynamic cases remain unqualified for the same observed reasons, and independent model access is still unverified. No formal run has started (**0/40**). The v0.3 skill, case list, thresholds, and remote branch remain unchanged.

## Reference evidence export check, 2026-11-15

The primary reference collector now records trusted browser pointer/wheel input and writes separate hashed `trace.json` and `observation.json` files for each capture, linking them from `qualification.json`. The observation preserves all declared font-face states while identifying only actually loaded faces as eligible input fonts. This is evaluation-layer work; it does not change the frozen skill or grant qualification.

A live one-repeat Pixel Melbourne check at `captures/qualification/2026-11-15T11-58-07-346Z/` produced all four linked evidence files on desktop and touch. Both captures failed qualification: the desktop menu remained 86.9% covered by the entry splash, and touch navigation did not reach Directors. These failed records are retained for diagnosis and cannot be included in a frozen input package. The required three stable repeats, reviewed event markers, and audited original assets remain outstanding. The first-batch manifest remains in preparation with **0/40** formal runs.

## 2026-12-08 资格复测

目标首页目前可以连接。使用现有锁定采集器各执行一次桌面和触屏资格检查，保留原始录像、截图、输入轨迹、观察文件和素材收集记录于 captures/qualification/2026-12-08T03-09-38-776Z/。四份记录均失败：

- Neutomni 桌面及触屏在 25 秒自动观察终点仍由入场画面覆盖，红色比例分别为 0.880 和 0.962。
- Pixel Melbourne 桌面在等待 9 秒并打开菜单后仍由启动画面覆盖 0.869；触屏点击 Directors 后 URL 未到达锁定的 #directors 路由。

每个设备仅一次采集，未达到三次重复、稳定性检查、完整媒体与素材审计、录像转场时序标注及人工全片复核要求。记录为 qualification-failed，不得加入冻结包。Neutomni 的另一条剪切手势仍属于未经三次稳定验证的探索，不能替代锁定自动入场任务。正式运行仍为 0/40。

## Neutomni 参考复核与运行前清单修订（2026-12-08）

### 原始媒体及网络路径

目标页面脚本使用 d3e54v103j8qbb.cloudfront.net。开发机本地解析失败，但通过公共 DNS 解析到 18.65.199.118 后，TLS 请求成功并返回 HTTP 200。通过页面捕获发现的 R2 视频 URL 下载了完整 MP4，字节数为 46,887,246，SHA-256 为 ff48405b52e34ae0b9f41cbede19cb7d9af9099b59d7cc35148817e128b36cfd。ffprobe 报告 H.264、2880×1600、38.484 秒；文件通过既有输入资源审计。

资格采集器仅在指定诊断环境变量给出已审计文件时，拦截原视频的精确资源 URL，并以该原文件提供 Range 响应。请求 URL 和页面 DOM 不变；完整视频字节作为单个原始资产通过哈希/格式审计登记。测试覆盖完整响应、范围响应、后缀范围、越界范围，以及完整本地原件补足浏览器分段响应后的资产登记。浏览器取消已由本地原片接管的同 URL Range 请求只作诊断事件；其他资源错误照常令采集失败。

### 交互和记录修订

已批准计划指定 Neutomni “preloader cut-along-line”，页面可见提示也是 “CUT ALONG LINE”，但原 holdout.lock.json 将其写作 autoplay。在任何正式运行开始前，将触发字段修订为 cut-along-line，并在锁中新增修订日期和理由。node benchmarks/cli.mjs refresh 重建的仍是未冻结草稿。没有正式运行记录，也没有修改案例 ID、输入权限、分组、预算和接受阈值。

通过页面排版几何计算剪刀起点和遮罩线边界，当前诊断默认方向为桌面左向右、触屏右向左；已有证据没有证明这组方向稳定。切割后等待 8 秒再捕获终点。真实浏览器连续重复仍显示触发不稳定：一组三次结果为桌面 2/3 通过、触屏 1/3 通过；使用按实际 .scissors 与 .top_cover 几何点位的后续单次检查，桌面和触屏都未触发。另一次固定线路手动诊断中，桌面可完成揭示，但这不足以证明三次重复稳定。

本节所列 qualification-failed 与通过单次检查的截图、轨迹和录像均作为诊断证据保留在 captures/qualification/。这些数据没有冻结资格，Neutomni 仍未进入正式输入包；总正式运行保持 0/40。

## 2026-12-08 资格判定代码审阅修正

代码审阅指出，失败的必需剪切动作没有参与最终资格判定，且原视频请求只有满足 Range 请求条件时才应允许将 net::ERR_ABORTED 作为诊断事件。现在资格记录会拒绝失败的 cut-along-line 动作；请求分类会核对媒体类型、精确原视频 URL、取消原因和合法单段 Range 头。对应回归测试先在旧实现上复现失败，修复后评测层测试为 89/89 通过。

真实资格结果仍以最新保存的桌面和触屏诊断为准，剪切稳定性、Pixel Melbourne 动态路径、完整录像转场标注和人工审片仍未达标。桌面默认左向右、触屏默认右向左只是当前探索配置，尚未证明可稳定触发。Python 单测在开发机因 Python 3.10 且缺少 Pillow/fontTools 未能启动；GitHub Actions run #5（48019085565）已在提交 0fcd735 上通过 Python 3.12 依赖安装和仓库 Node/Python 测试。正式运行仍为 0/40。

## 2026-12-08 Neutomni 触屏方向复核

旧诊断默认让触屏由右向左拖动，但资格截图显示页面的 CUT ALONG LINE 箭头向右。默认方向已改为左向右，并增加默认方向回归测试。测试先在旧实现上因缺少方向默认值而失败，修改后通过。

使用原始视频和已记录主机映射，对 Neutomni 桌面、触屏各采集三次，证据位于 captures/qualification/2026-12-08T08-38-28-914Z/。桌面 2/3 通过末态红色比例门槛，触屏 1/3 通过。两次触屏失败都在首次短距离移动后发生 trusted pointercancel，其余路径没有被记录为持续触摸拖动。这说明当前 CDP 模拟触屏序列在该页面上被浏览器取消，不能作为有效、稳定的触屏参考输入。全部失败记录继续保留，不纳入冻结输入。Neutomni 和 Pixel Melbourne 动态输入仍未冻结，独立模型请求探测在 45 秒内未返回，正式运行保持 0/40。

最新评测层测试为 90/90，仓库 Node 测试 19/19，skill 包一致性和静态差异检查通过。GitHub Actions run #7（48023435100）已完成 Python 3.12 全流程，并在当前手势方向提交上通过。

## 2026-12-08 执行环境复查

为寻找可完成资格和正式运行的隔离环境，复核 EvaluationLossSlave、LogsimSlave 与 Windows 本机。EvaluationLossSlave 拒绝创建 user namespace，且没有可连接的 Docker/containerd 服务。LogsimSlave 虽能创建 user 与 PID namespace，但在临时 mount namespace 内挂载 procfs（只读或默认可写）都被拒绝。Windows 本机 Docker daemon 未运行，WSL 无发行版；本机 Codex CLI 的最小模型请求返回 OK，但沙箱命令在启动前因 app runtime provisioning service unavailable 失败。

Windows 浏览器能在 Pixel Melbourne 嵌入页播放一段 Vimeo 视频，媒体处于 readyState 4、时长 1.68 秒；跨域 Blob 不能通过素材导出工具取回。这不构成资格采集，未生成引用输入包或录像。

没有正式运行开始。独立、受隔离的执行环境仍未建立，Neutomni 与 Pixel Melbourne 的动态输入仍未冻结，评测保持 preparation 和 0/40。后续需要可创建私有进程视图并允许受控模型请求的运行环境，以及可审计的 Pixel Melbourne 媒体采集通路。

## 2026-12-08 Windows 本机执行尝试

按用户要求在 Windows 本机继续评估。Docker Desktop 已启动，但其 Dashboard 明确报告未检测到虚拟化支持，容器 Engine 为 stopped。WMI 显示当前 Windows 运行在虚拟化环境中，虚拟 CPU 未暴露固件虚拟化、SLAT 或 VM monitor 扩展；WSL 与 Virtual Machine Platform 可选功能均显示为 disabled。DISM 查询需要提升权限，因此没有尝试启用 Windows 组件、安装 WSL 或改变系统/固件设置。

Windows 本机 Codex CLI 的只读模型探针返回 `OK`。这仅验证主机侧请求能完成，不能证明请求在每个独立运行的隔离执行环境中完成。Pixel Melbourne 的 Vimeo iframe 在浏览器内能播放，但跨域 Blob 导出被页面资源打包工具拒绝，故没有得到可审计视频素材，也未产生资格采集记录。

当前评测仍处于 preparation，12 个案例、40 次计划运行、正式运行 0/40。冻结 v0.3 skill 与根 README 保持未修改。启动 Windows Docker/Linux 隔离需要管理员/IT 将所需虚拟化能力暴露给本机并启用 WSL/Virtual Machine Platform。