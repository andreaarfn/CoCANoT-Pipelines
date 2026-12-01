# Optional diffusion correction (experimental)

HCP-inspired subset, not the full HCP pipeline. CPU FSL TOPUP, BET and EDDY
(or BET + EDDY without susceptibility correction). No mandatory new Python
libraries or installer downloads. Install compatible FSL tools separately
and make them available on PATH or through FSLDIR. Native macOS/Linux only;
Windows WSL correction is disabled until memory, execution and cancellation
are validated. Original Windows imaging still works.

After Step 3B, explicitly choose a primary 4D diffusion acquisition and, for
TOPUP, the matching reverse PE reference from the same patient/session.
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
