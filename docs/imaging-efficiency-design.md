# Imaging efficiency design

Status: proposed defaults, pending validation on representative hardware and imaging data. Branch: efficiency (based on feat/video-retinaface-experiment). No changes to de-identification algorithms are proposed.

## Findings from current implementation

- React ImagingDashboard polls imaging_get_state every 750 ms with setInterval and does not wait for the previous poll to finish.
- imaging_get_state synchronizes derivative state and recursively enumerates both raw source lists on every call.
- Prepare, scrub and deface are intended to be sequential; their worker scripts generally iterate one folder/image at a time. The shared subprocess launcher does not supply a resource-specific environment.
- _prepare_imaging copies selected NIfTI and individual DICOM files before launching the converter. This work needs to be covered by the operation lifecycle and cancellation.
- PyDeface launches external tools (including through WSL on Windows); run_4d_pydeface materializes an entire 4D image and a second masked array, so compressed file size is not a reliable peak-memory estimate.
- Existing output verification, completion history, and skip/resume logic must be preserved. Scrub and deface currently walk their whole input directories; stage work should be scoped to derivatives for the current selection, never unrelated previous sessions.

## 1. Selection limits

Provisional defaults: 20 GB (20,000,000,000 bytes) combined raw input hard cap; warning at 10 GB. Make thresholds centrally configurable, not independently hardcoded in React and Python. These are usability defaults rather than hardware safety guarantees.

- Compute total unique eligible file bytes across DICOM and NIfTI sources, including recursive folders, overlapping selections and repeated selections. Use converter-compatible discovery rules (including .ima and extensionless DICOM) and account for associated sidecars when staged; avoid following directory symlinks recursively.
- Build a candidate inventory off the UI thread; reject an over-limit addition atomically, preserving the previous selection and showing its size and why the addition failed. No silent truncation and no automatic splitting of DICOM series. Warn on unreadable files rather than treating them as zero bytes.
- Revalidate on restoring saved settings and at stage launch, including changed files. Allow removing sources when a restored selection exceeds the cap. No processing until valid.
- Show combined size, DICOM and NIfTI subtotals, actual file counts, and the cap. Disk preflight should account for staging, converted/scrubbed/defaced derivatives, temporary workspace, compression expansion and free space on each affected filesystem. Recheck during processing; do not use the upload cap as a disk or RAM estimate.
- Keep input paths local; do not add patient identifiers or paths to telemetry.

## 2. Resource policy

Default to one active imaging stage and one heavy job at a time. Reserve the operation before any preflight/copy/verification and release only after completion or cancellation cleanup. Guard start/stop with a lock, including concurrent bridge calls. Do not allow a new operation to start while previous child processes or verification are still running.

Initial balanced thread budget: min(4, max(1, floor(effective logical CPUs / 2))). Determine effective CPUs from process affinity/quota where available, fall back to platform CPU count, and consider WSL's actual CPU/memory limits separately. Treat the budget as a maximum, not a CPU utilization guarantee. Start with one thread for unknown or constrained resources. Apply explicit OMP, OpenBLAS, MKL, BLIS, NumExpr and ITK thread settings where supported, before imports in child processes; inspect external tools' own thread/compression options, including dcm2niix/pigz and FSL/PyDeface. Explicitly forward limits to WSL; inherited Windows environment alone is not sufficient. Use lower process priority where safely supported; avoid global system setting changes.

Memory and disk admission control:
- Estimate decoded NIfTI bytes using shape, datatype and scaling, with stage-specific overhead and temporary space. DICOM estimates must consider series dimensions and transfer syntax rather than only raw bytes.
- Leave headroom for the OS and dashboard (host RAM reserve 10% of total physical memory, bounded between 512 MiB and 1 GiB; updated after excessive DICOM admission failures in testing); use available rather than total RAM when deciding to admit a job. Reassess as resources change. Calibrate overhead on fixtures; a single job that cannot fit should give a useful error rather than wait forever or start anyway.
- For 4D defacing, investigate bounded volume/slab iteration and disk-backed intermediate storage instead of simultaneously materializing the complete 4D input and output. Preserve masking semantics, dtype/scaling, affine, headers, and existing validation; test numerical equivalence before replacing the implementation.
- Check resources before dispatching each complete work item. Pause dispatch (not arbitrary suspension of an active child) under sustained high CPU or low memory; recover with hysteresis and show why waiting. Avoid indefinite pauses; allow cancellation. CPU sampling and thread limits are not hard CPU quotas.
- Stage 3A: background staging and convert complete DICOM series/folders serially. Stage 3B: one prepared image at a time. Stage 3C: one image at a time (including internal 4D volume work). Do not add more concurrent jobs until profiling demonstrates benefit and memory admission is reliable.
- Cancel the entire owned process tree (including WSL child handling), clean only incomplete outputs belonging to the active job, and retain verified completed outputs. Never kill unrelated processes or shut down a user's entire WSL distribution.

## 3. Dashboard responsiveness

Split status from heavy inventory/verification calls. Use lightweight status snapshots and non-overlapping polls (schedule after the previous request settles, about 1–2 seconds while active). Cache inventory by selection generation and invalidate on actual selection changes; verify derivatives at explicit lifecycle transitions. Page/virtualize raw file tables and bound incremental log payloads. Do not repeatedly ship thousands of rows or full logs. Move large copies, filesystem inventory and verification out of synchronous bridge/UI work. Protect against stale responses following selection changes. Keep accurate progress and stop controls during scanning, staging, processing and verification.

UI: simple automatic resource management by default; show current stage, completed/total work items, waiting reason, and optional detected thread budget. No mandatory CPU settings. Consider advanced overrides only after profiling.

## 4. Validation / acceptance

- Test cumulative selections, overlapping folders, .ima/extensionless files, sidecars, inaccessible files, exact byte boundaries, saved over-limit selections, changed sources, and insufficient disk. Confirm rejection does not mutate previous selection.
- Test repeated clicks, overlapping bridge requests, navigation, slow network disks, cancellation in copy/conversion/scrub/deface and verification, no orphan subprocesses, and resume with existing manifests. Never mark partial work complete.
- Test synthetic or approved non-identifiable 3D and 4D fixtures and DICOM series; compare output geometry, header scrubbing, defacing masks, image data and review results against current implementation. Preserve review/acceptance gate.
- Profile 2/4/8/16 logical CPU configurations, low and high RAM, macOS Intel/Apple Silicon, Linux and Windows/WSL. Measure peak RSS, process-tree CPU, disk use, UI responsiveness, and elapsed time. The 20 GB cap and thread budget are provisional pending this evidence.
- Changes should stay scoped to imaging; do not alter ephys, video or existing metadata/BIDS behavior except where an imaging-specific status interface needs integration.

Implementation order: lightweight dashboard and lifecycle locking; selection inventory/cap; subprocess thread budgeting and admission control; 4D memory improvements and stage work scoping; cross-platform regression and performance validation. No clinical data should be used in CI.

Host memory admission policy update: the bounded reserve uses psutil available RAM and up to two one-second retries before rejecting a job; error details report raw available, reserved and total RAM. DICOM and decoded NIfTI job estimates are deliberately unchanged pending real workload profiling. This is not an OS memory-pressure sensor or a hard runtime memory limit. Separate WSL guest safeguards are unchanged.

Current desktop workflow (feat/dwiprocessing): optional DWI correction is disabled; Step 3C is Deface. Native prepare/scrub/deface workers retain live available-RAM monitoring (10% target, 5% critical, with minimum byte floors; stop after three consecutive low readings or one critical reading). Completed work is retained on automatic stop. CPU threads remain capped at half the logical CPUs, maximum four; this is not a live CPU utilization guarantee. Windows/WSL defacing retains conservative preflight because guest RAM and termination cannot be supervised by the native host watchdog. No change to defacing algorithms or thresholds.
