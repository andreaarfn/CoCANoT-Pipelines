# Optional diffusion correction (experimental) (archived experiment)

**Disabled in the desktop workflow.** The active stages are 3A Prepare NIfTI, 3B Scrub Headers, and 3C Deface. The experimental scripts and tests below are retained for future scientific validation; the desktop bridge rejects correction requests. Previously created private corrected outputs are not removed, automatically defaced, or selected for export. The following describes the historical experiment, not available UI functionality.

HCP-inspired subset, not the full HCP pipeline. CPU FSL TOPUP, BET and EDDY
(or BET + EDDY without susceptibility correction). No mandatory new Python
libraries or installer downloads. Install compatible FSL tools separately
and make them available on PATH or through FSLDIR. Native macOS/Linux only;
Windows WSL correction is disabled until memory, execution and cancellation
are validated. Original Windows imaging still works.

After Step 3B, open Step 3C to screen the verified prepared selection.
Screening reads headers and small sidecars without loading voxel data. Valid
4D gradients establish DWI evidence; b0-only acquisitions are baseline candidates.
Incomplete diffusion evidence is flagged rather than assumed to be anatomical.
No diffusion evidence is not proof of a non-DWI acquisition. Recommendations
indicate eligibility, not whether distortion is present or correction is needed.
TOPUP is recommended when a validated baseline with opposite PE and matching
grid is available; EDDY only is offered otherwise if primary inputs qualify.
Detection works even if FSL is absent. Tool availability is checked separately.
Review automatic classifications, change roles (including ignore/not diffusion),
and choose Auto, TOPUP + EDDY, EDDY only or Skip per primary acquisition.
For a single-volume reference without gradients, manually nominate it as a
reference and confirm b0. Multiple possible partners require manual selection.
Manual roles cannot make invalid gradients or acquisition parameters eligible.
Plans are local to the open panel scan; rescan resets edits. Run one selected
acquisition at a time and confirm patient/session association before each run.
The picker is restricted to prepared outputs attributed to the current
selection by the existing completion history or source matching. If that
association is unavailable, prepare the selected acquisition again. Always
verify that the selected acquisitions belong to the same patient/session.
No phase encoding or readout value is invented. The worker validates
gradient counts and values, opposite PE, matching grids, positive readout
time and baseline volumes (b <= 50). A single-volume reverse reference without
bvals requires explicit confirmation. One baseline per acquisition is used.
No automatic fallback from TOPUP to EDDY. Only a single PE primary acquisition
is supported; mixed PE and field-map alternatives are not implemented.

TOPUP estimates the field, BET supplies the brain mask, CPU EDDY corrects the
primary acquisition. The original is retained; EDDY-rotated b-vectors accompany
corrected data. All outputs go to a unique private run under
dwi_correction_pending_review, not the BIDS output. Step 3D can separately deface
the latest successful correction in the current session. Run state is not
restored after restarting. Earlier outputs remain private. No corrected review
UI, BIDS derivative export or patient registration is implemented yet. Do not
share corrected data until de-identification and scientific QA are complete.

Resource admission estimates are provisional. CPU EDDY may take hours.
Validate real FSL binaries and configurations, BET mask quality, corrected
geometry, gradient fidelity, privacy, cancellation and native platform
behavior on representative nonidentifiable datasets before production.
No advanced HCP preprocessing, outlier replacement, or slice-to-volume
correction is enabled. Licensing and incremental installer size remain to be
measured before distribution.

FSL reference: https://fsl.fmrib.ox.ac.uk/fsl/docs/diffusion/eddy/users_guide/index.html

Desktop native correction now uses monitored available-RAM admission, with the original DWI estimate logged as advisory. The correction is still a whole-acquisition FSL CPU operation and may stop if host memory falls below the safety threshold. No algorithm, gradients, phase encoding, or correction parameters are changed by the monitoring policy.

### Shell screening and tolerance
The Step 3C panel shows original b-value counts and likely weighted shell groups. Adjacent values within 50 s/mm² are provisionally clustered; broad chained distributions, nearby groups, low-b overlap and more than six groups are flagged rather than widened automatically. For a compact group spanning 1450–1550, the proposed range is 110 s/mm² (a small margin above the full spread). Default is 50; automatic widening is capped at 150. Manual ranges 1–250 require explicit confirmation; tolerance overlapping the baseline/weighted separation is rejected. This is a conservative preview, not FSL's implementation, nor proof of intended protocol. The bridge and worker revalidate, pass --b_range to EDDY, never pass --data_is_shelled, never round or change original b-values, and record the setting in the private correction manifest/metadata. The official FSL EDDY user guide documents --b_range and its default. Actual FSL compatibility and image quality still require validation.
