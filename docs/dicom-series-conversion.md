# Step 3A: series-aware DICOM preparation

Storage folders are not necessarily acquisitions. The converter reads
Study/Series/SOP Instance UIDs with pydicom, without pixel decoding, across all
explicitly selected files and folders. Identical duplicate SOP instances are
deduplicated; conflicting duplicates or unreadable image headers block conversion.
Every UID group is submitted intact to dcm2niix in a private temporary staging
directory, using hard links when supported or copies otherwise. No source is modified.
One series is converted at a time, with existing thread limits, disk reserve and
a provisional decoded-pixel-based RAM estimate. Complete series may need more RAM
than a fragment; no unsafe automatic splitting is attempted.

The converter publishes a series only after successful exit, checks for severe
slice-order/missing-image warnings and validates output headers, JSON and any
gradient pairs. Individual series receipts support retries without overwrite.
These checks are not a full acquisition completeness or numerical QA guarantee.
Classic Siemens XA exports may still need enhanced DICOM from the scanner.

DICOM-containing selections now use a separate
derivatives/dicom_series_sessions/<selection-fingerprint>/ workspace with
converted_nifti, scrubbed_header, scrubbed_defaced and review state. Previously
converted folder-based outputs are not migrated, removed or reused. The exact
same selection can resume verified series; changed selections use new workspaces.
NIfTI-only selections retain their previous layout. A mixed selection stages
its selected NIfTI inputs into the new workspace. Existing BIDS output folders
are unchanged. Check available disk space before reprocessing a large selection.
Old derivatives may still exist and should not be treated as valid conversions.

Install pydicom in the development runtime. Installer environments include the
new pure-Python dependency. No TOPUP/EDDY requirements change. Verify with
representative DICOM datasets, including enhanced and classic multi-volume
images, before production use. The source log alone cannot establish the
expected diffusion volume count or whether all source instances are present.

Resume across selections: Step 3A checks previous series-aware workspace receipts for an exact current DICOM group key (UIDs, membership, paths, sizes and timestamps). It copies verified outputs into the new workspace without rerunning dcm2niix. Uploaded NIfTI bundles may be reused from old upload directories only if the image and presence/content of JSON/bval/bvec sidecars match byte for byte. No previous scrubbed, defaced, accepted or exported state is imported; later stages are still independently validated. Legacy folder-based DICOM outputs remain excluded. The log counts processed, skipped and failed acquisition work items (one DICOM series or one uploaded NIfTI); a series may produce multiple images. Reuse copies data for isolation, so disk space is still required.

Step 3B now rewrites the single-file NIfTI header and streams the original stored voxel payload in 8 MiB chunks. It retains NIfTI-1/2 version, endianness, stored dtype, scaling and geometry, removes header text and extensions, and checks a SHA-256 digest of the uncompressed stored voxel bytes before publishing. Existing outputs are skipped only if they pass the stronger header and payload checks. The provisional scrub memory admission estimate is 320 MiB independent of image dimensions; deface and DWI correction estimates are unchanged. In isolated DICOM workspaces, failed/stopped scrub and deface statuses remain visible when prerequisites are satisfied.

## Dynamic native-worker RAM policy
The desktop supervises native Step 3A–3D workers using psutil available physical RAM. A job may start with at least 10% available (minimum 512 MiB) plus 256 MiB startup headroom. Per-job estimates remain in logs as advisory in supervised workers, not absolute admission thresholds. The supervisor samples once per second, warns below the target, stops after three consecutive below-target samples or immediately below 5% (minimum 256 MiB), and stops if monitoring becomes unavailable. Completed work items remain available for retries; failed DWI runs are cleaned up and remain unapproved. Defacing publishes validated images from a private sibling staging folder and records a digest to detect an interrupted publication. Private temporary folders may remain after abrupt termination; they are not scanned for active outputs and may contain sensitive image data. No guarantee of hard memory limits or prevention of sudden allocation/OOM; host pressure, swap and guest resources are not directly controlled. Windows/WSL defacing and standalone scripts retain the previous conservative admission because native host supervision cannot guarantee guest process cancellation. Disk admission, 20 GB selection cap and thread budget remain unchanged. No output receives scientific approval from this policy.
