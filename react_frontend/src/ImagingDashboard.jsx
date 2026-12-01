import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Database,
  FileImage,
  FileText,
  FolderOpen,
  Home as HomeIcon,
  Images,
  PanelLeft,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  Users,
} from "lucide-react";
import styles from "./ImagingDashboard.module.css";

function api() {
  return window.pywebview?.api ?? null;
}

// Expected contention is returned as a normal bridge response, not a
// Python exception. Do not confuse it with a successfully started operation.
function checkImagingRequest(result) {
  if (result?.request_conflict) {
    const error = new Error(result.message || "Imaging is busy. Try again shortly.");
    error.imagingConflict = true;
    throw error;
  }
  return result;
}

export default function ImagingDashboard({
  siteId,
  initialView = "home",
  onBack,
  onHome,
  onPatientReview,
  onRouteChange,
  onCreateClinicalAssessment,
  resumeBidsState = null,
  autoValidateBids = false,
  attentionSourceKey = "",
  attentionRecordId = "",
}) {
  const [view, setView] = useState(
    ["processing", "review", "metadata"].includes(initialView)
      ? initialView
      : "home"
  );
  const [dicomSources, setDicomSources] = useState([]);
  const [niftiSources, setNiftiSources] = useState([]);
  const [rawDicom, setRawDicom] = useState([]);
  const [rawNifti, setRawNifti] = useState([]);
  const [selectionUsage, setSelectionUsage] = useState(null);
  const [selecting, setSelecting] = useState(false);
  const selectingRef = useRef(false);
  const stateRequestRef = useRef(false);
  const commandPendingRef = useRef(false);
  const fullRefreshRef = useRef(true);
  const wasImagingRunningRef = useRef(false);
  const mutationGenerationRef = useRef(0);
  const [selectedDicom, setSelectedDicom] = useState([]);
  const [selectedNifti, setSelectedNifti] = useState([]);
  const [derivativesDir, setDerivativesDir] = useState("");
  const [bidsOutputDir, setBidsOutputDir] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [dwiPanel, setDwiPanel] = useState(false);
  const [dwiCandidates, setDwiCandidates] = useState(null);
  const [dwiLoading, setDwiLoading] = useState(false);
  const [dwiRoles, setDwiRoles] = useState({});
  const [dwiPlans, setDwiPlans] = useState({});
  const [dwiFilter, setDwiFilter] = useState("relevant");
  const [dwiPage, setDwiPage] = useState(0);
  const [dwiPrimary, setDwiPrimary] = useState("");

  const [dwiConfirmPair, setDwiConfirmPair] = useState(false);
  const [dwiConfirmReverseB0, setDwiConfirmReverseB0] = useState(false);
  const [dwiDefaceCorrected, setDwiDefaceCorrected] = useState(true);
  const [dwiError, setDwiError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Ready");
  const [logs, setLogs] = useState([]);
  const [globalLogOpen, setGlobalLogOpen] = useState(false);
  const [acceptedImages, setAcceptedImages] = useState([]);
  const [heldImageCount, setHeldImageCount] = useState(0);
  const [bidsState, setBidsState] = useState(null);
  const [openSection, setOpenSection] = useState(1);
  const [processStages, setProcessStages] = useState({
    prepare: "not_started",
    scrub: "not_started",
    dwi: "not_started",
    deface: "not_started",
    review: "not_started",
    metadata_bids: "not_started",
  });
  const [activeOperation, setActiveOperation] = useState("");
  const [awareness, setAwareness] = useState({ source: "unavailable", note: "" });
  const [completionNotice, setCompletionNotice] = useState(false);
  const outputSettingsDirtyRef = useRef(false);
  const metadataBidsTerminalRefreshRef = useRef("");
  const metadataBidsWasRunningRef = useRef(false);
  const bidsRecordsRef = useRef([]);

  function showImagingHome() {
    setView("home");
    onRouteChange?.("imaging");
  }

  function showImagingProcessing() {
    setCompletionNotice(false);
    setView("processing");
    onRouteChange?.("imaging-processing");
  }

  useEffect(() => {
    if (["processing", "metadata"].includes(view)) {
      loadBidsState();
    }

    if (!["processing", "review", "metadata"].includes(view)) {
      return undefined;
    }

    let disposed = false;
    let timer;
    fullRefreshRef.current = true;
    async function poll() {
      if (disposed) return;
      await loadState();
      if (!disposed) timer = window.setTimeout(poll, 1500);
    }
    poll();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [view]);

  async function loadState() {
    const bridge = api();
    if (!bridge?.imaging_get_state || stateRequestRef.current || selectingRef.current || commandPendingRef.current) return;
    stateRequestRef.current = true;
    const generation = mutationGenerationRef.current;

    try {
      const status = bridge.imaging_get_status ? await bridge.imaging_get_status() : null;
      const running = status?.process_running === true;
      const finished = wasImagingRunningRef.current && !running;
      if (finished) fullRefreshRef.current = true;
      const full = !status || (fullRefreshRef.current && !running);
      const state = full ? await bridge.imaging_get_state() : status;
      if (selectingRef.current || commandPendingRef.current || generation !== mutationGenerationRef.current) return;
      wasImagingRunningRef.current = state?.process_running === true;
      if (state?.refresh_deferred) {
        fullRefreshRef.current = true;
        applyState(state);
        return;
      }
      if (full) fullRefreshRef.current = false;
      applyState(state);

      const metadataBidsState =
        state?.process_stages?.metadata_bids ?? "";
      const isBidsRunning =
        state?.process_running === true &&
        state?.active_operation === "metadata_bids";
      const conversionJustFinished =
        metadataBidsWasRunningRef.current && !isBidsRunning;
      metadataBidsWasRunningRef.current = isBidsRunning;

      // Completion can reach the database before the stage status settles.
      // Refresh from durable records whenever conversion finishes, not only
      // when the status happens to equal "complete" or "failed".
      const terminalKey =
        view === "metadata" &&
        !isBidsRunning &&
        ["complete", "failed", "stopped"].includes(metadataBidsState)
          ? metadataBidsState
          : "";

      if (
        view === "metadata" &&
        (conversionJustFinished ||
          (terminalKey &&
            metadataBidsTerminalRefreshRef.current !== terminalKey))
      ) {
        metadataBidsTerminalRefreshRef.current = terminalKey;
        await loadBidsState();
      }

      if (isBidsRunning) {
        metadataBidsTerminalRefreshRef.current = "";
      }
    } catch (error) {
      appendLog(String(error));
    } finally {
      stateRequestRef.current = false;
    }
  }

  function applyState(state = {}) {
    if (Array.isArray(state.dicom_input_dirs)) setDicomSources(state.dicom_input_dirs);
    if (Array.isArray(state.nifti_input_dirs)) setNiftiSources(state.nifti_input_dirs);
    if (Array.isArray(state.raw_dicom_files)) setRawDicom(state.raw_dicom_files);
    if (Array.isArray(state.raw_nifti_files)) setRawNifti(state.raw_nifti_files);
    if (state.selection_usage) setSelectionUsage(state.selection_usage);

    if (!outputSettingsDirtyRef.current) {
      if (typeof state.derivatives_dir === "string") {
        setDerivativesDir(state.derivatives_dir);
      }

      if (typeof state.bids_output_dir === "string") {
        setBidsOutputDir(state.bids_output_dir);
      }
    }

    if (state.status) {
      setStatus(state.status);
    }

    if (Array.isArray(state.logs)) {
      setLogs(state.logs);
    }

    if (state.process_stages && typeof state.process_stages === "object") {
      const nextStages = {
        ...state.process_stages,
      };

      if (
        ["processing", "metadata"].includes(view) &&
        nextStages.metadata_bids === "not_started" &&
        bidsRecordsRef.current.length > 0
      ) {
        const allCompleted = bidsRecordsRef.current.every(
          record => record.record_state === "completed_recorded"
        );

        const hasRealProblem = bidsRecordsRef.current.some(record =>
          [
            "output_record_deleted",
            "recorded_export_missing",
          ].includes(record.record_state)
        );

        nextStages.metadata_bids = allCompleted
          ? "complete"
          : hasRealProblem
            ? "failed"
            : "running";
      }

      setProcessStages(current => ({
        ...current,
        ...nextStages,
      }));
    }

    if (state.awareness && typeof state.awareness === "object") {
      setAwareness({
        source: state.awareness.source ?? "unavailable",
        note: state.awareness.note ?? "",
      });
    } else if (state.awareness_source) {
      setAwareness({
        source: state.awareness_source,
        note: state.awareness_note ?? "",
      });
    }

    if (typeof state.active_operation === "string") {
      setActiveOperation(state.active_operation);
    }

    if (typeof state.process_running === "boolean") {
      setBusy(state.process_running);
    }

    if (state.log) {
      appendLog(state.log);
    }
  }

  function appendLog(message) {
    setLogs(current => [...current, String(message)]);
  }

  async function chooseSource(kind, sourceType) {
    const bridge = api();

    if (!bridge) {
      alert("The Python bridge is unavailable.");
      return;
    }

    let fn = null;

    if (kind === "dicom" && sourceType === "files") {
      fn = bridge.imaging_add_dicom_files;
    } else if (kind === "dicom" && sourceType === "folders") {
      fn = bridge.imaging_add_dicom_folders;
    } else if (kind === "nifti" && sourceType === "files") {
      fn = bridge.imaging_add_nifti_files;
    } else if (kind === "nifti" && sourceType === "folders") {
      fn = bridge.imaging_add_nifti_folders;
    }

    if (!fn) {
      alert("The requested Imaging file-selection method is unavailable.");
      return;
    }

    if (busy || selectingRef.current || commandPendingRef.current) return;
    selectingRef.current = true;
    mutationGenerationRef.current += 1;
    setSelecting(true);
    try {
      const state = checkImagingRequest(await fn());
      applyState(state);
    } catch (error) {
      alert(String(error));
    } finally {
      selectingRef.current = false;
      setSelecting(false);
      fullRefreshRef.current = true;
    }
  }

  async function removeSources(kind) {
    const bridge = api();
    if (!bridge?.imaging_remove_sources) return;

    if (busy || selectingRef.current || commandPendingRef.current) return;
    selectingRef.current = true;
    mutationGenerationRef.current += 1;
    setSelecting(true);
    const selected = kind === "dicom" ? selectedDicom : selectedNifti;
    try {
      const state = checkImagingRequest(await bridge.imaging_remove_sources(kind, selected));
      if (kind === "dicom") setSelectedDicom([]);
      else setSelectedNifti([]);
      applyState(state);
    } catch (error) {
      alert(String(error));
    } finally {
      selectingRef.current = false;
      setSelecting(false);
      fullRefreshRef.current = true;
    }
  }

  async function browseOutput(kind) {
    const bridge = api();
    if (!bridge?.choose_folder || busy || selectingRef.current || commandPendingRef.current) return;
    selectingRef.current = true;
    mutationGenerationRef.current += 1;
    setSelecting(true);
    try {
      const selected = await bridge.choose_folder();
      if (!selected) return;
      const nextDerivativesDir = kind === "derivatives" ? selected : derivativesDir;
      const nextBidsOutputDir = kind === "bids" ? selected : bidsOutputDir;
      outputSettingsDirtyRef.current = true;
      setDerivativesDir(nextDerivativesDir);
      setBidsOutputDir(nextBidsOutputDir);
      if (bridge.imaging_save_settings && nextDerivativesDir.trim() && nextBidsOutputDir.trim()) {
        const state = checkImagingRequest(await bridge.imaging_save_settings({
          dicom_input_dirs: dicomSources,
          nifti_input_dirs: niftiSources,
          derivatives_dir: nextDerivativesDir,
          bids_output_dir: nextBidsOutputDir,
        }));
        outputSettingsDirtyRef.current = false;
        applyState(state);
      }
    } catch (error) {
      appendLog(String(error));
      alert(String(error.message || error));
    } finally {
      selectingRef.current = false;
      setSelecting(false);
      fullRefreshRef.current = true;
    }
  }

  async function saveSettings(showConfirmation = true) {
    const bridge = api();
    if (!bridge?.imaging_save_settings || busy || selectingRef.current || commandPendingRef.current) return null;
    if (!derivativesDir.trim() || !bidsOutputDir.trim()) return null;
    selectingRef.current = true;
    mutationGenerationRef.current += 1;
    setSelecting(true);
    try {
      const state = checkImagingRequest(await bridge.imaging_save_settings({
        dicom_input_dirs: dicomSources,
        nifti_input_dirs: niftiSources,
        derivatives_dir: derivativesDir,
        bids_output_dir: bidsOutputDir,
      }));
      outputSettingsDirtyRef.current = false;
      applyState(state);
      if (showConfirmation) alert("Imaging folder settings were saved successfully.");
      return state;
    } catch (error) {
      appendLog(String(error));
      alert(String(error.message || error));
      return null;
    } finally {
      selectingRef.current = false;
      setSelecting(false);
      fullRefreshRef.current = true;
    }
  }

  async function loadBidsState() {
    const bridge = api();

    if (!bridge?.imaging_bids_get_state) {
      setBidsState(null);
      return;
    }

    try {
      const state = await bridge.imaging_bids_get_state();
      const records = state?.records ?? [];
      bidsRecordsRef.current = records;
      setBidsState(state);
      setAcceptedImages(records);
      setHeldImageCount(Number(state?.held_count ?? 0));

      if (records.length > 0) {
        const allCompleted = records.every(
          record => record.record_state === "completed_recorded"
        );

        const hasRealProblem = records.some(record =>
          [
            "output_record_deleted",
            "recorded_export_missing",
          ].includes(record.record_state)
        );

        setProcessStages(current => ({
          ...current,
          metadata_bids: allCompleted
            ? "complete"
            : hasRealProblem
              ? "failed"
              : "running",
        }));
      } else {
        setProcessStages(current => ({
          ...current,
          metadata_bids: "not_started",
        }));
      }
    } catch (error) {
      bidsRecordsRef.current = [];
      setBidsState(null);
      appendLog(String(error));
      alert(String(error));
    }
  }

  async function loadAcceptedImages() {
    const bridge = api();

    if (!bridge?.imaging_get_accepted_files) {
      setAcceptedImages([]);
      setHeldImageCount(0);
      return;
    }

    try {
      const result = await bridge.imaging_get_accepted_files();
      setAcceptedImages(result?.files ?? []);
      setHeldImageCount(Number(result?.held_count ?? 0));
    } catch (error) {
      setAcceptedImages([]);
      setHeldImageCount(0);
      appendLog(String(error));
    }
  }

  async function openDwiPanel() {
    if (busy || selectingRef.current || commandPendingRef.current) return;
    commandPendingRef.current = true;
    mutationGenerationRef.current += 1;
    setDwiPanel(true);
    setDwiLoading(true);
    setDwiError("");
    setDwiCandidates(null);
    setDwiPrimary("");
    setDwiRoles({});
    setDwiPlans({});
    setDwiPage(0);
    setDwiFilter("relevant");
    setDwiConfirmPair(false);
    setDwiConfirmReverseB0(false);
    try {
      const bridge = api();
      if (!bridge?.imaging_dwi_candidates) throw new Error("DWI correction is unavailable in this build.");
      const result = checkImagingRequest(await bridge.imaging_dwi_candidates());
      setDwiCandidates(result);
      setDwiPrimary(result.candidates.find(c => c.primary_ready)?.value || "");
    } catch (error) {
      setDwiError(String(error?.message || error));
    } finally {
      setDwiLoading(false);
      commandPendingRef.current = false;
      fullRefreshRef.current = true;
    }
  }

  // Derive recommendations from the evidence, not from overrides.
  // Overrides affect workflow choices, never scientific eligibility.
  const dwiRows = dwiCandidates?.candidates ?? [];
  const roleFor = row => dwiRoles[row.value] || row.role;
  const dwiSelected = dwiRows.find(row => row.value === dwiPrimary);
  const dwiPlan = dwiPlans[dwiPrimary] || {};
  const shellSummary = dwiSelected?.shell_summary;
  const shellMode = dwiPlan.shellMode || "auto";
  const shellManual = dwiPlan.shellRange ?? String(shellSummary?.recommended_range ?? 50);
  const shellRange = shellMode === "manual" ? Number(shellManual) : shellSummary?.recommended_range;
  const shellValid = Boolean(shellSummary && Number.isInteger(shellRange) && shellRange >= 1 &&
    shellRange <= shellSummary.max_manual_range && shellSummary.min_weighted !== null &&
    shellSummary.min_weighted - shellSummary.max_baseline > shellRange);
  const shellNeedsConfirm = shellMode === "manual" || shellRange !== shellSummary?.default_range;
  const shellCanRun = shellValid && (!shellNeedsConfirm || dwiPlan.confirmShells === true);
  const shellLabels = {single_shell:"Likely single-shell", multi_shell:"Likely multi-shell",
    uncertain:"Shell pattern needs review", baseline_only:"Baseline only"};
  const dwiReferences = (dwiSelected?.references || []).filter(ref => {
    const row = dwiRows.find(item => item.value === ref.value);
    return row && roleFor(row) !== "ignore" && (
      roleFor(row) === "reference" || (!ref.requires_b0_confirmation && ["primary", "review"].includes(roleFor(row)))
    );
  });
  const dwiVerifiedReferences = dwiReferences.filter(ref => !ref.requires_b0_confirmation);
  const dwiRecommended = dwiSelected?.primary_ready ? (dwiVerifiedReferences.length ? "topup_eddy" : "eddy_only") : "skip";
  const dwiMode = dwiPlan.mode && dwiPlan.mode !== "auto" ? dwiPlan.mode : dwiRecommended;
  const dwiReverse = dwiPlan.reverse !== undefined ? dwiPlan.reverse :
    dwiVerifiedReferences.length === 1 ? dwiVerifiedReferences[0].value : "";
  const dwiReference = dwiReferences.find(ref => ref.value === dwiReverse);
  const dwiCanRun = Boolean(dwiCandidates?.available && dwiSelected?.primary_ready &&
    roleFor(dwiSelected) === "primary" && dwiMode !== "skip" && dwiConfirmPair && shellCanRun &&
    (dwiMode === "eddy_only" || (dwiMode === "topup_eddy" && dwiCandidates.topup_ready &&
      dwiReference && (!dwiReference.requires_b0_confirmation || dwiConfirmReverseB0))));
  const dwiCounts = {
    diffusion: dwiRows.filter(r => r.classification === "diffusion").length,
    reference: dwiRows.filter(r => r.classification === "baseline").length,
    attention: dwiRows.filter(r => ["possible_diffusion", "unknown"].includes(r.classification) ||
      (r.classification === "diffusion" && !r.primary_ready)).length,
    other: dwiRows.filter(r => r.classification === "no_evidence").length,
  };
  const dwiVisibleRows = dwiRows.filter(row => dwiFilter === "all" ||
    (dwiFilter === "relevant" && (row.classification !== "no_evidence" || dwiRoles[row.value])) ||
    (dwiFilter === "attention" && (["possible_diffusion", "unknown"].includes(row.classification) ||
      (row.classification === "diffusion" && !row.primary_ready))) ||
    (dwiFilter === "other" && row.classification === "no_evidence"));
  const dwiPageCount = Math.max(1, Math.ceil(dwiVisibleRows.length / 25));
  const dwiShownPage = Math.min(dwiPage, dwiPageCount - 1);
  const dwiRoleLabels = {primary:"Primary DWI", reference:"Baseline / reverse reference", review:"Needs review", other:"Not diffusion", ignore:"Ignore"};
  const dwiClassLabels = {diffusion:"DWI detected", baseline:"Baseline candidate", possible_diffusion:"Possible diffusion", unknown:"Unable to classify", no_evidence:"No diffusion evidence"};
  const dwiMethodLabels = {topup_eddy:"TOPUP + EDDY", eddy_only:"EDDY only", reference:"Reference only", review:"Needs review", skip:"Skip"};
  function resetDwiConfirmation() {
    setDwiConfirmPair(false);
    setDwiConfirmReverseB0(false);
  }
  function updateDwiRole(row, role) {
    setDwiRoles(current => ({...current, [row.value]:role}));
    resetDwiConfirmation();
    if (role === "primary") setDwiPrimary(row.value);
    else if (row.value === dwiPrimary) setDwiPrimary("");
  }
  function updateDwiPlan(patch) {
    setDwiPlans(current => ({...current, [dwiPrimary]:{...current[dwiPrimary], ...patch}}));
    resetDwiConfirmation();
  }

  async function runOperation(operation) {
    const bridge = api();

    if (!bridge?.imaging_run_operation) {
      alert("The Imaging Python bridge is unavailable.");
      return;
    }

    if (busy || selectingRef.current || commandPendingRef.current) return;
    if (operation === "dwi" && !dwiCanRun) return;
    commandPendingRef.current = true;
    mutationGenerationRef.current += 1;
    const trackedOperation = [
      "prepare",
      "scrub",
      "dwi",
      "deface",
      "review",
      "bids",
    ].includes(operation);

    const stageKey = operation === "bids"
      ? "metadata_bids"
      : operation;

    try {
      if (trackedOperation) {
        setProcessStages(current => ({
          ...current,
          [stageKey]: "running",
        }));
        setActiveOperation(
          ["prepare", "scrub", "dwi", "deface"].includes(operation)
            ? operation
            : ""
        );
      }

      if (operation === "prepare" || operation === "scrub") { setDwiPanel(false); setDwiCandidates(null); }
      setBusy(operation !== "review");
      setStatus(`Starting: ${operation}`);

      const result = checkImagingRequest(await bridge.imaging_run_operation({
        operation,
        dicom_input_dirs: dicomSources,
        nifti_input_dirs: niftiSources,
        derivatives_dir: derivativesDir,
        bids_output_dir: bidsOutputDir,
        overwrite,
        dwi_mode: dwiMode,
        dwi_primary: dwiPrimary,
        dwi_reverse: dwiReverse,
        dwi_selection_context: dwiCandidates?.selection_context,
        dwi_confirm_pair: dwiConfirmPair,
        dwi_confirm_reverse_b0: dwiConfirmReverseB0,
        dwi_shell_mode: shellMode,
        dwi_shell_range: shellMode === "manual" ? shellRange : null,
        dwi_confirm_shells: dwiPlan.confirmShells === true,
        dwi_deface_corrected: dwiDefaceCorrected,
      }));

      if (result?.log) {
        appendLog(result.log);
      }

      if (result?.status) {
        setStatus(result.status);
      }

      if (result?.process_stages) {
        setProcessStages(current => ({
          ...current,
          ...result.process_stages,
        }));
      }

      if (typeof result?.active_operation === "string") {
        setActiveOperation(result.active_operation);
      }

      if (result?.state === "running") {
        setBusy(true);
      } else if (operation !== "review") {
        const state = await bridge.imaging_get_state?.();

        if (state) {
          applyState(state);
        } else {
          setBusy(false);
        }
      }

      if (operation === "review" && result?.ok !== false) {
        setBusy(false);
        setActiveOperation("");
        setView("review");
      }

      if (operation === "bids" && result?.ok !== false) {
        setBusy(false);
        setAcceptedImages(result?.accepted_files ?? []);
        setHeldImageCount(Number(result?.held_count ?? 0));
        setView("metadata");
      }
    } catch (error) {
      if (trackedOperation && !error.imagingConflict) {
        setProcessStages(current => ({
          ...current,
          [stageKey]: "failed",
        }));
      }

      setBusy(false);
      setActiveOperation("");
      setStatus(error.imagingConflict ? "Imaging request deferred — try again" : `Failed: ${operation}`);
      appendLog(String(error));
      alert(String(error));

      try {
        const state = await bridge.imaging_get_status?.();
        if (state) applyState(state);
      } catch (refreshError) {
        appendLog(String(refreshError));
      }
    } finally {
      commandPendingRef.current = false;
      fullRefreshRef.current = true;
    }
  }

  async function stopOperation() {
    const bridge = api();

    if (!bridge?.imaging_stop_operation) {
      return;
    }

    if (commandPendingRef.current || selectingRef.current) {
      alert("Imaging is still preparing the current request. Try stopping again when it is running.");
      return;
    }
    commandPendingRef.current = true;
    mutationGenerationRef.current += 1;
    try {
      const result = checkImagingRequest(await bridge.imaging_stop_operation());

      if (result?.cleanup_message) {
        appendLog(result.cleanup_message);
      }

      if (result?.process_stages) {
        setProcessStages(current => ({
          ...current,
          ...result.process_stages,
        }));
      }

      setStatus(result?.status || "Stopped");
      setBusy(Boolean(result?.process_running));
      setActiveOperation(result?.active_operation ?? "");

      const state = await bridge.imaging_get_state?.();

      if (state) {
        applyState(state);
      }
    } catch (error) {
      appendLog(String(error));
      alert(String(error.message || error));
    } finally {
      commandPendingRef.current = false;
      fullRefreshRef.current = true;
    }
  }

  const dicomStudyCount = dicomSources.length;
  const niftiStudyCount = niftiSources.length;
  const selectedStudyCount = dicomStudyCount + niftiStudyCount;
  const selectionBlocked = !!selectionUsage?.over_limit || !!selectionUsage?.error;
  const gb = bytes => (Number(bytes || 0) / 1e9).toFixed(2);

  const workflowCompletion = useMemo(() => ({
    1: selectedStudyCount > 0 && !selectionBlocked,
    2: Boolean(derivativesDir.trim() && bidsOutputDir.trim()),
    3: ["prepare", "scrub", "deface"].every(key => processStages[key] === "complete"),
    4: processStages.review === "complete",
    5: processStages.metadata_bids === "complete",
  }), [
    selectedStudyCount,
    selectionBlocked,
    derivativesDir,
    bidsOutputDir,
    processStages.prepare,
    processStages.scrub,
    processStages.deface,
    processStages.review,
    processStages.metadata_bids,
  ]);

  if (view === "home") {
    return (
      <div>
        <div className={styles.localTopbar}>
          <button
            className={styles.localBack}
            onClick={onBack}
          >
            <ArrowLeft size={16} />
            Home
          </button>

          <span className={styles.localBreadcrumbChevron}>
            ›
          </span>

          <span className={styles.localBreadcrumbCurrent}>
            Imaging
          </span>
        </div>

        <header className={styles.homeHeading}>
          <span>IMAGING PIPELINE</span>
          <h1>Prepare imaging data for research use</h1>
          <p>
            Convert DICOM to NIfTI, prepare existing NIfTI inputs, scrub headers,
            deface images, review the results, and convert accepted files to BIDS.
          </p>
        </header>

        {completionNotice && (
          <section className={styles.completionBanner}>
            <CheckCircle2 size={22} strokeWidth={2} />
            <div>
              <strong>Imaging workflow complete</strong>
              <span>
                De-identification review, metadata validation, and BIDS export completed successfully.
              </span>
            </div>
          </section>
        )}

        <div className={styles.homeCards}>
          <button onClick={showImagingProcessing}>
            <Images size={28} />
            <strong>Process imaging data</strong>
            <span>Open the complete five-step Imaging DeID workflow.</span>
          </button>

          <button onClick={onPatientReview}>
            <Database size={28} />
            <strong>Review patient data</strong>
            <span>Review locally stored imaging and metadata records by patient.</span>
          </button>
        </div>
      </div>
    );
  }

  if (view === "review") {
    return (
      <ImagingReview
        siteId={siteId}
        onBack={showImagingProcessing}
        onHome={onHome}
        onProcessImaging={showImagingProcessing}
        onPatientReview={onPatientReview}
        stageState={processStages.review}
        completedSteps={workflowCompletion}
        onStateRefresh={loadState}
        onReviewSummary={({ total, accepted }) => {
          setProcessStages(current => ({
            ...current,
            review: total > 0 && accepted === total ? "complete" : "not_started",
          }));
        }}
        onContinue={() => {
          setOpenSection(5);
          setView("metadata");
        }}
      />
    );
  }

  if (view === "metadata") {
    return (
      <ImagingBidsStep
        siteId={siteId}
        bidsState={bidsState}
        overwrite={overwrite}
        onBack={() => setView("review")}
        onHome={onHome}
        onProcessImaging={showImagingProcessing}
        onPatientReview={onPatientReview}
        onReload={loadBidsState}
        onLog={appendLog}
        stageState={processStages.metadata_bids}
        completedSteps={workflowCompletion}
        onStateRefresh={loadState}
        resumeState={resumeBidsState}
        autoValidate={autoValidateBids}
        onCreateClinicalAssessment={onCreateClinicalAssessment}
        attentionSourceKey={attentionSourceKey}
        attentionRecordId={attentionRecordId}
      />
    );
  }

  return (
    <Shell
      title="Process Imaging"
      siteId={siteId}
      onBack={showImagingHome}
      backLabel="Imaging"
      currentLabel="Process Imaging"
      onHome={onHome}
      onProcessImaging={showImagingProcessing}
      onPatientReview={onPatientReview}
      subtitle="De-identify and prepare MRI or CT data for CoCANoT. Follow the steps below to select your data, run the de-identification pipeline, and export BIDS-formatted output."
    >
      <WorkflowStepper current={openSection} completed={workflowCompletion} />

      <WorkflowSection
        number={1}
        complete={workflowCompletion[1]}
        title="Select imaging data"
        subtitle="Add DICOM or NIfTI files and/or folders to include in this session."
        open={openSection === 1}
        onToggle={() => setOpenSection(1)}
      >
        <div className={styles.uploadGrid}>
          <UploadCard
            title="Add DICOM files or folders"
            description="Select DICOM files or a directory containing DICOM studies."
            onChooseFiles={() => chooseSource("dicom", "files")}
            onChooseFolder={() => chooseSource("dicom", "folders")}
            disabled={busy || selecting}
          />

          <UploadCard
            title="Add NIfTI files or folders"
            description="Select NIfTI files or a directory containing NIfTI images."
            onChooseFiles={() => chooseSource("nifti", "files")}
            onChooseFolder={() => chooseSource("nifti", "folders")}
            disabled={busy || selecting}
          />
        </div>

        {selecting && <p role="status">Checking selected imaging data…</p>}
        {selectionUsage && (
          <div className={styles.awarenessNotice} role="status">
            <Database size={18} />
            <div style={{ flex: 1 }}>
              <strong>{selectionUsage.error ? "Unable to check selection" :
                `${gb(selectionUsage.total_bytes)} / ${gb(selectionUsage.limit_bytes)} GB selected`}</strong>
              {!selectionUsage.error && <>
                <progress aria-label="Combined imaging session size" style={{ width: "100%" }}
                  max={selectionUsage.limit_bytes} value={Math.min(selectionUsage.total_bytes, selectionUsage.limit_bytes)} />
                <span>DICOM: {gb(selectionUsage.dicom_bytes)} GB · NIfTI: {gb(selectionUsage.nifti_bytes)} GB</span>
              </>}
              {selectionUsage.error ? <span>{selectionUsage.error}. Remove inaccessible sources before continuing.</span> :
                selectionBlocked ? <span>Session limit exceeded. Remove sources to continue; keep complete DICOM series together.</span> :
                selectionUsage.total_bytes >= selectionUsage.warning_bytes ?
                  <span>Large dataset selected. Images will be processed one at a time.</span> :
                  <span>Combined limit applies to all selected files and folders.</span>}
            </div>
          </div>
        )}
        <div className={styles.selectedSummary}>
          <div className={styles.summaryIcon}><Database size={24} strokeWidth={1.8} /></div>
          <div className={styles.summaryCopy}>
            <strong>Selected data</strong>
            <span>
              {dicomStudyCount} DICOM source{dicomStudyCount === 1 ? "" : "s"}
              <span className={styles.summaryDivider}>|</span>
              {niftiStudyCount} NIfTI source{niftiStudyCount === 1 ? "" : "s"}
            </span>
          </div>

          <details className={styles.selectedDetails}>
            <summary>View Selected Data</summary>
            <div className={styles.selectedDetailsBody}>
              <SelectedSourceList
                title="DICOM sources"
                sources={dicomSources}
                selected={selectedDicom}
                setSelected={setSelectedDicom}
                remove={() => removeSources("dicom")}
              />

              <SelectedSourceList
                title="NIfTI sources"
                sources={niftiSources}
                selected={selectedNifti}
                setSelected={setSelectedNifti}
                remove={() => removeSources("nifti")}
              />

              <RawFileTable title="Raw DICOM Files" rows={rawDicom} />
              <RawFileTable title="Raw NIfTI Files" rows={rawNifti} />
            </div>
          </details>
        </div>

        <div className={styles.sectionActions}>
          <div />
          <button
            className={styles.ctaButton}
            disabled={busy || selecting || selectionBlocked || selectedStudyCount === 0}
            onClick={() => setOpenSection(2)}
          >
            Continue to Output Folders <ArrowRight size={16} />
          </button>
        </div>
      </WorkflowSection>

      <WorkflowSection
        number={2}
        complete={workflowCompletion[2]}
        title="Set output folders"
        subtitle="Choose where to save processed files. A derivatives folder is required before processing can begin."
        open={openSection === 2}
        onToggle={() => setOpenSection(2)}
      >
        <div className={styles.outputCardGrid}>
          <FolderField
            label="Derivatives output folder"
            value={derivativesDir}
            onChange={value => {
              outputSettingsDirtyRef.current = true;
              setDerivativesDir(value);
            }}
            onBrowse={() => browseOutput("derivatives")}
            disabled={busy}
          />

          <div className={styles.infoStrip}>
            The derivatives folder will contain converted_nifti, scrubbed_header,
            scrubbed_defaced, logs, and imaging_review_state.json.
          </div>

          <FolderField
            label="Final output folder"
            value={bidsOutputDir}
            onChange={value => {
              outputSettingsDirtyRef.current = true;
              setBidsOutputDir(value);
            }}
            onBrowse={() => browseOutput("bids")}
            disabled={busy}
          />

          <div className={styles.infoStrip}>
            The final de-identified file and associated metadata will be stored here
            in a BIDS-compatible format.
          </div>
        </div>

        <div className={styles.sectionActions}>
          <button
            className={styles.secondaryButton}
            disabled={busy}
            onClick={() => saveSettings(true)}
          >
            Save Folder Settings
          </button>

          <button
            className={styles.ctaButton}
            disabled={!derivativesDir || !bidsOutputDir}
            onClick={() => setOpenSection(3)}
          >
            Continue to Process & Review <ArrowRight size={16} />
          </button>
        </div>
      </WorkflowSection>

      <WorkflowSection
        number={3}
        complete={workflowCompletion[3]}
        title="Process imaging data"
        subtitle="Prepare, scrub, optionally correct diffusion images, and deface the selected imaging data."
        open={openSection === 3}
        onToggle={() => setOpenSection(3)}
      >
        {awareness.source === "manifest" &&
          [processStages.prepare, processStages.scrub, processStages.deface].some(
            stage => stage === "complete"
          ) && (
            <div className={styles.awarenessNotice}>
              <Database size={18} strokeWidth={1.8} />
              <div>
                <strong>Existing processing verified</strong>
                <span>
                  {awareness.note ||
                    "CoCANoT verified the existing derivative outputs for the current imaging selection."}
                </span>
              </div>
            </div>
          )}

        {awareness.source === "detected" && (
          <div className={styles.awarenessNotice}>
            <Database size={18} strokeWidth={1.8} />
            <div>
              <strong>Existing outputs matched</strong>
              <span>
                {awareness.note || "CoCANoT matched existing outputs to the current selected NIfTI data."}
              </span>
            </div>
          </div>
        )}

        <ProcessProgress
          stages={processStages}
          activeOperation={activeOperation}
        />

        <p>Images are processed one at a time. CoCANoT checks available memory and disk space and limits supported processing threads automatically.</p>
        <div className={styles.processGrid}>
          <ProcessAction
            step="3A"
            title="Prepare NIfTI"
            description="Convert selected DICOM inputs and stage existing NIfTI files."
            state={processStages.prepare}
            disabled={busy || selecting || selectionBlocked}
            onClick={() => runOperation("prepare")}
          />

          <ProcessAction
            step="3B"
            title="Scrub Headers"
            description="Remove identifying values from staged NIfTI headers."
            state={processStages.scrub}
            disabled={busy || selecting || selectionBlocked || processStages.prepare !== "complete"}
            onClick={() => runOperation("scrub")}
          />

          <ProcessAction
            step="3C"
            title="Diffusion Correction (Optional)"
            description="Use FSL TOPUP + EDDY or EDDY only. Skip for ordinary de-identification."
            state={processStages.dwi}
            disabled={busy || selecting || selectionBlocked || processStages.scrub !== "complete"}
            onClick={openDwiPanel}
          />
          <ProcessAction
            step="3D"
            title="Deface"
            description="Create defaced copies for imaging review."
            state={processStages.deface}
            disabled={busy || selecting || selectionBlocked || processStages.scrub !== "complete"}
            onClick={() => runOperation("deface")}
          />

        </div>

        {dwiPanel && (
          <section className={styles.rawPanel} aria-label="Optional diffusion correction">
            <div className={styles.dwiPanelHeading}>
              <div><h3>Diffusion detection & correction</h3><p className={styles.muted}>Screening uses image headers and gradient sidecars. Recommendations indicate eligibility, not measured distortion or a requirement to correct.</p></div>
              <button type="button" className={styles.secondaryButton} disabled={busy || selecting || dwiLoading} onClick={openDwiPanel}>Rescan</button>
            </div>
            {dwiLoading && <p role="status">Screening prepared acquisitions and checking FSL tools…</p>}
            {dwiError && <p role="alert">{dwiError}</p>}
            {dwiCandidates && <>
              <div className={styles.dwiSummary}>
                <div><strong>{dwiCounts.diffusion}</strong><span>DWI detected</span></div>
                <div><strong>{dwiCounts.reference}</strong><span>Baseline candidates</span></div>
                <div><strong>{dwiCounts.attention}</strong><span>Need review</span></div>
                <div><strong>{dwiCounts.other}</strong><span>No diffusion evidence</span></div>
              </div>
              {dwiCandidates.unverified_selection ? <p role="status">No verified prepared images could be associated with this selection. Re-run preparation and scrubbing. This is not a negative diffusion result.</p> :
                dwiCounts.diffusion === 0 && dwiCounts.reference === 0 && dwiCounts.attention === 0 &&
                <p role="status">No diffusion-specific evidence was found in the screened files. Step 3C is not applicable unless you identify a relevant acquisition. Continue directly to Step 3D.</p>}
              {!dwiCandidates.available && <p role="status">{dwiCandidates.reason} Detection and manual review are still available; correction is disabled.</p>}
              {dwiCandidates.available && !dwiCandidates.topup_ready && <p>TOPUP is unavailable. You may explicitly choose EDDY only or skip correction; there is no automatic fallback.</p>}
              <div className={styles.dwiPanelHeading}>
                <label className={styles.field}><span>Show acquisitions</span>
                  <select value={dwiFilter} disabled={busy} onChange={e => {setDwiFilter(e.target.value); setDwiPage(0);}}>
                    <option value="relevant">Diffusion & review candidates</option>
                    <option value="attention">Needs review</option>
                    <option value="other">No diffusion evidence</option>
                    <option value="all">All screened files</option>
                  </select>
                </label>
                <span className={styles.muted}>{dwiVisibleRows.length} shown of {dwiRows.length} screened</span>
              </div>
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead><tr><th>Acquisition</th><th>Detected type / evidence</th><th>Recommendation</th><th>Manual role</th></tr></thead>
                  <tbody>
                    {dwiVisibleRows.slice(dwiShownPage*25, (dwiShownPage+1)*25).map(row => (
                      <tr key={row.value} className={row.value === dwiPrimary ? styles.dwiSelectedRow : ""}>
                        <td className={styles.dwiFilename}><strong title={row.value}>{row.value.split(/[\\/]/).pop()}</strong><div className={styles.mutedSmall}>{row.volumes ?? "?"} volumes · {row.b0_count ?? "?"} baseline · {row.weighted_count ?? "?"} weighted</div>{row.shell_summary && <div className={styles.mutedSmall}>{shellLabels[row.shell_summary.kind]}</div>}</td>
                        <td><strong>{dwiClassLabels[row.classification]}</strong>
                          <div className={styles.mutedSmall}>{row.evidence.join(" · ")}</div>
                          {row.phase_encoding && <div className={styles.mutedSmall}>PE {row.phase_encoding} · {row.readout_time} s readout</div>}
                          {row.issues.length > 0 && <details><summary>{row.issues.length} note(s)</summary>{row.issues.map((issue,i)=><p key={i}>{issue}</p>)}</details>}
                        </td>
                        <td>{dwiMethodLabels[row.recommendation]}{row.references.length > 0 && <div className={styles.mutedSmall}>{row.references.filter(r=>!r.requires_b0_confirmation).length} validated b0 candidate(s)</div>}</td>
                        <td><select aria-label={"Role for "+row.value} value={roleFor(row)} disabled={busy} onChange={e=>updateDwiRole(row,e.target.value)}>
                          {Object.entries(dwiRoleLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
                        </select>
                        {dwiRoles[row.value] && <button type="button" className={styles.secondaryButton} disabled={busy} onClick={()=>{setDwiRoles(current=>{const next={...current};delete next[row.value];return next;}); resetDwiConfirmation();}}>Reset role</button>}
                        {roleFor(row)==="primary" && <button type="button" className={styles.secondaryButton} disabled={busy} onClick={()=>{setDwiPrimary(row.value);resetDwiConfirmation();}}>Configure</button>}
                        </td>
                      </tr>
                    ))}
                    {dwiVisibleRows.length === 0 && <tr><td colSpan={4}>No acquisitions in this view.</td></tr>}
                  </tbody>
                </table>
              </div>
              {dwiPageCount > 1 && <div className={styles.sectionActions}>
                <button type="button" className={styles.secondaryButton} disabled={dwiShownPage===0} onClick={()=>setDwiPage(dwiShownPage-1)}>Previous</button>
                <span>Page {dwiShownPage+1} of {dwiPageCount}</span>
                <button type="button" className={styles.secondaryButton} disabled={dwiShownPage+1===dwiPageCount} onClick={()=>setDwiPage(dwiShownPage+1)}>Next</button>
              </div>}
              <div className={styles.dwiConfiguration}>
                <h4>Configure one acquisition</h4>
                <p className={styles.muted}>Manual roles and methods are editable for this scan. They cannot bypass gradient, geometry, or acquisition-parameter validation.</p>
                <label className={styles.field}><span>Primary diffusion acquisition</span>
                  <select value={dwiPrimary} disabled={busy} onChange={e=>{setDwiPrimary(e.target.value);resetDwiConfirmation();}}>
                    <option value="">Select a primary DWI…</option>
                    {dwiRows.filter(r=>roleFor(r)==="primary").map(r=><option key={r.value} value={r.value}>{r.value.split(/[\\/]/).pop()}{r.primary_ready?"":" — needs review"}</option>)}
                  </select>
                </label>
                {dwiSelected && <>
                  {!dwiSelected.primary_ready && <p role="alert">This file is not correction-ready. {dwiSelected.issues.join(" ")}</p>}
                  <label className={styles.field}><span>Correction method</span>
                    <select value={dwiPlan.mode || "auto"} disabled={busy} onChange={e=>updateDwiPlan({mode:e.target.value})}>
                      <option value="auto">Auto — {dwiMethodLabels[dwiRecommended]}</option>
                      <option value="topup_eddy">TOPUP + EDDY</option>
                      <option value="eddy_only">EDDY only</option>
                      <option value="skip">Skip correction</option>
                    </select>
                  </label>
                  {dwiMode==="eddy_only" && <p className={styles.muted}>EDDY only does not correct susceptibility distortion.</p>}
                  {dwiMode==="topup_eddy" && <>
                    <label className={styles.field}><span>Reverse phase-encoded reference</span>
                      <select value={dwiReverse} disabled={busy} onChange={e=>updateDwiPlan({reverse:e.target.value})}>
                        <option value="">Choose matching reference…</option>
                        {dwiReferences.map(r=><option key={r.value} value={r.value}>{r.value}{r.requires_b0_confirmation?" — confirm b=0":""}</option>)}
                      </select>
                    </label>
                    {dwiReferences.length===0 && <p>No compatible reference is selected. To nominate a single-volume reference with no gradients, set its role to Baseline / reverse reference in the table. Only compatible geometry and phase encoding are accepted.</p>}
                    {dwiReference?.requires_b0_confirmation && <label className={styles.checkbox}>
                      <input type="checkbox" checked={dwiConfirmReverseB0} disabled={busy} onChange={e=>{setDwiConfirmReverseB0(e.target.checked);setDwiConfirmPair(false);}}/>
                      I confirm this single-volume reference is genuinely b=0.
                    </label>}
                  </>}
                  {dwiMode!=="skip" && shellSummary && <section className={styles.shellCard} aria-label="Diffusion shell settings">
                    <div className={styles.shellHeading}>
                      <div><h4>Diffusion shells</h4><p className={styles.muted}>{shellLabels[shellSummary.kind]} · estimated from original b-values</p></div>
                      <span className={styles.shellTag}>{shellSummary.baseline_count} baseline · {shellSummary.weighted_count} weighted</span>
                    </div>
                    <div className={styles.shellGroups}>
                      {shellSummary.shells.slice(0,8).map((group,i)=><div key={i}>
                        <span>Weighted group {i+1}</span>
                        <strong>b ≈ {Number(group.center.toFixed(1))}</strong>
                        <small>{group.min === group.max ? group.min : group.min+"–"+group.max} s/mm² · {group.count} volumes</small>
                      </div>)}
                      {shellSummary.shell_count>8 && <p className={styles.muted}>+{shellSummary.shell_count-8} additional groups</p>}
                    </div>
                    <details className={styles.shellDetails}>
                      <summary>View original b-value distribution ({shellSummary.distinct_count} distinct)</summary>
                      <div className={styles.shellDistribution}>
                        {shellSummary.distribution.map(item=><div key={item.b} className={styles.shellBarRow}>
                          <span>{item.b}</span><div className={styles.shellTrack}><div style={{width: (100*item.count/Math.max(1,...shellSummary.distribution.map(x=>x.count)))+"%"}}/></div><span>{item.count} vol.</span>
                        </div>)}
                        {shellSummary.distinct_count>shellSummary.distribution.length && <p>Showing first 100 distinct values. Inspect the original .bval file for the complete distribution.</p>}
                      </div>
                    </details>
                    <div className={styles.shellSetting}>
                      <label className={styles.field}><span>Shell tolerance (s/mm²)</span>
                        <select value={shellMode} disabled={busy} onChange={e=>updateDwiPlan({shellMode:e.target.value,confirmShells:false})}>
                          <option value="auto">{shellSummary.recommended_range==null ? "Recommended — review required" : "Recommended — "+shellSummary.recommended_range+" s/mm²"}</option>
                          <option value="manual">Manual adjustment</option>
                        </select>
                      </label>
                      {shellMode==="manual" && <label className={styles.field}><span>Custom tolerance (1–{shellSummary.max_manual_range})</span>
                        <input type="number" min={1} max={shellSummary.max_manual_range} step={1} value={shellManual} disabled={busy} onChange={e=>updateDwiPlan({shellRange:e.target.value,confirmShells:false})}/>
                      </label>}
                    </div>
                    <p className={styles.muted}>{shellSummary.reason}</p>
                    <p className={styles.muted}>EDDY normally uses 50 s/mm². A wider range can group nearby b-values but may merge distinct shells. The measured b-values are not changed, and EDDY's shell validation stays enabled.</p>
                    {!shellValid && <p role="alert">{shellMode==="auto" ? "No safe automatic range. Check the protocol, choose Manual adjustment, or skip." : "Enter a valid whole-number tolerance that does not overlap the baseline and weighted values."}</p>}
                    {shellValid && shellNeedsConfirm && <label className={styles.checkbox}>
                      <input type="checkbox" checked={dwiPlan.confirmShells===true} disabled={busy} onChange={e=>updateDwiPlan({confirmShells:e.target.checked})}/>
                      I checked the intended acquisition shells and approve this {shellRange} s/mm² tolerance.
                    </label>}
                  </section>}
                  {dwiMode!=="skip" && <label className={styles.checkbox}>
                    <input type="checkbox" checked={dwiConfirmPair} disabled={busy} onChange={e=>setDwiConfirmPair(e.target.checked)}/>
                    I confirm the inputs belong to the appropriate patient/session and the acquisition parameters are correct.
                  </label>}
                  <button type="button" className={styles.ctaButton} disabled={busy || selecting || selectionBlocked || dwiLoading || processStages.scrub!=="complete" || !dwiCanRun} onClick={()=>runOperation("dwi")}>Run selected correction</button>
                </>}
                <p className={styles.muted}>Experimental · CPU only · one acquisition at a time. Corrected outputs stay private pending defacing and review.</p>
              </div>
            </>}
            <button type="button" className={styles.secondaryButton} disabled={busy || dwiLoading} onClick={()=>setDwiPanel(false)}>Close / skip</button>
          </section>
        )}
        {processStages.dwi === "complete" && (
          <div className={styles.infoStrip}>
            <label className={styles.checkbox}>
              <input type="checkbox" checked={dwiDefaceCorrected} disabled={busy} onChange={e => setDwiDefaceCorrected(e.target.checked)}/>
              Also deface this session's corrected DWI during Step 3D (private output, not BIDS export).
            </label>
          </div>
        )}
        <div className={styles.processFooter}>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={overwrite}
              onChange={event => setOverwrite(event.target.checked)}
              disabled={busy}
            />
            Overwrite existing stage outputs or exact BIDS outputs
          </label>

          {busy && (
            <button className={styles.stopButtonInline} onClick={stopOperation}>
              Stop Current Process
            </button>
          )}
        </div>

        <div className={styles.statusPanel}>
          <div className={styles.statusHeader}>
            <div><strong>Pipeline status</strong><span>{status}</span></div>
            <button className={styles.logToggle} type="button"
              onClick={() => navigator.clipboard?.writeText(logs.length ? logs.join("\n") : "Dashboard ready.")}>
              Copy Recent
            </button>
          </div>
          <pre className={styles.log} style={{ userSelect: "text", WebkitUserSelect: "text" }}>
            {logs.length ? logs.join("\n") : "Dashboard ready."}
          </pre>
        </div>

        <div className={styles.sectionActions}>
          <div />
          <button
            className={styles.ctaButton}
            disabled={busy || processStages.deface !== "complete"}
            onClick={() => setOpenSection(4)}
          >
            Continue to Review <ArrowRight size={16} />
          </button>
        </div>
      </WorkflowSection>

      <WorkflowSection
        number={4}
        complete={workflowCompletion[4]}
        title="Review de-identification"
        subtitle="Compare the original and defaced images, then accept, replace, hold, or reject each image."
        open={openSection === 4}
        onToggle={() => setOpenSection(4)}
      >
        <WorkflowStatusCard
          title="Review processed images"
          description="Inspect the scrubbed headers and compare the original and defaced images before deciding which files can continue."
          state={processStages.review}
        />

        <div className={styles.sectionActions}>
          <button
            className={styles.secondaryButton}
            onClick={() => setOpenSection(3)}
          >
            Back to Processing
          </button>

          <button
            className={styles.ctaButton}
            disabled={busy || processStages.deface !== "complete"}
            onClick={() => runOperation("review")}
          >
            Open Imaging Review <ArrowRight size={16} />
          </button>
        </div>
      </WorkflowSection>

      <WorkflowSection
        number={5}
        complete={workflowCompletion[5]}
        title="Metadata & BIDS"
        subtitle="Add imaging metadata and create the final BIDS-compatible output."
        open={openSection === 5}
        onToggle={() => setOpenSection(5)}
      >
        <WorkflowStatusCard
          title="Complete metadata and export"
          description="Continue with images accepted during review, complete the dictionary-driven Imaging metadata, check for existing exports, and create the final BIDS-compatible output."
          state={processStages.metadata_bids}
        />

        <div className={styles.sectionActions}>
          <button
            className={styles.secondaryButton}
            onClick={() => setOpenSection(4)}
          >
            Back to Review
          </button>

          <button
            className={styles.ctaButton}
            disabled={busy || processStages.review !== "complete"}
            onClick={() => runOperation("bids")}
          >
            Open Metadata & BIDS <ArrowRight size={16} />
          </button>
        </div>
      </WorkflowSection>

      <section className={styles.statusPanel}>
        <div className={styles.statusHeader}>
          <div><strong>Pipeline Log</strong><span>Workflow processing and troubleshooting</span></div>
          <div className={styles.globalLogActions}>
            {globalLogOpen && (
              <button type="button" className={styles.logToggle}
                onClick={() => navigator.clipboard?.writeText(logs.length ? logs.join("\n") : "Dashboard ready.")}>
                Copy Recent
              </button>
            )}
            <button type="button" className={styles.logToggle}
              aria-expanded={globalLogOpen}
              onClick={() => setGlobalLogOpen(value => !value)}>
              {globalLogOpen ? "Hide Log" : "Show Log"}
            </button>
          </div>
        </div>
        {globalLogOpen && (
          <pre className={styles.log} style={{ userSelect: "text", WebkitUserSelect: "text" }}>
            {logs.length ? logs.join("\n") : "Dashboard ready."}
          </pre>
        )}
      </section>

      <div className={styles.supportBar}>
        <div className={styles.supportMessage}>
          <span className={styles.supportBulb}><CircleHelp size={18} strokeWidth={1.9} /></span>
          <strong>Need help?</strong>
          <span>Review the imaging workflow guidance or contact your CoCANoT support team.</span>
        </div>
      </div>
    </Shell>
  );
}

function WorkflowStepper({ current, completed = {} }) {
  const steps = [
    ["Select Data", 1],
    ["Set Output Folders", 2],
    ["Process", 3],
    ["Review", 4],
    ["Metadata & BIDS", 5],
  ];

  return (
    <div className={styles.stepper}>
      {steps.map(([label, number], index) => {
        const isComplete = Boolean(completed[number]);
        const isActive = number === current;

        return (
          <div className={styles.stepperItem} key={label}>
            <div
              className={`${styles.stepCircle} ${
                isComplete
                  ? styles.stepCircleDone
                  : isActive
                    ? styles.stepCircleActive
                    : ""
              }`}
            >
              {isComplete ? <Check size={15} strokeWidth={2.5} /> : number}
            </div>
            <span
              className={`${isActive ? styles.stepLabelActive : ""} ${
                isComplete ? styles.stepLabelDone : ""
              }`}
            >
              {label}
            </span>
            {index < steps.length - 1 && (
              <div
                className={`${styles.stepLine} ${
                  isComplete ? styles.stepLineDone : ""
                }`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function WorkflowSection({
  number,
  title,
  subtitle,
  open,
  complete = false,
  onToggle,
  children,
}) {
  return (
    <section
      className={`${styles.workflowSection} ${open ? styles.workflowSectionOpen : ""} ${
        complete ? styles.workflowSectionComplete : ""
      }`}
    >
      <button className={styles.workflowSectionHeader} onClick={onToggle}>
        <div className={`${styles.sectionNumber} ${complete ? styles.sectionNumberComplete : ""}`}>
          {complete ? <Check size={17} strokeWidth={2.5} /> : number}
        </div>
        <div className={styles.sectionTitleBlock}>
          <strong>{title}</strong>
          <span>{subtitle}</span>
        </div>

        {!open && (
          <span className={complete ? styles.sectionCompleteLabel : styles.goSection}>
            {complete ? "Complete" : "Go to Section"}
          </span>
        )}
        <ChevronDown className={`${styles.chevron} ${open ? styles.chevronOpen : ""}`} size={18} />
      </button>

      {open && <div className={styles.workflowSectionBody}>{children}</div>}
    </section>
  );
}

function UploadCard({
  title,
  description,
  onChooseFiles,
  onChooseFolder,
  disabled,
}) {
  return (
    <div className={styles.uploadCard}>
      <div className={styles.fileIcon}><Upload size={24} strokeWidth={1.8} /></div>
      <div className={styles.uploadCopy}>
        <strong>{title}</strong>
        <span>{description}</span>

        <div className={styles.uploadActions}>
          <button
            className={styles.uploadButton}
            disabled={disabled}
            onClick={onChooseFiles}
          >
            Choose Files…
          </button>

          <button
            className={styles.folderLinkButton}
            disabled={disabled}
            onClick={onChooseFolder}
          >
            Choose Folder…
          </button>
        </div>
      </div>
    </div>
  );
}

function SelectedSourceList({
  title,
  sources,
  selected,
  setSelected,
  remove,
}) {
  function toggle(index) {
    setSelected(current =>
      current.includes(index)
        ? current.filter(value => value !== index)
        : [...current, index]
    );
  }

  return (
    <section className={styles.compactSourcePanel}>
      <div className={styles.compactSourceHeader}>
        <strong>{title}</strong>
        <button
          className={styles.textButton}
          disabled={selected.length === 0}
          onClick={remove}
        >
          Remove selected
        </button>
      </div>

      <div className={styles.compactSourceList}>
        {!sources.length ? (
          <span className={styles.mutedSmall}>No sources added.</span>
        ) : (
          sources.map((source, index) => (
            <label key={`${source}-${index}`}>
              <input
                type="checkbox"
                checked={selected.includes(index)}
                onChange={() => toggle(index)}
              />
              <span>{source}</span>
            </label>
          ))
        )}
      </div>
    </section>
  );
}

function WorkflowStatusCard({ title, description, state = "not_started" }) {
  const stateLabel = {
    not_started: "Not started",
    running: "In progress",
    complete: "Completed",
    failed: "Needs attention",
    stopped: "Stopped",
  }[state] ?? "Not started";

  return (
    <div className={`${styles.workflowStatusCard} ${styles[`workflowStatusCard_${state}`] ?? ""}`}>
      <div className={`${styles.workflowStatusIcon} ${styles[`workflowStatusIcon_${state}`] ?? ""}`}>
        {state === "complete" ? (
          <CheckCircle2 size={20} strokeWidth={2} />
        ) : state === "running" ? (
          <RefreshCw className={styles.processSpinner} size={20} strokeWidth={2} />
        ) : (
          <span className={styles.workflowStatusDot} />
        )}
      </div>

      <div className={styles.workflowStatusCopy}>
        <div className={styles.workflowStatusTitleRow}>
          <strong>{title}</strong>
          <span className={`${styles.processState} ${styles[`processState_${state}`] ?? ""}`}>
            {state === "complete" && <CheckCircle2 size={14} />}
            {state === "running" && <RefreshCw className={styles.processSpinner} size={14} />}
            {stateLabel}
          </span>
        </div>
        <p>{description}</p>
      </div>
    </div>
  );
}

function ProcessProgress({ stages, activeOperation }) {
  const order = ["prepare", "scrub", "deface"];
  const labels = {
    prepare: "Prepare NIfTI",
    scrub: "Scrub Headers",
    dwi: "Optional Diffusion Correction",
    deface: "Deface",
  };

  const completedCount = order.filter(key => stages[key] === "complete").length;
  const activeIndex = activeOperation ? order.indexOf(activeOperation) : -1;
  const displayStep = activeIndex >= 0
    ? activeIndex + 1
    : Math.min(completedCount + 1, order.length);

  return (
    <div className={styles.processProgress}>
      <div className={styles.processProgressHeader}>
        <div>
          <strong>
            {activeOperation
              ? activeOperation === "dwi" ? "Step 3C: Optional Diffusion Correction" : `Step ${displayStep} of ${order.length}: ${labels[activeOperation]}`
              : `${completedCount} of ${order.length} required steps complete`}
          </strong>
          <span>
            {activeOperation
              ? "Processing is currently running."
              : completedCount === order.length
                ? "Processing is complete. Continue to image review."
                : "Complete each step in order before finalizing the export."}
          </span>
        </div>
        <span className={styles.processProgressCount}>
          {completedCount}/{order.length}
        </span>
      </div>

      <div className={styles.processProgressTrack}>
        <div
          className={styles.processProgressFill}
          style={{ width: `${(completedCount / order.length) * 100}%` }}
        />
      </div>
    </div>
  );
}

function ProcessAction({
  step,
  title,
  description,
  state = "not_started",
  disabled,
  onClick,
}) {
  const stateLabel = {
    not_started: "Not started",
    running: "In progress",
    complete: "Complete",
    failed: "Needs attention",
    stopped: "Stopped",
  }[state];

  return (
    <button
      className={`${styles.processAction} ${styles[`processAction_${state}`] ?? ""}`}
      disabled={disabled}
      onClick={onClick}
    >
      <div className={styles.processActionTop}>
        <span className={styles.processStep}>{step}</span>
        <span className={`${styles.processState} ${styles[`processState_${state}`] ?? ""}`}>
          {state === "complete" && <CheckCircle2 size={14} />}
          {state === "running" && <RefreshCw className={styles.processSpinner} size={14} />}
          {stateLabel}
        </span>
      </div>
      <strong>{title}</strong>
      <p>{description}</p>
      <span className={styles.processActionLabel}>
        {state === "complete"
          ? "Reprocess"
          : state === "failed" || state === "stopped"
            ? "Try again"
            : "Run"}
      </span>
      <ArrowRight className={styles.processArrow} size={17} />
    </button>
  );
}

function ImagingBidsStep({
  siteId,
  bidsState,
  overwrite,
  onBack,
  onHome,
  onProcessImaging,
  onPatientReview,
  onReload,
  onLog,
  stageState,
  completedSteps,
  onStateRefresh,
  resumeState,
  autoValidate,
  onCreateClinicalAssessment,
  attentionSourceKey,
  attentionRecordId,
}) {
  const [records, setRecords] = useState([]);
  const [showExported, setShowExported] = useState(true);
  const exportedCount = records.filter(record => record.record_state === "completed_recorded").length;
  const displayedRecords = records
    .filter(record => showExported || record.record_state !== "completed_recorded")
    .sort((a, b) =>
      Number(a.record_state === "completed_recorded") -
      Number(b.record_state === "completed_recorded")
    );
  const [rules, setRules] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [activeId, setActiveId] = useState("");
  const [draftMetadata, setDraftMetadata] = useState({});
  const [sidecarText, setSidecarText] = useState("{}");
  const [sidecarError, setSidecarError] = useState("");
  const [project, setProject] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [problems, setProblems] = useState([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const resumeAppliedRef = useRef(false);
  const autoValidateStartedRef = useRef(false);
  const attentionAppliedRef = useRef(false);

  useEffect(() => {
    setRules(bidsState?.rules ?? []);

    if (resumeState && !resumeAppliedRef.current) {
      const resumedRecords = Array.isArray(resumeState.records)
        ? resumeState.records
        : [];

      resumeAppliedRef.current = true;
      setRecords(resumedRecords);
      const firstReady = resumedRecords.find(r => r.record_state !== "completed_recorded");
      const resumeActive = resumedRecords.find(r => r.id === resumeState.activeId);
      setSelectedIds((resumeState.selectedIds ?? []).filter(id =>
        resumedRecords.some(r => r.id === id && r.record_state !== "completed_recorded")
      ));
      setActiveId((resumeActive?.record_state !== "completed_recorded" && resumeActive?.id) || firstReady?.id || "");
      setDraftMetadata({ ...(resumeState.draftMetadata ?? {}) });
      setSidecarText(JSON.stringify(resumeState.records?.find(r => r.id === resumeState.activeId)?.sidecar_metadata ?? {}, null, 2));
      setProject(resumeState.project ?? "");
      setProjectDescription(resumeState.projectDescription ?? "");
      setSessionId(resumeState.sessionId ?? "");
      return;
    }

    const nextRecords = bidsState?.records ?? [];
    setRecords(nextRecords);

    if (nextRecords.length > 0) {
      const firstReady = nextRecords.find(record => record.record_state !== "completed_recorded");
      const first = firstReady || nextRecords[0];
      setActiveId(first.id);
      setSelectedIds(firstReady ? [firstReady.id] : []);
      loadRecordIntoDraft(first);
    } else {
      setActiveId("");
      setSelectedIds([]);
      setDraftMetadata({});
      setSidecarText("{}");
      setProject("");
      setProjectDescription("");
      setSessionId("");
    }
  }, [bidsState, resumeState]);

  useEffect(() => {
    if (stageState === "complete") {
      onReload?.();
    }
  }, [stageState]);

  useEffect(() => {
    if (
      attentionAppliedRef.current ||
      records.length === 0 ||
      (!attentionSourceKey && !attentionRecordId)
    ) {
      return;
    }

    const target = records.find(record => {
      if (
        attentionSourceKey &&
        record.source_key === attentionSourceKey
      ) {
        return true;
      }

      if (!attentionRecordId) {
        return false;
      }

      return (
        String(
          record.cocanot_metadata?.["Image ID"] ?? ""
        ) === String(attentionRecordId) ||
        String(record.source_label ?? "") ===
          String(attentionRecordId)
      );
    });

    if (!target) {
      return;
    }

    attentionAppliedRef.current = true;
    setActiveId(target.id);
    setSelectedIds([target.id]);
    loadRecordIntoDraft(target);

    window.requestAnimationFrame(() => {
      document
        .getElementById("imaging-bids-editor")
        ?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
    });
  }, [
    attentionSourceKey,
    attentionRecordId,
    records,
  ]);

  useEffect(() => {
    if (
      !autoValidate ||
      autoValidateStartedRef.current ||
      records.length === 0 ||
      (resumeState && !resumeAppliedRef.current)
    ) {
      return;
    }

    autoValidateStartedRef.current = true;
    reviewAndConvert();
  }, [autoValidate, records]);

  function loadRecordIntoDraft(record) {
    setDraftMetadata({ ...(record?.cocanot_metadata ?? {}) });
    setSidecarText(JSON.stringify(record?.sidecar_metadata ?? {}, null, 2));
    setSidecarError("");
    setProject(record?.project ?? "");
    setProjectDescription(record?.project_description ?? "");
    setSessionId(record?.session_id ?? "");
  }

  function activeRecord() {
    return records.find(record => record.id === activeId) ?? null;
  }

  function selectRecord(record) {
    setActiveId(record.id);
    // Editing a row must not change which checkboxes are selected.
    loadRecordIntoDraft(record);
  }

  function toggleSelected(id) {
    setSelectedIds(current =>
      current.includes(id)
        ? current.filter(value => value !== id)
        : [...current, id]
    );
  }

  function persistRecordDraft(record) {
    const bridge = api();

    if (
      !record?.source_key ||
      !bridge?.imaging_bids_save_draft
    ) {
      return;
    }

    const isActive = record.id === activeId;

    bridge.imaging_bids_save_draft({
      source_key: record.source_key,
      include: Boolean(record.include),
      project: isActive
        ? project
        : record.project ?? "",
      project_description: isActive
        ? projectDescription
        : record.project_description ?? "",
      session_id: isActive
        ? sessionId
        : record.session_id ?? "",
      sidecar_metadata: isActive && isValidSidecarText() ? JSON.parse(sidecarText) : record.sidecar_metadata ?? {},
      cocanot_metadata: JSON.parse(
        JSON.stringify(
          isActive
            ? draftMetadata
            : record.cocanot_metadata ?? {}
        )
      ),
    }).catch(() => {});
  }

  function toggleInclude(id) {
    const record = records.find(
      item => item.id === id
    );

    if (!record) {
      return;
    }

    const updated = {
      ...record,
      include: !record.include,
    };

    setRecords(current =>
      current.map(item =>
        item.id === id
          ? updated
          : item
      )
    );

    if (updated.include) {
      setProblems(current =>
        current.filter(
          problem =>
            !String(problem).toLowerCase().includes(
              "choose at least one image to include"
            ) &&
            !String(problem).toLowerCase().includes(
              "include at least one image"
            )
        )
      );
    }

    persistRecordDraft(updated);
  }

  function setField(fieldName, value) {
    setDraftMetadata(current => ({
      ...current,
      [fieldName]: value,
    }));
  }

  function conditionMatches(rule) {
    if (!rule.required_if_field) {
      return true;
    }

    const current = draftMetadata[rule.required_if_field];
    const expected = rule.required_if_value;
    const operator = String(rule.required_if_operator ?? "").toLowerCase();

    const currentValues = Array.isArray(current)
      ? current.map(value => String(value).trim()).filter(Boolean)
      : [String(current ?? "").trim()].filter(Boolean);

    const expectedValues = Array.isArray(expected)
      ? expected.map(value => String(value).trim()).filter(Boolean)
      : [String(expected ?? "").trim()].filter(Boolean);

    const anyMatch = expectedValues.some(value =>
      currentValues.includes(value)
    );

    if (
      operator.includes("not") ||
      operator === "!=" ||
      operator === "not_equals"
    ) {
      return !anyMatch;
    }

    if (
      operator.includes("contain") ||
      operator === "in" ||
      operator === "equals" ||
      operator === "==" ||
      operator === "=" ||
      operator === ""
    ) {
      return anyMatch;
    }

    return anyMatch;
  }

  async function applyToSelected() {
    if (selectedIds.length === 0) {
      setProblems(["Select one or more images before applying metadata changes."]);
      return;
    }
    if (!isValidSidecarText()) {
      setProblems(["Fix the linked JSON metadata before applying changes."]);
      return;
    }
    const selected = new Set(selectedIds);
    const metadata = JSON.parse(JSON.stringify(draftMetadata));
    const linkedMetadata = JSON.parse(sidecarText);
    const updated = records.map(record =>
      selected.has(record.id)
        ? {
            ...record,
            project,
            project_description: projectDescription,
            session_id: sessionId,
            cocanot_metadata: JSON.parse(JSON.stringify(metadata)),
            sidecar_metadata: JSON.parse(JSON.stringify(linkedMetadata)),
            status: "Ready for validation",
          }
        : record
    );
    setRecords(updated);
    setProblems([]);

    // Persist only checked rows, sequentially to avoid concurrent edits
    // racing to rewrite the same on-disk imaging draft JSON.
    const bridge = api();
    if (bridge?.imaging_bids_save_draft) {
      try {
        setBusy(true);
        for (const record of updated.filter(record => selected.has(record.id))) {
          await bridge.imaging_bids_save_draft({
            source_key: record.source_key,
            include: Boolean(record.include),
            project: record.project ?? "",
            project_description: record.project_description ?? "",
            session_id: record.session_id ?? "",
            cocanot_metadata: record.cocanot_metadata ?? {},
            sidecar_metadata: record.sidecar_metadata ?? {},
          });
        }
      } catch (error) {
        setProblems([`Changes are shown locally but could not all be saved: ${String(error)}`]);
      } finally {
        setBusy(false);
      }
    }
  }

  function includeSelected(include) {
    const updatedRecords = records.map(record =>
      selectedIds.includes(record.id)
        ? { ...record, include }
        : record
    );

    setRecords(updatedRecords);

    if (
      include &&
      updatedRecords.some(record => Boolean(record.include))
    ) {
      setProblems(current =>
        current.filter(
          problem =>
            !String(problem).toLowerCase().includes(
              "choose at least one image to include"
            ) &&
            !String(problem).toLowerCase().includes(
              "include at least one image"
            )
        )
      );
    }

    updatedRecords
      .filter(record =>
        selectedIds.includes(record.id)
      )
      .forEach(persistRecordDraft);
  }

  function buildResumeState() {
    return {
      records,
      selectedIds,
      activeId,
      draftMetadata,
      project,
      projectDescription,
      sessionId,
      sidecarText,
    };
  }

  function isValidSidecarText() {
    try {
      const value = JSON.parse(sidecarText);
      return value !== null && typeof value === "object" && !Array.isArray(value);
    } catch {
      return false;
    }
  }

  function editSidecarText(text) {
    setSidecarText(text);
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Metadata must be a JSON object.");
      setSidecarError("");
    } catch (error) {
      setSidecarError(String(error.message ?? error));
    }
  }

  async function reviewAndConvert() {
    const bridge = api();

    if (!bridge?.imaging_bids_validate) {
      alert("The Imaging BIDS validation API is unavailable.");
      return;
    }

    if (sidecarError || !isValidSidecarText()) {
      setProblems(["Fix the linked JSON metadata before proceeding. It must be a valid JSON object."]);
      return;
    }

    const includedRecords = records.filter(
      record => Boolean(record.include)
    );

    if (includedRecords.length === 0) {
      setProblems([
        "Choose at least one image to include before reviewing metadata and converting."
      ]);
      return;
    }

    try {
      setBusy(true);
      const result = await bridge.imaging_bids_validate({ records, overwrite });

      if (!result?.ok) {
        const missingClinical = result?.missing_clinical_assessments ?? [];
        setProblems(result?.problems ?? ["Metadata validation failed."]);

        if (
          missingClinical.length > 0 &&
          onCreateClinicalAssessment
        ) {
          onCreateClinicalAssessment(
            missingClinical[0].patient_id,
            buildResumeState()
          );
        }

        return;
      }

      setProblems([]);
      setRecords(result.records ?? records);
      setConfirmOpen(true);
    } catch (error) {
      setProblems([String(error)]);
    } finally {
      setBusy(false);
    }
  }

  async function confirmAndConvert() {
    const bridge = api();

    if (!bridge?.imaging_bids_convert) {
      alert("The Imaging BIDS conversion API is unavailable.");
      return;
    }

    try {
      setBusy(true);
      const result = await bridge.imaging_bids_convert({ records, overwrite });

      if (!result?.ok) {
        setProblems(result?.problems ?? ["BIDS conversion could not start."]);
        setConfirmOpen(false);
        return;
      }

      setConfirmOpen(false);
      onLog?.(
        `Started Imaging BIDS / CoCANoT conversion for ${result.record_count} image(s).`
      );
      await onStateRefresh?.();
    } catch (error) {
      setProblems([String(error)]);
      setConfirmOpen(false);
    } finally {
      setBusy(false);
    }
  }

  const active = activeRecord();

  return (
    <Shell
      title="Imaging Metadata & BIDS Review"
      siteId={siteId}
      onBack={onBack}
      onHome={onHome}
      onProcessImaging={onProcessImaging}
      onPatientReview={onPatientReview}
    >
      <WorkflowStepper current={5} completed={completedSteps} />
      <WorkflowStatusCard
        title="Metadata & BIDS"
        description="Complete the imaging metadata, confirm the included images, and create the final BIDS-compatible output."
        state={stageState}
      />
      <section className={styles.card}>
        <div className={styles.bidsHeading}>
          <div>
            <span className={styles.eyebrow}>Step 5</span>
            <h2>Imaging Metadata & BIDS Review</h2>
            <p className={styles.muted}>
              CoCANoT fields come from the active Imaging metadata dictionary.
              Project and Session ID are used for BIDS dataset organization.
            </p>

            <p className={styles.databaseStatus}>
              Local metadata database:{" "}
              <strong>
                {bidsState?.local_database?.connected
                  ? `Connected — Site ${bidsState.local_database.site_id}`
                  : "Not connected"}
              </strong>
            </p>
          </div>

          <button className={styles.secondaryButton} onClick={onReload}>
            Reload Accepted Images
          </button>
        </div>

        {records.length === 0 && (
          <div className={styles.notice} role="status">
            {bidsState?.accepted_warning || "No accepted images were found. Check the imaging processing log and your Step 4 decisions."}
          </div>
        )}

        {Number(bidsState?.held_count ?? 0) > 0 && (
          <div className={styles.notice}>
            {bidsState.held_count} image{bidsState.held_count === 1 ? "" : "s"} remain
            on hold and are not included in this step.
          </div>
        )}

        {records.some(record => record.record_state === "recorded_export_missing") && (
          <div className={styles.notice} role="status">
            <strong>Restore missing BIDS exports:</strong> The patient metadata record is already saved,
            but its final imaging file or matching JSON was not found. Select the affected
            image, check its <strong>Include</strong> box, review its saved CoCANoT metadata,
            and use <strong>Review Metadata &amp; Convert</strong> to recreate the BIDS output.
            You do not need to delete the patient record or repeat Steps 1–4.
            Only include the images you intend to export.
          </div>
        )}
        {exportedCount > 0 && (
          <label className={styles.bidsExportToggle}>
            <input
              type="checkbox"
              checked={showExported}
              onChange={event => setShowExported(event.target.checked)}
            />
            Show already exported images ({exportedCount})
          </label>
        )}
        <div className={styles.bidsTableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Select</th>
                <th>Include</th>
                <th>Status</th>
                <th>File Name</th>
                <th>Project</th>
                <th>CoCANoT Patient ID</th>
                <th>Image ID</th>
                <th>Surgery ID</th>
                <th>Imaging Modality</th>
              </tr>
            </thead>
            <tbody>
              {displayedRecords.length === 0 ? (
                <tr>
                  <td colSpan="9" className={styles.empty}>
                    {records.length === 0 ? "No accepted images were found." : "Already exported images are hidden. Use the toggle above to show them."}
                  </td>
                </tr>
              ) : (
                displayedRecords.map(record => (
                  <tr
                    key={record.id}
                    className={activeId === record.id ? styles.activeBidsRow : ""}
                    onClick={() => selectRecord(record)}
                  >
                    <td onClick={event => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(record.id)}
                        onChange={() => toggleSelected(record.id)}
                      />
                    </td>

                    <td onClick={event => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={Boolean(record.include)}
                        onChange={() => toggleInclude(record.id)}
                      />
                    </td>

                    <td>
                      <span
                        className={
                          record.record_state === "completed_recorded"
                            ? styles.recordedBadge
                            : record.record_state === "output_record_deleted"
                              ? styles.orphanedBadge
                              : styles.pendingBadge
                        }
                      >
                        {record.status}
                      </span>
                    </td>

                    <td>{record.source_label}</td>
                    <td>{record.project ?? ""}</td>
                    <td>{record.cocanot_metadata?.["CoCANoT Patient ID"] ?? ""}</td>
                    <td>{record.cocanot_metadata?.["Image ID"] ?? ""}</td>
                    <td>{record.cocanot_metadata?.["Surgery ID"] ?? ""}</td>
                    <td>{record.cocanot_metadata?.["Imaging Modality"] ?? ""}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {active && (
        <>
          {active.existing_export && (
            <section className={styles.existingExportBox}>
              <div>
                <strong>
                  {active.record_state === "completed_recorded"
                    ? "Completed BIDS output and CoCANoT record detected"
                    : "Processed BIDS output detected without a CoCANoT record"}
                </strong>
                <p>
                  {active.record_state === "completed_recorded"
                    ? "Step 5 was completed and the matching Imaging record is still present in the local CoCANoT database."
                    : "The processed BIDS files are still present in the final output folder, but the matching Imaging record is no longer present in the local CoCANoT database. Metadata stored with the existing output has been preloaded below so the record can be recreated without starting from scratch."}
                </p>
              </div>

              <div className={styles.existingExportDetails}>
                <span>
                  Existing output: {active.existing_export.nifti_path}
                </span>
              </div>
            </section>
          )}

          <section
            id="imaging-bids-editor"
            className={styles.card}
          >
            <h3>CoCANoT Imaging Metadata</h3>
            <p className={styles.helpText}>
              Requiredness, input type, allowed values, conditional fields, prompts,
              and help text come from the active machine-readable dictionary.
            </p>

            <div className={styles.metadataForm}>
              {rules
                .filter(rule => conditionMatches(rule))
                .map(rule => (
                  <MetadataField
                    key={rule.field_name}
                    rule={rule}
                    value={draftMetadata[rule.field_name]}
                    onChange={value => setField(rule.field_name, value)}
                  />
                ))}
            </div>
          </section>

          <section className={styles.card}>
            <h3>Linked acquisition metadata (JSON)</h3>
            <p className={styles.helpText}>
              {active.sidecar_source_name || "CoCANoT-generated NIfTI sidecar"}.
              Review and edit the scrubbed acquisition metadata for this image.
              Files uploaded without a JSON sidecar receive a generated JSON during header scrubbing.
              The original source file is never modified. Check for identifying information before exporting.
            </p>
            <textarea
              aria-label="Linked acquisition JSON metadata"
              value={sidecarText}
              onChange={event => editSidecarText(event.target.value)}
              spellCheck={false}
              rows={14}
              style={{ width: "100%", boxSizing: "border-box", fontFamily: "monospace", fontSize: 12, padding: 12, borderRadius: 8 }}
            />
            {sidecarError && <p role="alert" className={styles.orientationWarning}>Invalid JSON: {sidecarError}</p>}
          </section>

          <section className={styles.card}>
            <h3>Dataset Organization</h3>

            <div className={styles.datasetGrid}>
              <label>
                <span>Project *</span>
                <input
                  value={project}
                  onChange={event => setProject(event.target.value)}
                />
              </label>

              <label>
                <span>Session ID</span>
                <input
                  value={sessionId}
                  onChange={event => setSessionId(event.target.value)}
                />
              </label>

              <label className={styles.fullField}>
                <span>Project Description</span>
                <input
                  value={projectDescription}
                  onChange={event => setProjectDescription(event.target.value)}
                />
              </label>
            </div>

            <p className={styles.helpText}>
              Project is required. Project Description and Session ID are optional.
              The BIDS subject label is derived from CoCANoT Patient ID.
            </p>
          </section>

          <section className={styles.bidsActions}>
            <div>
              <button
                className={styles.secondaryButton}
                onClick={() => includeSelected(true)}
              >
                Include Selected
              </button>

              <button
                className={styles.secondaryButton}
                onClick={() => includeSelected(false)}
              >
                Exclude Selected
              </button>

              <button className={styles.secondaryButton} disabled={busy} onClick={applyToSelected}>
                Apply to Selected
              </button>
            </div>

            <button
              className={styles.primaryButton}
              disabled={busy}
              onClick={reviewAndConvert}
            >
              Review Metadata & Convert
            </button>
          </section>
        </>
      )}

      {problems.length > 0 && (
        <section className={styles.problemBox}>
          <strong>Metadata needs attention</strong>
          <ul>
            {problems.map((problem, index) => (
              <li key={`${problem}-${index}`}>{problem}</li>
            ))}
          </ul>
        </section>
      )}

      {confirmOpen && (
        <div className={styles.modalBackdrop}>
          <div className={styles.confirmModal}>
            <h3>Confirm Imaging Metadata</h3>
            <p>
              Confirm the included images below. Conversion will write the Imaging
              manifest and launch the existing NIfTI-to-BIDS converter.
            </p>

            <div className={styles.confirmList}>
              {records
                .filter(record => record.include)
                .map(record => (
                  <div key={record.id} className={styles.confirmRecord}>
                    <strong>{record.source_label}</strong>
                    <span>Project: {record.project}</span>
                    <span>
                      Patient: {record.cocanot_metadata?.["CoCANoT Patient ID"] ?? ""}
                    </span>
                    <span>
                      Image ID: {record.cocanot_metadata?.["Image ID"] ?? ""}
                    </span>
                  </div>
                ))}
            </div>

            <div className={styles.modalActions}>
              <button
                className={styles.secondaryButton}
                onClick={() => setConfirmOpen(false)}
              >
                Back to Edit
              </button>

              <button
                className={styles.primaryButton}
                disabled={busy}
                onClick={confirmAndConvert}
              >
                Confirm All & Convert
              </button>
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}

function MetadataField({ rule, value, onChange }) {
  const label = `${rule.ui_prompt}${
    rule.required
      ? " *"
      : rule.required_if_field
        ? " * when applicable"
        : ""
  }`;

  if (rule.input_type === "single_select") {
    return (
      <label className={styles.metadataField}>
        <span>
          {label}
          {rule.help_text && <small title={rule.help_text}> ?</small>}
        </span>

        <select
          value={value ?? ""}
          onChange={event => onChange(event.target.value)}
        >
          <option value="">Select…</option>
          {(rule.allowed_values ?? []).map(option => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (rule.input_type === "multi_select") {
    const allowed = rule.allowed_values ?? [];
    const selected = Array.isArray(value)
      ? value.map(String)
      : value
        ? [String(value)]
        : [];

    function setOption(option, checked) {
      const next = checked
        ? [...new Set([...selected, option])]
        : selected.filter(item => item !== option);

      const ordered = allowed.filter(option => next.includes(option));
      onChange(ordered);
    }

    return (
      <fieldset className={styles.multiField}>
        <div className={styles.multiLegendRow}>
          <legend>
            {label}
            {rule.help_text && <small title={rule.help_text}> ?</small>}
          </legend>

          <span className={styles.multiCount}>
            {selected.length} selected
          </span>
        </div>

        <div className={styles.multiToolbar}>
          <button
            type="button"
            className={styles.multiUtilityButton}
            onClick={() => onChange([...allowed])}
            disabled={allowed.length === 0}
          >
            Select all
          </button>

          <button
            type="button"
            className={styles.multiUtilityButton}
            onClick={() => onChange([])}
            disabled={selected.length === 0}
          >
            Clear
          </button>
        </div>

        <div className={styles.multiOptions}>
          {allowed.map(option => (
            <label
              key={option}
              className={
                selected.includes(option)
                  ? styles.multiOptionSelected
                  : ""
              }
            >
              <input
                type="checkbox"
                checked={selected.includes(option)}
                onChange={event =>
                  setOption(option, event.target.checked)
                }
              />
              <span>{option}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  return (
    <label className={styles.metadataField}>
      <span>
        {label}
        {rule.help_text && <small title={rule.help_text}> ?</small>}
      </span>

      <input
        value={value ?? ""}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}

function SourcePanel({
  title,
  sources,
  selected,
  setSelected,
  addFiles,
  addFolders,
  remove,
  fileLabel,
  folderLabel,
}) {
  function toggle(index) {
    setSelected(current =>
      current.includes(index)
        ? current.filter(value => value !== index)
        : [...current, index]
    );
  }

  return (
    <section className={styles.sourcePanel}>
      <h3>{title}</h3>
      <div className={styles.sourceList}>
        {sources.length === 0 ? (
          <div className={styles.empty}>No sources added.</div>
        ) : (
          sources.map((source, index) => (
            <label key={`${source}-${index}`} className={styles.sourceRow}>
              <input
                type="checkbox"
                checked={selected.includes(index)}
                onChange={() => toggle(index)}
              />
              <span>{source}</span>
            </label>
          ))
        )}
      </div>
      <div className={styles.sourceButtons}>
        <button className={styles.secondaryButton} onClick={addFiles}>{fileLabel}</button>
        <button className={styles.secondaryButton} onClick={addFolders}>{folderLabel}</button>
        <button className={styles.secondaryButton} onClick={remove}>Remove Selected</button>
      </div>
    </section>
  );
}

function RawFileTable({ title, rows }) {
  const [page, setPage] = useState(0);
  const pageSize = 100;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const visibleRows = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  return (
    <section className={styles.rawPanel}>
      <h3>{title} ({rows.length})</h3>
      {pages > 1 && <div>
        <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button>
        <span> Page {currentPage + 1} of {pages} </span>
        <button type="button" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>Next</button>
      </div>}
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr><th>File Name</th><th>Source</th></tr>
          </thead>
          <tbody>
            {!rows.length ? (
              <tr><td colSpan="2" className={styles.empty}>No files found.</td></tr>
            ) : (
              visibleRows.map((row, index) => (
                <tr key={`${row.file_name}-${index}`}>
                  <td>{row.file_name}</td>
                  <td>{row.source_name}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FolderField({ label, value, onChange, onBrowse, disabled }) {
  return (
    <label className={styles.field}>
      <span>{label}</span>
      <div className={styles.folderField}>
        <input value={value} onChange={event => onChange(event.target.value)} disabled={disabled} />
        <button type="button" className={styles.secondaryButton} onClick={onBrowse} disabled={disabled}>
          Browse…
        </button>
      </div>
    </label>
  );
}

function ImagingReview({
  siteId,
  onBack,
  onHome,
  onProcessImaging,
  onPatientReview,
  onContinue,
  stageState,
  completedSteps,
  onStateRefresh,
  onReviewSummary,
}) {
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [review, setReview] = useState(null);
  const [imageReviewEdits, setImageReviewEdits] = useState({});
  const [loading, setLoading] = useState(false);
  const [editField, setEditField] = useState("");
  const [editValue, setEditValue] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const reviewRequestRef = useRef(0);
  const reviewCoordsRef = useRef({ x: 0, y: 0, z: 0, volume: 0 });

  // Read persisted decisions immediately; the parent stage flag may not
  // have refreshed yet when revisiting Step 4.
  const finalReviewStatuses = new Set([
    "Accepted",
    "Accepted - External",
    "Rejected - Not Included",
    "On Hold - Needs Defaced Replacement",
  ]);
  const allReviewDecisionsSaved =
    items.length > 0 &&
    items.every(item => finalReviewStatuses.has(String(item.status ?? "").trim()));

  useEffect(() => {
    loadItems();
  }, []);

  async function loadItems() {
    const bridge = api();
    if (!bridge?.imaging_review_get_items) return;
    const result = await bridge.imaging_review_get_items();
    const nextItems = Array.isArray(result) ? result : [];
    setItems(nextItems);

    const accepted = nextItems.filter(
      item => String(item.status ?? "").trim().toLowerCase() === "accepted"
    ).length;
    onReviewSummary?.({ total: nextItems.length, accepted });

    if (nextItems.length) {
      setSelectedId(String(nextItems[0].id));
      await loadItem(String(nextItems[0].id));
    }
  }

  async function loadItem(id, coords = {}) {
    const bridge = api();
    if (!bridge?.imaging_review_get_item) return;
    try {
      setLoading(true);
      const data = await bridge.imaging_review_get_item(
        id,
        coords.x ?? null,
        coords.y ?? null,
        coords.z ?? null,
        coords.volume ?? null
      );
      setReview(data);
      if (data?.direction_annotations) {
        setImageReviewEdits(current => ({
          ...current,
          ...Object.fromEntries(Object.entries(data.direction_annotations).map(([panel, edits]) => [`${id}:${panel}`, edits])),
        }));
      }
      reviewCoordsRef.current = {
        x: Number(data?.x ?? 0),
        y: Number(data?.y ?? 0),
        z: Number(data?.z ?? 0),
        volume: Number(data?.volume ?? 0),
      };
      setSelectedId(String(id));
      setEditField("");
      setEditValue("");
    } catch (error) {
      alert(String(error));
    } finally {
      setLoading(false);
    }
  }

  async function saveDirectionAnnotation(panel, patch) {
    const id = `${selectedId}:${panel}`;
    const merged = { ...(imageReviewEdits[id] ?? {}), ...patch };
    setImageReviewEdits(current => ({ ...current, [id]: merged }));
    const bridge = api();
    if (bridge?.imaging_review_save_direction_annotations) {
      try {
        await bridge.imaging_review_save_direction_annotations(selectedId, panel, {
          manualLabels: merged.manualLabels ?? null,
          rotation: merged.rotation ?? 0,
          flipHorizontal: merged.flipHorizontal ?? false,
          flipVertical: merged.flipVertical ?? false,
        });
      } catch (error) {
        alert(`Unable to save direction annotations: ${String(error)}`);
      }
    }
  }

  async function move(axis, value) {
    if (!review) return;

    const bridge = api();
    if (!bridge?.imaging_review_get_item) return;

    const nextCoords = {
      ...reviewCoordsRef.current,
      [axis]: Number(value),
    };
    reviewCoordsRef.current = nextCoords;

    const requestId = ++reviewRequestRef.current;

    try {
      const data = await bridge.imaging_review_get_item(
        selectedId,
        nextCoords.x,
        nextCoords.y,
        nextCoords.z,
        nextCoords.volume
      );

      if (requestId !== reviewRequestRef.current) return;

      setReview(data);
      reviewCoordsRef.current = {
        x: Number(data?.x ?? nextCoords.x),
        y: Number(data?.y ?? nextCoords.y),
        z: Number(data?.z ?? nextCoords.z),
        volume: Number(data?.volume ?? nextCoords.volume),
      };
    } catch (error) {
      if (requestId === reviewRequestRef.current) {
        alert(String(error));
      }
    }
  }

  async function setStatus(status) {
    const bridge = api();
    if (!bridge?.imaging_review_set_status) return;
    await bridge.imaging_review_set_status(selectedId, status);
    setRejectOpen(false);
    await loadItems();
    await onStateRefresh?.();
  }

  async function saveHeader() {
    if (!editField) return;
    const bridge = api();
    if (!bridge?.imaging_review_save_header) return;
    try {
      const data = await bridge.imaging_review_save_header(selectedId, editField, editValue);
      setReview(data);
      setEditValue(data.header_rows.find(row => row.field === editField)?.review_override ?? data.header_rows.find(row => row.field === editField)?.scrubbed ?? "");
    } catch (error) {
      alert(`Unable to save header edit: ${String(error)}`);
    }
  }

  async function chooseExternalReplacement() {
    const bridge = api();
    if (!bridge?.imaging_review_choose_external_defaced) {
      alert("External replacement API is unavailable.");
      return;
    }
    try {
      const result = await bridge.imaging_review_choose_external_defaced(selectedId);
      if (result?.ok) {
        setRejectOpen(false);
        await loadItems();
        await loadItem(selectedId);
        await onStateRefresh?.();
      }
    } catch (error) {
      alert(String(error));
    }
  }

  return (
    <Shell
      title="Imaging De-identification Review"
      siteId={siteId}
      onBack={onBack}
      onHome={onHome}
      onProcessImaging={onProcessImaging}
      onPatientReview={onPatientReview}
    >
      <WorkflowStepper current={4} completed={completedSteps} />
      <WorkflowStatusCard
        title="Review de-identification"
        description="Review each image and choose whether to accept it, replace it, place it on hold, or exclude it."
        state={stageState}
      />
      <div className={styles.reviewLayout}>
        <aside className={styles.reviewSidebar}>
          <h3>NIfTI files</h3>
          <div className={styles.reviewFileList}>
            {[...items].sort((a, b) => {
              const rank = item => {
                const status = String(item.status || "").trim().toLowerCase();
                if (status.startsWith("pending")) return 0;
                if (status.startsWith("on hold")) return 1;
                if (item.exported && status.startsWith("accepted")) return 3;
                if (status.startsWith("accepted")) return 2;
                if (status.startsWith("rejected")) return 4;
                return 1;
              };
              return rank(a) - rank(b);
            }).map(item => (
              <button
                key={item.id}
                className={`${styles.reviewFile} ${String(item.id) === selectedId ? styles.reviewFileActive : ""} ${
                  String(item.status || "").toLowerCase().startsWith("pending") ? styles.reviewFilePending :
                  String(item.status || "").toLowerCase().startsWith("on hold") ? styles.reviewFileHold :
                  item.exported && String(item.status || "").toLowerCase().startsWith("accepted") ? styles.reviewFileExported :
                  String(item.status || "").toLowerCase().startsWith("accepted") ? styles.reviewFileAccepted :
                  String(item.status || "").toLowerCase().startsWith("rejected") ? styles.reviewFileRejected : ""
                }`}
                onClick={() => loadItem(String(item.id))}
              >
                [{item.exported && String(item.status || "").startsWith("Accepted") ? "Exported" : item.status}] {item.key}
              </button>
            ))}
          </div>
        </aside>

        <main className={styles.reviewMain}>
          {!review ? (
            <div className={styles.placeholder}>{loading ? "Loading…" : "No reviewable images were found."}</div>
          ) : (
            <>
              <section className={styles.card}>
                <h3>Raw header versus scrubbed header</h3>
                <p role="alert" className={styles.headerEditNotice}><strong>NIfTI Header Editing — Caution.</strong> Editing NIfTI header values can affect image integrity. Only modify values you understand and have verified are appropriate. Incorrect changes may corrupt the image or alter its scientific interpretation.</p>
                <div className={styles.headerTableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr><th>Field</th><th>Raw</th><th>Scrubbed</th></tr>
                    </thead>
                    <tbody>
                      {review.header_rows.map(row => (
                        <tr
                          key={row.field}
                          className={editField === row.field ? styles.selectedHeader : ""}
                          onClick={() => {
                            setEditField(row.field);
                            setEditValue(row.review_override ?? row.scrubbed ?? "");
                          }}
                        >
                          <td>{row.field}</td>
                          <td>{row.raw}</td>
                          <td>{row.review_override != null ? <><strong>{row.review_override}</strong> <small>(header annotation; file unchanged)</small></> : row.scrubbed}</td>
                          
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className={styles.headerEdit}>
                  <div className={styles.headerEditField}>
                    <span>Selected field</span>
                    <div className={styles.headerEditFieldValue}>
                      {editField || "Select an editable header field above"}
                    </div>
                  </div>

                  <label className={styles.headerEditValue}>
                    <span>Scrubbed value</span>
                    <input
                      type="text"
                      value={editValue}
                      placeholder={editField ? "Enter scrubbed value" : "Select an editable field first"}
                      onClick={event => event.stopPropagation()}
                      onPointerDown={event => event.stopPropagation()}
                      onChange={event => setEditValue(event.target.value)}
                      disabled={!review.header_rows.find(row => row.field === editField)?.editable}
                    />
                  </label>

                  <div className={styles.headerEditActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={!review.header_rows.find(row => row.field === editField)?.editable}
                      onClick={saveHeader}
                    >
                      Save Header Edit
                    </button>
                  </div>
                  {review.header_rows.find(row => row.field === editField)?.review_only && (
                    <p className={styles.headerEditNotice}>
                      <strong>Derived property.</strong> This value is calculated from other image information and cannot be edited independently. Select an actual NIfTI header field to attempt a validated edit.
                    </p>
                  )}
                </div>
              </section>

              <section className={styles.card}>
                <h3>Interactive raw versus defaced image review</h3>
                {review.spatial_warnings?.some(warning => !warning.includes("oblique acquisition")) && (
                  <div role="alert" className={styles.orientationWarning}>
                    <strong>Spatial orientation needs review</strong>
                    <p>CoCANoT found a specific issue in the NIfTI spatial header:</p>
                    {review.spatial_warnings.filter(warning => !warning.includes("oblique acquisition")).map((warning, index) => (
                      <p key={index}>
                        {warning}
                        {warning.includes("qform and sform disagree")
                          ? " The header contains two different voxel-to-anatomy mappings; the software cannot determine which one is correct."
                          : warning.includes("no coded qform or sform")
                            ? " Neither standard spatial transform is marked as valid, so the header does not establish a reliable anatomical orientation."
                            : ""}
                      </p>
                    ))}
                    <p>Verify the original image orientation against a trusted reference before accepting. Changing preview flips or rotations does not repair the header.</p>
                  </div>
                )}
                {review.spatial_warnings?.some(warning => warning.includes("oblique acquisition")) ? (
                  <div className={styles.notice} role="note">
                    <strong>Oblique acquisition detected</strong>
                    <p>At least one image axis aligns less than 98% (0.98) with its nearest anatomical axis, equivalent to a tilt greater than approximately 11.5°. This may be intentional rather than an error. CoCANoT uses the NIfTI spatial coordinates and interpolation to show straight axial, coronal, and sagittal cuts. Interpolation estimates intensities where a viewing plane passes between the original voxels. Only the image displayed in the preview is resampled; the original image and its header are unchanged.</p>
                  </div>
                ) : (
                  <div className={styles.notice} role="note">
                    <strong>How CoCANoT displays anatomical slices</strong>
                    <p>CoCANoT uses the NIfTI spatial coordinates to show axial, coronal, and sagittal cuts. Interpolation is used when a viewing plane passes between the original voxel centers, estimating intensities from neighboring voxels. Only the image displayed in the preview is resampled; the original image and its header are unchanged.</p>
                  </div>
                )}
                <div className={styles.imageGrid}>
                  <ImageView key={`${selectedId}-raw-axial`} label="Raw Axial" sourcePlane="Axial" is4D={Boolean(review.is_4d)} src={review.views.raw_axial} automaticLabels={review.orientation_labels?.raw_axial} edits={imageReviewEdits[`${selectedId}:raw_axial`] ?? {}} onEdit={patch => saveDirectionAnnotation("raw_axial", patch)} />
                  <ImageView key={`${selectedId}-raw-coronal`} label="Raw Coronal" sourcePlane="Coronal" is4D={Boolean(review.is_4d)} src={review.views.raw_coronal} automaticLabels={review.orientation_labels?.raw_coronal} edits={imageReviewEdits[`${selectedId}:raw_coronal`] ?? {}} onEdit={patch => saveDirectionAnnotation("raw_coronal", patch)} />
                  <ImageView key={`${selectedId}-raw-sagittal`} label="Raw Sagittal" sourcePlane="Sagittal" is4D={Boolean(review.is_4d)} src={review.views.raw_sagittal} automaticLabels={review.orientation_labels?.raw_sagittal} edits={imageReviewEdits[`${selectedId}:raw_sagittal`] ?? {}} onEdit={patch => saveDirectionAnnotation("raw_sagittal", patch)} />
                  <ImageView key={`${selectedId}-defaced-axial`} label="Defaced Axial" sourcePlane="Axial" is4D={Boolean(review.is_4d)} src={review.views.defaced_axial} automaticLabels={review.orientation_labels?.defaced_axial} edits={imageReviewEdits[`${selectedId}:defaced_axial`] ?? {}} onEdit={patch => saveDirectionAnnotation("defaced_axial", patch)} />
                  <ImageView key={`${selectedId}-defaced-coronal`} label="Defaced Coronal" sourcePlane="Coronal" is4D={Boolean(review.is_4d)} src={review.views.defaced_coronal} automaticLabels={review.orientation_labels?.defaced_coronal} edits={imageReviewEdits[`${selectedId}:defaced_coronal`] ?? {}} onEdit={patch => saveDirectionAnnotation("defaced_coronal", patch)} />
                  <ImageView key={`${selectedId}-defaced-sagittal`} label="Defaced Sagittal" sourcePlane="Sagittal" is4D={Boolean(review.is_4d)} src={review.views.defaced_sagittal} automaticLabels={review.orientation_labels?.defaced_sagittal} edits={imageReviewEdits[`${selectedId}:defaced_sagittal`] ?? {}} onEdit={patch => saveDirectionAnnotation("defaced_sagittal", patch)} />
                </div>

                <Slider label="Sagittal X" value={review.x} max={review.limits.x_max} onChange={value => move("x", value)} />
                <Slider label="Coronal Y" value={review.y} max={review.limits.y_max} onChange={value => move("y", value)} />
                <Slider label="Axial Z" value={review.z} max={review.limits.z_max} onChange={value => move("z", value)} />
                {review.is_4d && (
                  <Slider
                    label="4D volume"
                    value={review.volume}
                    max={review.limits.volume_max}
                    onChange={value => move("volume", value)}
                  />
                )}


              </section>

              <div className={styles.reviewFooter}>
                <span>{review.key} | Review status: {review.status}</span>
                <div>
                  <button className={styles.secondaryButton} onClick={() => setRejectOpen(true)}>Reject</button>
                  <button className={styles.primaryButton} onClick={() => setStatus("Accepted")}>Accept</button>
                  <button
                    className={styles.primaryButton}
                    disabled={!allReviewDecisionsSaved}
                    onClick={onContinue}
                  >
                    Continue to Step 5: Metadata & BIDS
                  </button>
                </div>
              </div>
            </>
          )}
        </main>
      </div>

      {rejectOpen && (
        <div className={styles.modalBackdrop}>
          <div className={styles.modal}>
            <h3>Defacing Rejected</h3>
            <p>
              Choose what should happen to this image. This decision completes review for the image.
              Rejected or on-hold images will not be included in the Step 5 export,
              but you can proceed to Step 5 once every image has a review decision.
            </p>
            <button className={styles.primaryButton} onClick={chooseExternalReplacement}>Upload Replacement</button>
            <button className={styles.secondaryButton} onClick={() => setStatus("On Hold - Needs Defaced Replacement")}>Put on Hold</button>
            <button className={styles.secondaryButton} onClick={() => setStatus("Rejected - Not Included")}>Reject / Do Not Include</button>
            <button className={styles.secondaryButton} onClick={() => setRejectOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </Shell>
  );
}

const ANATOMICAL_MARKERS = ["", "R", "L", "A", "P", "S", "I"];
const EDGE_NAMES = ["left", "right", "top", "bottom"];
const IMAGE_PLANES = ["Axial", "Coronal", "Sagittal", "4D"];

function ImageView({ label, src, automaticLabels, sourcePlane, is4D, edits, onEdit }) {
  const [showLabels, setShowLabels] = useState(true);
  const [editingLabels, setEditingLabels] = useState(false);
  const rotation = edits.rotation ?? 0;
  const flipHorizontal = edits.flipHorizontal ?? false;
  const flipVertical = edits.flipVertical ?? false;
  const manualLabels = edits.manualLabels ?? null;
  const selectedPlane = edits.plane ?? (is4D ? "4D" : sourcePlane);
  const sourceLabels = automaticLabels ?? {};
  const labels = manualLabels ?? sourceLabels;
  // Rotate the preview and markers together; the underlying NIfTI is unchanged.
  const turns = (rotation / 90) % 4;
  const displayed = { ...labels };
  for (let n = 0; n < turns; n += 1) {
    const before = { ...displayed };
    displayed.top = before.left;
    displayed.right = before.top;
    displayed.bottom = before.right;
    displayed.left = before.bottom;
  }
  if (flipHorizontal) [displayed.left, displayed.right] = [displayed.right, displayed.left];
  if (flipVertical) [displayed.top, displayed.bottom] = [displayed.bottom, displayed.top];
  function changeLabel(edge, value) {
    onEdit({ manualLabels: { ...sourceLabels, ...(manualLabels ?? {}), [edge]: value } });
  }

  return (
    <div className={styles.imageView}>
      <span>{label}</span>
      <div className={styles.imageControls}>
        <label>
          Image plane / type
          <select value={selectedPlane} onChange={event => onEdit({ plane: event.target.value })} aria-label={`${label} image plane or type`}>
            {IMAGE_PLANES.map(plane => <option value={plane} key={plane}>{plane}</option>)}
          </select>
        </label>

        <label>
          <input type="checkbox" checked={showLabels} onChange={event => setShowLabels(event.target.checked)} />
          Anatomical direction labels
        </label>
        <div className={styles.rotationControls} aria-label={`${label} rotation controls`}>
          <button type="button" title="Rotate 90° left" onClick={() => onEdit({ rotation: (rotation + 270) % 360 })}>↶ 90°</button>
          <button type="button" title="Rotate 90° right" onClick={() => onEdit({ rotation: (rotation + 90) % 360 })}>↷ 90°</button>
          <button type="button" title="Flip horizontally (display only)" aria-pressed={flipHorizontal} onClick={() => onEdit({ flipHorizontal: !flipHorizontal })}>Flip H{flipHorizontal ? " ✓" : ""}</button>
          <button type="button" title="Flip vertically (display only)" aria-pressed={flipVertical} onClick={() => onEdit({ flipVertical: !flipVertical })}>Flip V{flipVertical ? " ✓" : ""}</button>
          <button type="button" title="Reset display orientation" onClick={() => onEdit({ rotation: 0, flipHorizontal: false, flipVertical: false })}>Reset</button>
          <button type="button" onClick={() => setEditingLabels(current => !current)}>{editingLabels ? "Done" : "Edit direction labels"}</button>
        </div>
        <small>Display adjustments are for review only and do not modify the stored NIfTI.</small>
        {editingLabels && (
          <div className={styles.orientationEditor}>
            {EDGE_NAMES.map(edge => (
              <label key={edge}>
                {edge}
                <select value={labels[edge] ?? ""} onChange={event => changeLabel(edge, event.target.value)} aria-label={`${label} ${edge} anatomical label`}>
                  {ANATOMICAL_MARKERS.map(marker => <option key={marker} value={marker}>{marker || "Unknown"}</option>)}
                </select>
              </label>
            ))}
            <button type="button" onClick={() => onEdit({ manualLabels: null })}>Restore automatic direction labels</button>
          </div>
        )}
        {!Object.keys(sourceLabels).length && !manualLabels && (
          <span className={styles.orientationWarning}>Orientation unknown — verify before assigning labels.</span>
        )}
      </div>
      <div className={styles.imageCanvas}>
        {src ? (
          <>
            <img src={src} alt={`${label} — ${selectedPlane}`} style={{ transform: `scaleX(${flipHorizontal ? -1 : 1}) scaleY(${flipVertical ? -1 : 1}) rotate(${rotation}deg)` }} />
            {showLabels && EDGE_NAMES.map(edge => displayed[edge] ? (
              <span key={edge} className={styles[`imageSide${edge[0].toUpperCase() + edge.slice(1)}`]}>
                {displayed[edge]}
              </span>
            ) : null)}
          </>
        ) : <div>Image unavailable</div>}
      </div>
    </div>
  );
}

function Slider({ label, value, max, onChange, disabled = false }) {
  const [localValue, setLocalValue] = useState(Number(value ?? 0));
  const timerRef = useRef(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    if (!draggingRef.current) {
      setLocalValue(Number(value ?? 0));
    }
  }, [value]);

  useEffect(() => () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
  }, []);

  function queueChange(nextValue) {
    const numericValue = Number(nextValue);
    setLocalValue(numericValue);

    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onChange(numericValue);
    }, 90);
  }

  function finishChange() {
    draggingRef.current = false;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
      onChange(localValue);
    }
  }

  return (
    <label className={styles.sliderRow}>
      <span>{label}</span>
      <input
        type="range"
        min="0"
        max={Math.max(0, max)}
        step="1"
        value={localValue}
        disabled={disabled}
        onPointerDown={() => { draggingRef.current = true; }}
        onPointerUp={finishChange}
        onPointerCancel={finishChange}
        onBlur={finishChange}
        onChange={event => queueChange(event.target.value)}
      />
      <strong>{localValue} / {max}</strong>
    </label>
  );
}

function Shell({
  title,
  subtitle,
  onBack,
  backLabel = "Back",
  currentLabel = "",
  children,
}) {
  return (
    <div>
      <div className={styles.localTopbar}>
        {onBack && (
          <>
            <button className={styles.localBack} onClick={onBack}>
              <ArrowLeft size={16} />
              {backLabel}
            </button>

            {currentLabel && (
              <>
                <span className={styles.localBreadcrumbChevron}>
                  ›
                </span>
                <span className={styles.localBreadcrumbCurrent}>
                  {currentLabel}
                </span>
              </>
            )}
          </>
        )}
      </div>

      <div className={styles.pageHeading}>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>

      {children}
    </div>
  );
}
