import { useEffect, useMemo, useRef, useState } from "react";
import ProcessingModeControl, { useProcessingBudget } from "./ProcessingModeControl";

import {

  Activity,

  ArrowLeft,

  ArrowRight,

  Check,

  CheckCircle2,

  ChevronDown,

  CircleHelp,

  Database,

  FileAudio,

  FolderOpen,

  Info,

  Play,

  RefreshCw,

  Save,

  Upload,

} from "lucide-react";

import styles from "./ElectrophysiologyDashboard.module.css";
import RecordingPreparation from "./RecordingPreparation";
import EphysPreprocessing from "./EphysPreprocessing";

const api = () => window.pywebview?.api ?? null;

export default function ElectrophysiologyDashboard({

  initialView = "home",

  onNavigate,

  onRouteChange,

  resumeBidsState = null,

  autoValidateBids = false,

  onCreateClinicalAssessment,

}) {

  const [view, setView] = useState(

    ["processing", "review", "bids"].includes(initialView)
      ? initialView
      : "home"

  );

  const [openSection, setOpenSection] = useState(1);
  const [globalLogOpen, setGlobalLogOpen] = useState(false);
  const [resources, setResources] = useState(null);

  const [state, setState] = useState({

    input_dirs: [],

    records: [],

    derivatives_dir: "",

    bids_output_dir: "",

    logs: [],

    status: "Ready",

  });

  const [records, setRecords] = useState([]);
  const [recordingPlans, setRecordingPlans] = useState({});
  const [preprocessingMode, setPreprocessingMode] = useState("skip");
  const [preprocessingPlans, setPreprocessingPlans] = useState({});
  const [submittedPreprocessing, setSubmittedPreprocessing] = useState("");
  const preprocessingKey = JSON.stringify([records.filter(r=>r.include).map(r=>r.edf_path), recordingPlans, preprocessingPlans, state.derivatives_dir]);
  const [scrubbedPreprocessing, setScrubbedPreprocessing] = useState("");
  const preprocessingReady = submittedPreprocessing === preprocessingKey && state.process_stages?.preprocess === "complete";
  const currentScrubReady = preprocessingMode !== "local" || (preprocessingReady && scrubbedPreprocessing === preprocessingKey);

  const [selectedSources, setSelectedSources] = useState([]);

  const [overwrite, setOverwrite] = useState(false);

  const [reviewPairs, setReviewPairs] = useState([]);

  const [review, setReview] = useState(null);

  const [bidsState, setBidsState] = useState(null);

  const [processRunning, setProcessRunning] = useState(false);

  const [processStages, setProcessStages] = useState({

    scrub: "not_started",

    review: "not_started",

    metadata_bids: "not_started",

  });
  const outputSettingsDirtyRef = useRef(false);
  const bidsRecordsRef = useRef([]);
  const exportRefreshPendingRef = useRef(false);

  useEffect(() => {
    if (!["processing", "review", "bids"].includes(view)) return;
    let disposed = false, timer, previous = null;
    async function poll() {
      try {
        const bridge = api();
        if (bridge?.imaging_get_resources) {
          const data = await bridge.imaging_get_resources(state.derivatives_dir, state.bids_output_dir);
          if (disposed) return;
          let cpu = null;
          if (previous && data?.cpu_times) {
            const total = Object.keys(data.cpu_times).reduce((sum, k) => sum + data.cpu_times[k] - (previous[k] ?? 0), 0);
            const idle = (data.cpu_times.idle ?? 0) - (previous.idle ?? 0) + (data.cpu_times.iowait ?? 0) - (previous.iowait ?? 0);
            if (total > 0) cpu = Math.max(0, Math.min(100, 100 * (total-idle)/total));
          }
          previous = data?.cpu_times ?? null;
          setResources({...data, cpu});
        }
      } catch {
        if (!disposed) setResources({error: true});
      } finally {
        if (!disposed) timer = window.setTimeout(poll, 2000);
      }
    }
    poll();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [view, state.derivatives_dir, state.bids_output_dir]);

  function showEphysHome() {

    setView("home");

    onRouteChange?.("ephys");

  }

  function showEphysProcessing() {

    setView("processing");

    onRouteChange?.("ephys-processing");

  }

  useEffect(() => {

    let cancelled = false;

    if (view === "processing") {

      async function loadProcessingOverview() {

        const nextState = await loadState();

        if (cancelled) return;

        const pairs = await refreshReviewPairs();

        if (cancelled) return;

        await refreshBidsAwareness(
          nextState ?? state,
          pairs ?? []
        );

      }

      loadProcessingOverview();

      const interval = window.setInterval(() => {

        refreshProcessState();

      }, 750);

      return () => {
        cancelled = true;
        window.clearInterval(interval);
      };

    }

    if (view === "review") loadReview();

    if (view === "bids") {
      loadBids();
      const interval = window.setInterval(async () => {
        if (cancelled) return;
        const fresh = await api()?.ephys_get_state?.();
        if (!fresh || cancelled) return;
        setProcessRunning(Boolean(fresh.process_running));
        if (!fresh.process_running && exportRefreshPendingRef.current) {
          exportRefreshPendingRef.current = false;
          const pairs = await refreshReviewPairs();
          await refreshBidsAwareness(fresh, pairs);
        }
      }, 2000);
      return () => {
        cancelled = true;
        window.clearInterval(interval);
      };
    }

    return () => {
      cancelled = true;
    };

  }, [view]);

  function deriveMetadataBidsStage(
    records = bidsRecordsRef.current,
    fallback = "not_started"
  ) {
    if (!Array.isArray(records) || records.length === 0) {
      return fallback;
    }

    const allCompleted = records.every(
      record => record.record_state === "completed_recorded"
    );

    if (allCompleted) {
      return "complete";
    }

    const hasRealProblem = records.some(record =>
      [
        "output_record_deleted",
        "recorded_export_missing",
      ].includes(record.record_state)
    );

    return hasRealProblem ? "failed" : "running";
  }

  async function loadState() {

    const next = await api()?.ephys_get_state?.();

    if (!next) return;

    setState(current => ({
      ...next,
      derivatives_dir: outputSettingsDirtyRef.current
        ? current.derivatives_dir
        : (next.derivatives_dir ?? ""),
      bids_output_dir: outputSettingsDirtyRef.current
        ? current.bids_output_dir
        : (next.bids_output_dir ?? ""),
    }));
    setRecords(next.records ?? []);
    setProcessRunning(Boolean(next.process_running));

    if (next.process_stages) {

      const nextStages = {
        ...next.process_stages,
      };

      if (
        nextStages.metadata_bids === "not_started" &&
        bidsRecordsRef.current.length > 0
      ) {
        nextStages.metadata_bids =
          deriveMetadataBidsStage(
            bidsRecordsRef.current,
            "not_started"
          );
      }

      setProcessStages(current => ({
        ...current,
        ...nextStages,
      }));

    }

    return next;

  }

  async function refreshReviewPairs() {

    const pairs = await api()?.ephys_review_get_pairs?.();

    const nextPairs = pairs ?? [];

    setReviewPairs(nextPairs);

    return nextPairs;

  }

  async function refreshProcessState() {

    const bridge = api();

    if (!bridge?.ephys_get_state) return;

    try {

      const next = await bridge.ephys_get_state();

      if (!next) return;

      setState(current => ({
      ...current,
      input_dirs: next.input_dirs ?? current.input_dirs,
      derivatives_dir: outputSettingsDirtyRef.current
        ? current.derivatives_dir
        : (next.derivatives_dir ?? current.derivatives_dir),
      bids_output_dir: outputSettingsDirtyRef.current
        ? current.bids_output_dir
        : (next.bids_output_dir ?? current.bids_output_dir),
      logs: next.logs ?? current.logs,
      status: next.status ?? current.status,
      process_running: Boolean(next.process_running),
      process_stages: next.process_stages ?? current.process_stages,
    }));

      if (next.process_stages) {

        const nextStages = {
          ...next.process_stages,
        };

        if (
          nextStages.metadata_bids === "not_started" &&
          bidsRecordsRef.current.length > 0
        ) {
          nextStages.metadata_bids =
            deriveMetadataBidsStage(
              bidsRecordsRef.current,
              "not_started"
            );
        }

        setProcessStages(current => ({
          ...current,
          ...nextStages,
        }));

      }

      const running = Boolean(next.process_running);

      setProcessRunning(running);

      if (!running) {

        const pairs = await refreshReviewPairs();

        await refreshBidsAwareness(
          next,
          pairs ?? []
        );

      }

    } catch (error) {

      setState(current => ({

        ...current,

        status: `Error: ${String(error)}`,

      }));

    }

  }

  async function choose(kind) {

    const bridge = api();

    const next =

      kind === "files"

        ? await bridge?.ephys_choose_files?.()

        : await bridge?.ephys_choose_folders?.();

    if (next) {

      setState(current => ({...next, derivatives_dir: outputSettingsDirtyRef.current ? current.derivatives_dir : next.derivatives_dir, bids_output_dir: outputSettingsDirtyRef.current ? current.bids_output_dir : next.bids_output_dir}));

      setRecords(next.records ?? []);

    }

  }

  async function removeSources() {

    const ids = selectedSources.map(index => `source:${index}`);

    const next = await api()?.ephys_remove_sources?.(ids);

    if (next) {

      setState(current => ({...next, derivatives_dir: outputSettingsDirtyRef.current ? current.derivatives_dir : next.derivatives_dir, bids_output_dir: outputSettingsDirtyRef.current ? current.bids_output_dir : next.bids_output_dir}));

      setRecords(next.records ?? []);

      setSelectedSources([]);

    }

  }

  async function refreshBidsAwareness(
    nextState = state,
    pairsOverride = reviewPairs
  ) {
    const inputDirs = Array.isArray(nextState?.input_dirs)
      ? nextState.input_dirs.filter(Boolean)
      : [];
    const derivativesDir = String(
      nextState?.derivatives_dir ?? ""
    ).trim();
    const bidsOutputDir = String(
      nextState?.bids_output_dir ?? ""
    ).trim();
    const pairs = Array.isArray(pairsOverride)
      ? pairsOverride
      : [];
    const hasAcceptedRecording = pairs.some(
      pair => String(pair?.status ?? "") === "Accepted"
    );

    if (
      inputDirs.length === 0 ||
      !derivativesDir ||
      !bidsOutputDir ||
      !hasAcceptedRecording
    ) {
      bidsRecordsRef.current = [];
      setBidsState(null);
      return;
    }

    try {
      const next = await api()?.ephys_bids_get_state?.();

      if (next) {
        setBidsState(next);

        const outputRecords = next.records ?? [];
        bidsRecordsRef.current = outputRecords;

        const derivedMetadataStage =
          deriveMetadataBidsStage(
            outputRecords,
            next.process_stages?.metadata_bids ??
              "not_started"
          );

        setProcessStages(current => ({
          ...current,
          ...(next.process_stages ?? {}),
          metadata_bids: derivedMetadataStage,
        }));
      }
    } catch {
      setBidsState(null);

      setProcessStages(current => ({
        ...current,
        metadata_bids:
          current.metadata_bids === "running"
            ? "running"
            : "not_started",
      }));
    }
  }

  async function persistOutputSettings(nextState) {
    const inputDirs = Array.isArray(nextState?.input_dirs)
      ? nextState.input_dirs.filter(Boolean)
      : [];
    const derivativesDir = String(
      nextState?.derivatives_dir ?? ""
    ).trim();
    const bidsOutputDir = String(
      nextState?.bids_output_dir ?? ""
    ).trim();

    if (
      inputDirs.length === 0 ||
      !derivativesDir ||
      !bidsOutputDir
    ) {
      return null;
    }

    const saved = await api()?.ephys_save_settings?.({
      input_dirs: nextState.input_dirs,
      derivatives_dir: derivativesDir,
      bids_output_dir: bidsOutputDir,
    });

    if (saved) {
      outputSettingsDirtyRef.current = false;

      const mergedState = {
        ...nextState,
        ...saved,
        derivatives_dir:
          saved.derivatives_dir ?? derivativesDir,
        bids_output_dir:
          saved.bids_output_dir ?? bidsOutputDir,
      };

      setState(current => ({
        ...current,
        ...mergedState,
      }));

      await refreshBidsAwareness(mergedState);
    }

    return saved;
  }

  async function browseOutput(key) {
    const selected = await api()?.choose_folder?.();
    if (!selected) return;

    outputSettingsDirtyRef.current = true;

    const nextState = {
      ...state,
      [key]: selected,
    };

    setState(nextState);

    const hasInputs =
      Array.isArray(nextState.input_dirs) &&
      nextState.input_dirs.some(Boolean);
    const hasBothFolders = Boolean(
      String(nextState.derivatives_dir ?? "").trim() &&
      String(nextState.bids_output_dir ?? "").trim()
    );

    if (!hasInputs || !hasBothFolders) {
      return;
    }

    try {
      await persistOutputSettings(nextState);
    } catch (error) {
      setState(current => ({
        ...current,
        status: `Could not save output folders: ${String(error)}`,
      }));
    }
  }

  async function saveSettings() {
    outputSettingsDirtyRef.current = true;

    const hasInputs =
      Array.isArray(state.input_dirs) &&
      state.input_dirs.some(Boolean);
    const hasBothFolders = Boolean(
      String(state.derivatives_dir ?? "").trim() &&
      String(state.bids_output_dir ?? "").trim()
    );

    if (!hasInputs) {
      setState(current => ({
        ...current,
        status: "Add at least one EDF file or folder before saving output settings.",
      }));
      return;
    }

    if (!hasBothFolders) {
      setState(current => ({
        ...current,
        status: "Select both output folders before saving.",
      }));
      return;
    }

    try {
      await persistOutputSettings(state);
    } catch (error) {
      setState(current => ({
        ...current,
        status: `Could not save output folders: ${String(error)}`,
      }));
    }
  }

  async function run(operation) {

    const bridge = api();

    if (!bridge?.ephys_run_operation) {

      alert("The Electrophysiology Python bridge is unavailable.");

      return;

    }

    if (operation === "scrub" || operation === "preprocess") {
      if (operation === "scrub" && preprocessingMode !== "local" && records.some(record => record.include && recordingPlans[record.edf_path]?.trim)) {
        alert("Select Configure preprocessing to apply the crop, or clear the crop.");
        return;
      }

      if (!records.some(record => record.include)) {

        alert("Include at least one EDF recording before running Step 3A.");

        return;

      }

      if (!state.derivatives_dir || !state.bids_output_dir) {

        alert("Select and save both output folders before running Step 3A.");

        return;

      }

      if (operation === "scrub" && preprocessingMode === "local" && !preprocessingReady) { alert("Run preprocessing with the current settings first."); return; }
      if (operation === "preprocess") { setSubmittedPreprocessing(preprocessingKey); setScrubbedPreprocessing(""); }
      if (operation === "scrub") setScrubbedPreprocessing("");
      setProcessRunning(true);

      setState(current => ({

        ...current,

        status: operation === "preprocess" ? "Starting EDF preprocessing" : "Starting EDF metadata scrubbing",

      }));

    }

    try {

      await persistOutputSettings(state);

      const result = await bridge.ephys_run_operation({

        operation,

        preprocessing_mode: preprocessingMode,
        records: records.map(record => {
          const preparation = recordingPlans[record.edf_path] || {};
          const p = preprocessingPlans[record.edf_path] || {};
          const enabled = p.enabled || [];
          const has = id => enabled.includes(id);
          const preprocessing = {
            enabled, channels:has("channels")?p.channels:undefined,
            target:has("downsample")?p.target??null:null,
            notch:has("notch")?p.notch??null:null,
            kind:preparation.kind||"unspecified",
          };
          if (has("coreg")) preprocessing.coregistration = {channel:p.mapping?.channel, mapping:p.mapping, rows:(p.table?.rows||[]).map(row=>Object.fromEntries(Object.entries(p.mapping||{}).filter(([,column])=>column).map(([field,column])=>[field,row[column]])))};
          if (has("quality")) preprocessing.quality=p.quality;
          if (preparation.trim) { preprocessing.crop=true; preprocessing.start=Number(preparation.start); preprocessing.end=Number(preparation.end); }
          return { ...record, preparation, preprocessing };
        }),

        derivatives_dir: state.derivatives_dir,

        bids_output_dir: state.bids_output_dir,

        overwrite,

      });

      if (operation === "scrub" && preprocessingMode === "local" && result?.ok) setScrubbedPreprocessing(preprocessingKey);
      if (result?.status || result?.log) {

        setState(current => ({

          ...current,

          status: result?.status ?? current.status,

          logs: result?.log

            ? [...(current.logs ?? []), result.log]

            : current.logs,

        }));

      }

      if (operation === "review" && result?.ok) {

        setView("review");

        return;

      }

      if (operation === "bids" && result?.ok) {

        setView("bids");

        return;

      }

      await refreshProcessState();

      await refreshBidsAwareness();

    } catch (error) {

      setProcessRunning(false);
      if (operation === "preprocess") setSubmittedPreprocessing("");
      if (operation === "scrub") setScrubbedPreprocessing("");

      const message = String(error);

      setState(current => ({

        ...current,

        status: `Failed: ${message}`,

        logs: [...(current.logs ?? []), message],

      }));

      alert(message);

    }

  }

  function toggleRecord(id, include) {

    setRecords(current =>

      current.map(record =>

        record.id === id

          ? { ...record, include }

          : record

      )

    );

  }

  async function loadReview() {

    const pairs = await api()?.ephys_review_get_pairs?.();

    setReviewPairs(pairs ?? []);

    if (pairs?.length) {

      setReview(

        await api()?.ephys_review_get_pair?.(pairs[0].id)

      );

    }

  }

  async function selectPair(id) {

    setReview(await api()?.ephys_review_get_pair?.(id));

  }

  async function saveReview(linkedMetadata, saveMode = "all", annotationIndex = null) {
    if (!review) throw new Error("No EDF review is selected.");
    const annotations = annotationIndex == null
      ? review.scrubbed.annotations
      : review.scrubbed.annotations.slice(0, annotationIndex + 1);
    const updated = await api()?.ephys_review_save_pair?.(
      review.id, review.scrubbed.header, annotations, linkedMetadata, saveMode
    );
    if (!updated?.scrubbed) throw new Error("Save did not return the updated EDF review.");
    setReview(previous => ({
      ...updated,
      scrubbed: {
        ...updated.scrubbed,
        header: saveMode === "annotations" || saveMode === "metadata" ? previous.scrubbed.header : updated.scrubbed.header,
        annotations: saveMode === "header" || saveMode === "metadata" ? previous.scrubbed.annotations : updated.scrubbed.annotations,
      },
    }));
    return updated;
  }

  async function setReviewStatus(status) {

    if (!review) return;

    const next = await api()?.ephys_review_set_status?.(

      review.id,

      status

    );

    if (next) {

      setReview(next);

    }

    const pairs = await api()?.ephys_review_get_pairs?.();

    setReviewPairs(pairs ?? []);

    const acceptedExists = (pairs ?? []).some(
      pair => String(pair?.status ?? "") === "Accepted"
    );

    if (acceptedExists) {
      await refreshBidsAwareness(state);
    } else {
      setBidsState(null);
    }

    const currentState = await api()?.ephys_get_state?.();

    if (currentState?.process_stages) {

      const nextStages = {
        ...currentState.process_stages,
      };

      if (
        nextStages.metadata_bids === "not_started" &&
        bidsRecordsRef.current.length > 0
      ) {
        nextStages.metadata_bids =
          deriveMetadataBidsStage(
            bidsRecordsRef.current,
            "not_started"
          );
      }

      setProcessStages(current => ({

        ...current,

        ...nextStages,

      }));

    }

  }

  async function loadBids() {

    await refreshBidsAwareness();

  }

  const includedCount = useMemo(

    () => records.filter(record => record.include).length,

    [records]

  );

  const existingBidsOutputComplete = useMemo(() => {

    const outputRecords = bidsState?.records ?? [];

    return (

      outputRecords.length > 0 &&

      outputRecords.every(record => record.record_state === "completed_recorded")

    );

  }, [bidsState]);

  const workflowCompletion = useMemo(() => ({

    1: Boolean(state.derivatives_dir.trim() && state.bids_output_dir.trim()),

    2: includedCount > 0,

    3: currentScrubReady && (processStages.scrub === "complete" || (preprocessingMode !== "local" && includedCount > 0 && reviewPairs.length >= includedCount)),

    4: currentScrubReady && processStages.review === "complete",

    5: currentScrubReady && (processStages.metadata_bids === "complete" || existingBidsOutputComplete),

  }), [

    records.length,

    state.derivatives_dir,

    state.bids_output_dir,

    reviewPairs.length,

    includedCount,

    processStages.scrub,

    processStages.review,

    processStages.metadata_bids,

    existingBidsOutputComplete,
    currentScrubReady,
    preprocessingMode,

  ]);

  if (view === "home") {

    return (

      <div>

        <div className={styles.localTopbar}>
          <button
            className={styles.localBack}
            onClick={() => onNavigate?.("home")}
          >
            <ArrowLeft size={16} />
            Home
          </button>

          <span className={styles.localBreadcrumbChevron}>
            ›
          </span>

          <span className={styles.localBreadcrumbCurrent}>
            Electrophysiology
          </span>
        </div>

        <PageHeading

          eyebrow="ELECTROPHYSIOLOGY PIPELINE"

          title="Prepare electrophysiology data for research use"

        />

        <div className={styles.homeCards}>

          <button onClick={showEphysProcessing}>

            <Activity size={28} />

            <strong>Process electrophysiology data</strong>

            

          </button>

          <button onClick={() => onNavigate("patient-review")}>

            <Database size={28} />

            <strong>Review patient data</strong>

            

          </button>

        </div>

      </div>

    );

  }

  if (view === "review") {

    return (

      <EDFReview
        resources={resources}

        pairs={reviewPairs}

        review={review}

        onSelect={selectPair}

        onChange={setReview}

        onSave={saveReview}

        onSetStatus={setReviewStatus}

        onBack={showEphysProcessing}

        completedSteps={workflowCompletion}

        stageState={processStages.review}

        onContinue={() => setView("bids")}

      />

    );

  }

  if (view === "bids") {

    return (

      <EphysBids
        resources={resources}

        state={bidsState}

        overwrite={overwrite}

        completedSteps={workflowCompletion}

        stageState={workflowCompletion[5] ? "complete" : processStages.metadata_bids}

        onBack={() => setView("review")}

        resumeState={resumeBidsState}

        autoValidate={autoValidateBids}

        onCreateClinicalAssessment={onCreateClinicalAssessment}

        onStarted={() => {

          setOpenSection(5);

          setProcessStages(current => ({

            ...current,

            metadata_bids: "running",

          }));

          setProcessRunning(true);
          exportRefreshPendingRef.current = true;

          // Export runs while Step 5 remains visible.

        }}

      />

    );

  }

  return (

    <div>

      <div className={styles.localTopbar}>
        <button
          className={styles.localBack}
          onClick={showEphysHome}
        >
          <ArrowLeft size={16} />
          Electrophysiology
        </button>

        <span className={styles.localBreadcrumbChevron}>
          ›
        </span>

        <span className={styles.localBreadcrumbCurrent}>
          Process Recordings
        </span>
      </div>

      <PageHeading

        title="Process Recordings"

      />

      <WorkflowStepper current={openSection} completed={workflowCompletion} />

      <WorkflowSection

        number={1}

        complete={workflowCompletion[1]}

        title="Set output folders"

        open={openSection === 1}

        onOpen={() => setOpenSection(1)}

      >

        <div className={styles.folderStack}>

          <FolderField

            label="Derivatives folder (intermediate files)"

            value={state.derivatives_dir}

            onChange={value => {
            outputSettingsDirtyRef.current = true;
            setState(current => ({
              ...current,
              derivatives_dir: value,
            }));
          }}

            onBrowse={() => browseOutput("derivatives_dir")}

          />

          

          <FolderField

            label="Final BIDS output folder"

            value={state.bids_output_dir}

            onChange={value => {
            outputSettingsDirtyRef.current = true;
            setState(current => ({
              ...current,
              bids_output_dir: value,
            }));
          }}

            onBrowse={() => browseOutput("bids_output_dir")}

          />

          

        </div>

        <div className={styles.sectionFooter}>

          <div />

          <button

            className={styles.primary}

            disabled={processRunning || !state.derivatives_dir.trim() || !state.bids_output_dir.trim()}

            onClick={() => setOpenSection(2)}

          >

            Continue to Select Recordings

            <ArrowRight size={16} />

          </button>

        </div>

      </WorkflowSection>

      <WorkflowSection

        number={2}

        complete={workflowCompletion[2]}

        title="Select & prepare recordings"

        open={openSection === 2}

        onOpen={() => setOpenSection(2)}

      >

        <div className={styles.uploadGridSingle}>

          <UploadCard

            title="Add EDF files or folders"

            onChooseFiles={() => choose("files")}

            onChooseFolder={() => choose("folders")}

          />

        </div>

        <div className={styles.selectedBar}>

          <Database size={24} />

          <div>

            <strong>{ephysSize([...new Map(records.filter(r => r.include).map(r => [r.edf_path, r.size_bytes ?? 0])).values()].reduce((a,b)=>a+b,0))} selected</strong>

            <span>

              {(state.input_dirs ?? []).length} source{(state.input_dirs ?? []).length === 1 ? "" : "s"}

              <em>|</em>

              {includedCount} EDF file{includedCount === 1 ? "" : "s"} selected

            </span>

          </div>

          <details className={styles.selectedDetails}>

            <summary>View Selected Data</summary>

            <div className={styles.selectedPopover}>

              <section>

                <div className={styles.popoverHeader}>

                  <strong>Source files / folders</strong>

                  <button disabled={!selectedSources.length} onClick={removeSources}>

                    Remove selected

                  </button>

                </div>

                {(state.input_dirs ?? []).map((source, index) => (

                  <label key={`${source}-${index}`}>

                    <input

                      type="checkbox"

                      checked={selectedSources.includes(index)}

                      onChange={() =>

                        setSelectedSources(current =>

                          current.includes(index)

                            ? current.filter(item => item !== index)

                            : [...current, index]

                        )

                      }

                    />

                    <span>{source}</span>

                  </label>

                ))}

              </section>

              <table className={styles.table}>

                <thead>

                  <tr>

                    <th>Include</th>

                    <th>File Name</th>

                    <th>Source</th>
                    <th>File Size</th>

                  </tr>

                </thead>

                <tbody>

                  {records.map(record => (

                    <tr key={record.id}>

                      <td>

                        <input

                          type="checkbox"

                          checked={Boolean(record.include)}

                          onChange={event =>

                            toggleRecord(record.id, event.target.checked)

                          }

                        />

                      </td>

                      <td>{record.file_name}</td>

                      <td>{record.source_name}</td>
                      <td>{ephysSize(record.size_bytes)}</td>

                    </tr>

                  ))}

                </tbody>

              </table>

            </div>

          </details>

        </div>

        {includedCount > 0 && <EphysStorageEstimate records={records} />}
        {records.length > 0 && <RecordingPreparation records={records} plans={recordingPlans} onPlansChange={setRecordingPlans} disabled={processRunning} />}

        <EphysPreprocessing mode={preprocessingMode} onMode={setPreprocessingMode} records={records} plans={preprocessingPlans} onPlans={setPreprocessingPlans} preparation={recordingPlans} busy={processRunning} stage={state.process_stages?.preprocess} ready={preprocessingReady} configureOnly onRun={()=>run("preprocess")} />
        <div className={styles.sectionFooter}>

          <button type="button" className={styles.secondary} disabled={processRunning} onClick={()=>setOpenSection(1)}>Back to Output Folders</button>

          <button

            className={styles.primary}

            disabled={processRunning || includedCount===0 || !state.derivatives_dir.trim() || !state.bids_output_dir.trim()}

            onClick={async () => { try { const saved = await persistOutputSettings(state); if (saved) setOpenSection(3); } catch (error) { alert(String(error)); } }}

          >

            Continue to Process

            <ArrowRight size={16} />

          </button>

        </div>

      </WorkflowSection>

      <WorkflowSection

        number={3}

        complete={workflowCompletion[3]}

        title="Process recordings"

        open={openSection === 3}

        onOpen={() => setOpenSection(3)}

      >

        {preprocessingMode === "local" && <EphysPreprocessing mode={preprocessingMode} onMode={setPreprocessingMode} records={records} plans={preprocessingPlans} onPlans={setPreprocessingPlans} preparation={recordingPlans} busy={processRunning} stage={state.process_stages?.preprocess} ready={preprocessingReady} executeOnly onRun={()=>run("preprocess")} onEdit={()=>setOpenSection(2)} />}
        <div className={styles.processGridSingle}>

          <ProcessCard

            number="3A"

            title="Scrub Included EDFs"

            state={processStages.scrub === "running" ? "running" : workflowCompletion[3] ? "complete" : processStages.scrub}

            disabled={processRunning || (preprocessingMode === "local" && !preprocessingReady) || includedCount === 0 || !state.derivatives_dir || !state.bids_output_dir}

            onClick={() => run("scrub")}

          />

        </div>

        <label className={styles.overwrite}>

          <input

            type="checkbox"

            checked={overwrite}

            onChange={event => setOverwrite(event.target.checked)}

          />

          Overwrite existing staged, scrubbed, or exact BIDS outputs

        </label>

        {processRunning && <button type="button" className={styles.secondary} onClick={async () => { try { await api()?.ephys_stop_operation?.(); await refreshProcessState(); } catch (e) { alert(String(e)); } }}>Stop Current Process</button>}
        <div className={styles.statusPanel}>

          <div className={styles.statusHeader}>

            <div>

              <strong>Pipeline status</strong>

              <span>{state.status}</span>
              <button type="button" className={styles.secondary} onClick={() =>
                navigator.clipboard?.writeText((state.logs ?? []).join("\n") || "Dashboard ready.")
              }>Copy All</button>

            </div>

          </div>

          <pre className={styles.log}>

            {(state.logs ?? []).join("\n") || "Dashboard ready."}

          </pre>

        </div>

        <div className={styles.sectionFooter}>

          <div />

          <button

            className={styles.primary}

            disabled={processRunning || !workflowCompletion[3]}

            onClick={() => setOpenSection(4)}

          >

            Continue to Review

            <ArrowRight size={16} />

          </button>

        </div>

      </WorkflowSection>

      <WorkflowSection

        number={4}

        complete={workflowCompletion[4]}

        title="Review de-identification"

        open={openSection === 4}

        onOpen={() => setOpenSection(4)}

      >

        <WorkflowStatusCard

          title="Review processed recordings"

          state={workflowCompletion[4] ? "complete" : processStages.review}

        />

        <div className={styles.sectionFooter}>

          <button className={styles.secondary} onClick={() => setOpenSection(3)}>

            Back to Processing

          </button>

          <button className={styles.primary} onClick={() => run("review")}>

            Open EDF Review

            <ArrowRight size={16} />

          </button>

        </div>

      </WorkflowSection>

      <WorkflowSection

        number={5}

        complete={workflowCompletion[5]}

        title="Metadata & BIDS"

        open={openSection === 5}

        onOpen={() => setOpenSection(5)}

      >

        <WorkflowStatusCard

          title="Complete metadata and export"

          state={workflowCompletion[5] ? "complete" : processStages.metadata_bids}

        />

        <div className={styles.sectionFooter}>

          <button className={styles.secondary} onClick={() => setOpenSection(4)}>

            Back to Review

          </button>

          <button

            className={styles.primary}

            disabled={processRunning}

            onClick={() => run("bids")}

          >

            {workflowCompletion[5] ? "Review Metadata & BIDS" : "Open Metadata & BIDS"}

            <ArrowRight size={16} />

          </button>

        </div>

      </WorkflowSection>

      <EphysResources resources={resources} />
      <section className={styles.statusPanel}>
        <div className={styles.statusHeader}>
          <div><strong>Pipeline Log</strong></div>
          <div className={styles.ephysLogActions}>
            {globalLogOpen && <button type="button" className={styles.secondary}
              onClick={() => navigator.clipboard?.writeText((state.logs ?? []).join("\n") || "Dashboard ready.")}>Copy All</button>}
            <button type="button" className={styles.secondary}
              aria-expanded={globalLogOpen}
              onClick={() => setGlobalLogOpen(open => !open)}>{globalLogOpen ? "Hide Log" : "Show Log"}</button>
          </div>
        </div>
        {globalLogOpen && <pre className={styles.log} style={{userSelect:"text",WebkitUserSelect:"text"}}>
          {(state.logs ?? []).join("\n") || "Dashboard ready."}
        </pre>}
      </section>

      

    </div>

  );

}

function ephysSize(bytes) {
  if (bytes == null || !Number.isFinite(Number(bytes))) return "—";
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${(bytes/1000).toFixed(1)} KB`;
  if (bytes < 1e9) return `${(bytes/1e6).toFixed(1)} MB`;
  return `${(bytes/1e9).toFixed(2)} GB`;
}

function EphysStorageEstimate({ records }) {
  const [openHelp, setOpenHelp] = useState(null);
  const estimate = useMemo(() => {
    const selected = [...new Map(records.filter(r => r.include).map(r => [r.edf_path, r])).values()];
    if (!selected.length || selected.some(r => !r.edf_path || !Number.isSafeInteger(r.size_bytes) || r.size_bytes <= 0)) return null;
    const mib = 1024 ** 2;
    const gib = 1024 ** 3;
    const raw = selected.reduce((sum, r) => sum + r.size_bytes, 0);
    // EDF samples remain 16-bit. Allow for EDF+ record padding,
    // annotation channels, and metadata. These are planning allowances,
    // not validated upper bounds on output size.
    const scrubbed = selected.map(r => Math.ceil(r.size_bytes * 1.10) + mib);
    const scrubbedTotal = scrubbed.reduce((sum, n) => sum + n, 0);
    const intermediate = raw + scrubbedTotal;
    const final = scrubbedTotal + selected.length * mib;
    const working = scrubbed.reduce((largest, n) => Math.max(largest, n), 0);
    const reserve = Math.max(gib, Math.ceil((intermediate + final + working) * 0.10));
    return { intermediate, final, working, reserve, total: intermediate + final + working + reserve };
  }, [records]);
  const metrics = estimate ? [
    ["final", "Final BIDS output", estimate.final, "Estimated EDF exports and metadata. Assumes all included recordings are exported, with allowances for EDF+ overhead and sidecars."],
    ["intermediate", "Intermediate files", estimate.intermediate, "Estimated combined size of staged raw EDF copies and scrubbed EDF files with metadata. Existing reusable copies are not deducted. Automatic intermediate cleanup is not currently available in electrophysiology."],
    ["working", "Working space + reserve", estimate.working + estimate.reserve, "Temporary space for the largest estimated scrubbed recording, plus a 10% reserve (at least 1 GiB). Recordings are processed sequentially."],
    ["total", "Recommended free space", estimate.total, "Combined estimated additional storage for intermediate files, final exports, working space and reserve. Uses selected file sizes, a provisional 10% EDF+ overhead allowance and 1 MiB per recording for metadata at each output stage. Not a validated upper bound; actual size may differ."],
  ] : [];
  return <section className={styles.resourcePanel}>
    <h3>Estimated storage requirements</h3>
    {estimate ? <div className={styles.resourceGrid}>
      {metrics.map(([key, label, bytes, explanation]) => (
        <div key={key}>
          <div className={styles.estimateLabel}>
            <span>{label}</span>
            <button type="button" className={styles.estimateHelpButton}
              aria-label={`About ${label}`} aria-expanded={openHelp === key}
              aria-controls={`ephys-storage-help-${key}`}
              onClick={() => setOpenHelp(current => current === key ? null : key)}
              onKeyDown={event => { if (event.key === "Escape") setOpenHelp(null); }}>
              <CircleHelp size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
          <strong>{ephysSize(bytes)}</strong>
          <div id={`ephys-storage-help-${key}`} className={styles.estimateHelpText} hidden={openHelp !== key}>{explanation}</div>
        </div>
      ))}
    </div> : <span role="status">Storage estimate unavailable.</span>}
  </section>;
}

function EphysResources({ resources: r }) {
  const budget = useProcessingBudget(r);
  return <section className={styles.resourcePanel}>
    <h3>System resources</h3>
    <ProcessingModeControl resources={r} />
    {r?.error ? <div role="status">Resource readings unavailable</div> : <div className={styles.resourceGrid}>
      <div><span>Available RAM</span><strong>{ephysSize(r?.ram_available)}</strong><small>of {ephysSize(r?.ram_total)}</small></div>
      <div><span>CPU usage</span><strong>{r?.cpu == null ? "—" : Math.round(r.cpu)+"%"}</strong><small>{r?.physical_cores ?? "—"} physical · {r?.cpu_cores ?? "—"} logical cores</small></div>
      <div><span>Processing thread budget</span><strong>{budget}</strong></div>
      <div><span>Available storage</span><strong>{ephysSize(r?.system_disk?.free)}</strong><small>of {ephysSize(r?.system_disk?.total)}</small></div>
      {r?.derivatives_disk && <div><span>Derivatives storage</span><strong>{ephysSize(r.derivatives_disk.free)}</strong></div>}
      {r?.bids_disk && <div><span>Final output storage</span><strong>{ephysSize(r.bids_disk.free)}</strong></div>}
    </div>}
    {r?.ram_available != null && r.ram_available < r.ram_startup_required && <div role="status">Low available RAM. Close other applications before processing.</div>}
  </section>;
}

function WorkflowStepper({ current, completed = {} }) {

  const steps = [

    [1, "Set Output Folders"],

    [2, "Select & Prepare"],

    [3, "Process"],

    [4, "Review"],

    [5, "Metadata & BIDS"],

  ];

  return (

    <div className={styles.stepper}>

      {steps.map(([number, label], index) => {

        const isComplete = Boolean(completed[number]);

        const isActive = number === current;

        return (

          <div className={styles.stepItem} key={label}>

            <div

              className={`${styles.stepCircle} ${

                isComplete

                  ? styles.stepDone

                  : isActive

                    ? styles.stepActive

                    : ""

              }`}

            >

              {isComplete ? <Check size={15} strokeWidth={2.5} /> : number}

            </div>

            <span className={isComplete ? styles.stepLabelDone : ""}>{label}</span>

            {index < steps.length - 1 && (

              <div className={`${styles.stepLine} ${isComplete ? styles.stepLineDone : ""}`} />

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

  onOpen,

  children,

}) {

  return (

    <section

      className={`${styles.workflowSection} ${open ? styles.workflowOpen : ""} ${

        complete ? styles.workflowComplete : ""

      }`}

    >

      <button className={styles.workflowHeader} onClick={onOpen}>

        <span className={`${styles.sectionNumber} ${complete ? styles.sectionNumberDone : ""}`}>

          {complete ? <Check size={17} strokeWidth={2.5} /> : number}

        </span>

        <span className={styles.workflowTitle}>

          <strong>{title}</strong>

          {subtitle && <small>{subtitle}</small>}

        </span>

        {!open && (

          <span className={complete ? styles.completeLabel : styles.goButton}>

            {complete ? "Complete" : "Go to Section"}

          </span>

        )}

        <ChevronDown

          size={18}

          className={open ? styles.chevronOpen : ""}

        />

      </button>

      {open && <div className={styles.workflowBody}>{children}</div>}

    </section>

  );

}

function UploadCard({

  title,

  text,

  onChooseFiles,

  onChooseFolder,

}) {

  return (

    <div className={styles.uploadCard}>

      <div className={styles.uploadIcon}>

        <Upload size={26} strokeWidth={1.8} />

      </div>

      <div className={styles.uploadCopy}>

        <strong>{title}</strong>

        {text && <p>{text}</p>}

        <div className={styles.uploadActions}>

          <button className={styles.uploadPrimary} onClick={onChooseFiles}>

            Choose Files…

          </button>

          <button className={styles.uploadLink} onClick={onChooseFolder}>

            Choose Folder…

          </button>

        </div>

      </div>

    </div>

  );

}

function WorkflowStatusCard({ title, description, state = "not_started" }) {

  const label = {

    not_started: "Not started",

    running: "In progress",

    complete: "Completed",

    failed: "Needs attention",

  }[state] ?? "Not started";

  return (

    <div className={`${styles.workflowStatusCard} ${styles[`workflowStatus_${state}`] ?? ""}`}>

      <div className={`${styles.workflowStatusIcon} ${styles[`workflowStatusIcon_${state}`] ?? ""}`}>

        {state === "complete" ? (

          <CheckCircle2 size={20} strokeWidth={2} />

        ) : state === "running" ? (

          <RefreshCw
            className={styles.workflowStatusSpinner}
            size={20}
            strokeWidth={2}
          />

        ) : (

          <span className={styles.workflowStatusDot} />

        )}

      </div>

      <div className={styles.workflowStatusCopy}>

        <div className={styles.workflowStatusTitleRow}>

          <strong>{title}</strong>

          <span className={`${styles.workflowStatusBadge} ${styles[`workflowStatusBadge_${state}`] ?? ""}`}>

            {state === "complete" && <CheckCircle2 size={14} />}

            {state === "running" && (
              <RefreshCw
                className={styles.workflowStatusSpinner}
                size={13}
              />
            )}

            {label}

          </span>

        </div>

        {description && <p>{description}</p>}

      </div>

    </div>

  );

}

function ProcessCard({

  number,

  title,

  text,

  state = "not_started",

  disabled = false,

  onClick,

}) {

  const label =

    state === "running"

      ? "Running…"

      : state === "complete"

        ? "Reprocess"

        : "Run";

  return (

    <button

      type="button"

      className={`${styles.processCard} ${

        state === "complete" ? styles.processCardComplete : ""

      } ${state === "running" ? styles.processCardRunning : ""}`}

      disabled={disabled}

      onClick={onClick}

    >

      <span>{number}</span>

      <strong>{title}</strong>

      {text && <p>{text}</p>}

      <span className={styles.processCardAction}>{label}</span>

      <Play size={17} />

    </button>

  );

}

function PageHeading({ eyebrow, title, text }) {

  return (

    <header className={styles.heading}>

      {eyebrow && <span>{eyebrow}</span>}

      <h1>{title}</h1>

      <p>{text}</p>

    </header>

  );

}

function FolderField({ label, value, onChange, onBrowse }) {

  return (

    <label className={styles.folderField}>

      <span>{label}</span>

      <div>

        <input

          value={value ?? ""}

          onChange={event => onChange(event.target.value)}

        />

        <button onClick={onBrowse}>

          <FolderOpen size={16} />

          Browse…

        </button>

      </div>

    </label>

  );

}

function EDFReview({
  resources,

  pairs,

  review,

  onSelect,

  onChange,

  onSave,

  onSetStatus,

  onBack,

  onContinue,

  completedSteps,

  stageState,

}) {

  const [rejectOpen, setRejectOpen] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewSource, setPreviewSource] = useState("scrubbed");
  const [previewStart, setPreviewStart] = useState(0);
  const [previewWindow, setPreviewWindow] = useState(10);
  const [previewMode, setPreviewMode] = useState("stacked");
  const [previewSliderStart, setPreviewSliderStart] = useState(0);
  const [previewChannels, setPreviewChannels] = useState([]);
  const [previewError, setPreviewError] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  useEffect(() => {
    setPreview(null);
    setPreviewStart(0);
    setPreviewSliderStart(0);
    setPreviewChannels([]);
  }, [review?.id]);
  useEffect(() => {
    if (!review?.id) return;
    let active = true;
    setPreviewBusy(true);
    setPreviewError("");
    api()?.ephys_review_signal_preview?.(review.id, previewSource, previewStart, previewWindow, previewChannels)
      .then(value => { if (active) setPreview(value); })
      .catch(error => { if (active) setPreviewError(String(error)); })
      .finally(() => { if (active) setPreviewBusy(false); });
    return () => { active = false; };
  }, [review?.id, previewSource, previewStart, previewWindow, previewChannels.join("|")]);
  function insertAnnotationAt(seconds) {
    if (!review) return;
    onChange({
      ...review, scrubbed: {
        ...review.scrubbed,
        annotations: [...(review.scrubbed.annotations ?? []), {
          onset: Math.max(0, Number(seconds.toFixed(3))),
          duration: 0, description: "",
        }],
      },
    });
  }
  const [metadataText, setMetadataText] = useState("{}");
  const [metadataError, setMetadataError] = useState("");
  const [saveStatus, setSaveStatus] = useState({ type: "", message: "" });
  const [savingReview, setSavingReview] = useState(false);
  const [headerSaveStatus, setHeaderSaveStatus] = useState("");
  const [annotationSaveStatus, setAnnotationSaveStatus] = useState({});
  useEffect(() => {
    setMetadataText(JSON.stringify(review?.linked_metadata ?? {}, null, 2));
    setMetadataError("");
    setSaveStatus({ type: "", message: "" });
  }, [review?.id, review?.scrubbed?.path]); 
  async function saveHeaderOnly() {
    setHeaderSaveStatus("Saving header…");
    try {
      await onSave(null, "header");
      setHeaderSaveStatus("EDF header saved successfully.");
    } catch (error) {
      setHeaderSaveStatus(`Header save failed: ${String(error)}`);
    }
  }
  async function saveAnnotationOnly(index) {
    setAnnotationSaveStatus(current => ({...current, [index]: "Saving annotation…"}));
    try {
      await onSave(null, "annotations");
      setAnnotationSaveStatus(current => ({...current, [index]: "EDF annotations saved successfully."}));
    } catch (error) {
      setAnnotationSaveStatus(current => ({...current, [index]: `Annotation save failed: ${String(error)}`}));
    }
  }
  async function saveLinkedRecording() {
    if (savingReview) return;
    setSavingReview(true);
    setSaveStatus({ type: "", message: "" });
    try {
      const metadata = JSON.parse(metadataText);
      if (!metadata || Array.isArray(metadata) || typeof metadata !== "object") {
        throw new Error("The metadata must be a JSON object.");
      }
      setMetadataError("");
      const saved = await onSave(metadata, "metadata");
      setMetadataText(JSON.stringify(saved.linked_metadata ?? metadata, null, 2));
      setSaveStatus({
        type: "success",
        message: "Linked JSON metadata saved successfully.",
      });
    } catch (error) {
      const message = String(error?.message ?? error);
      setMetadataError(message);
      setSaveStatus({ type: "error", message: `Save failed: ${message}` });
    } finally {
      setSavingReview(false);
    }
  }

  const acceptedCount = pairs.filter(

    pair => pair.status === "Accepted"

  ).length;

  const rejectedCount = pairs.filter(

    pair => pair.status === "Rejected - Not Included"

  ).length;

  const pendingCount = pairs.filter(

    pair => !["Accepted", "Rejected - Not Included", "On Hold"].includes(pair.status)

  ).length;

  const reviewComplete = pairs.length > 0 && pendingCount === 0;

  const canContinue = reviewComplete && acceptedCount > 0;

  function setHeader(field, value) {

    onChange({

      ...review,

      scrubbed: {

        ...review.scrubbed,

        header: {

          ...review.scrubbed.header,

          [field]: value,

        },

      },

    });

  }

  function updateAnnotation(index, key, value) {

    const next = [...review.scrubbed.annotations];

    next[index] = { ...next[index], [key]: value };

    onChange({

      ...review,

      scrubbed: {

        ...review.scrubbed,

        annotations: next,

      },

    });

  }

  function addAnnotation() {

    onChange({

      ...review,

      scrubbed: {

        ...review.scrubbed,

        annotations: [

          ...(review.scrubbed.annotations ?? []),

          { onset: 0, duration: 0, description: "" },

        ],

      },

    });

  }

  function removeAnnotation(index) {

    onChange({

      ...review,

      scrubbed: {

        ...review.scrubbed,

        annotations: review.scrubbed.annotations.filter(

          (_, itemIndex) => itemIndex !== index

        ),

      },

    });

  }

  async function acceptCurrent() {

    await onSetStatus("Accepted");

  }

  async function holdCurrent() {
    await onSetStatus("On Hold");
  }

  async function rejectCurrent() {

    await onSetStatus("Rejected - Not Included");

    setRejectOpen(false);

  }

  return (

    <div>

      <button className={styles.backLink} onClick={onBack}>

        <ArrowLeft size={16} />

        Back to Processing

      </button>

      <PageHeading

        title="Electrophysiology De-identification Review"

      />

      <WorkflowStepper current={4} completed={completedSteps} />
      <EphysResources resources={resources} />

      <WorkflowStatusCard

        title="Review processed recordings"

        description={`${acceptedCount} accepted, ${rejectedCount} rejected, ${pendingCount} pending. Review every recording before continuing.`}

        state={reviewComplete ? "complete" : stageState}

      />

      <div className={styles.reviewLayout}>

        <aside className={styles.pairList}>

          <h3>EDF files</h3>

          <div className={styles.pairListStack}>

            {[...pairs].sort((a,b) => {
              const rank = p => p.status === "Pending" ? 0 :
                String(p.status).startsWith("On Hold") ? 1 :
                p.exported && p.status === "Accepted" ? 3 :
                p.status === "Accepted" ? 2 :
                String(p.status).startsWith("Rejected") ? 4 : 0;
              return rank(a)-rank(b);
            }).map(pair => (
              <button key={pair.id} onClick={() => onSelect(pair.id)}
                className={`${review?.id === pair.id ? styles.activePair : ""} ${
                  pair.exported && pair.status === "Accepted" ? styles.ephysReviewExported :
                  pair.status === "Accepted" ? styles.ephysReviewAccepted :
                  String(pair.status).startsWith("On Hold") ? styles.ephysReviewHold :
                  String(pair.status).startsWith("Rejected") ? styles.ephysReviewRejected :
                  styles.ephysReviewPending
                }`}>
                <span className={styles.pairStatus}>
                  [{pair.exported && pair.status === "Accepted" ? "Already Exported" : pair.status ?? "Pending"}]
                </span>
                <span>{pair.label}</span>
              </button>
            ))}

          </div>

        </aside>

        <div className={styles.reviewMain}>

          {!review ? (

            <div className={styles.empty}>No matching EDF pairs.</div>

          ) : (

            <>

              <section className={styles.reviewOverview}>

                <div>

                  <span>Current recording</span>

                  <strong>{review.label}</strong>

                </div>

                <div>

                  <span>Review status</span>

                  <strong>{review.status ?? "Pending"}</strong>

                </div>

                <div>

                  <span>Raw annotations</span>

                  <strong>{review.raw.annotations?.length ?? 0}</strong>

                </div>

                <div>

                  <span>Scrubbed annotations</span>

                  <strong>{review.scrubbed.annotations?.length ?? 0}</strong>

                </div>

              </section>

              <section className={styles.card}>

                <div className={styles.reviewCardHeading}>

                  <div>

                    <h2>Raw versus scrubbed header</h2>

                    <p>Raw values are read-only. Edit the scrubbed header and save below.</p>

                  </div>



                </div>

                <table className={styles.table}>

                  <thead>

                    <tr>

                      <th>Field</th>

                      <th>Raw</th>

                      <th>Scrubbed</th>

                    </tr>

                  </thead>

                  <tbody>

                    {Array.from(

                      new Set([

                        ...Object.keys(review.raw.header ?? {}),

                        ...Object.keys(review.scrubbed.header ?? {}),

                      ])

                    )

                      .sort()

                      .map(field => {

                        const editable = field !== "annotations";

                        return (

                          <tr key={field}>

                            <td>{field}</td>

                            <td>{String(review.raw.header?.[field] ?? "")}</td>

                            <td>

                              {editable ? (

                                <input

                                  value={String(review.scrubbed.header?.[field] ?? "")}

                                  onChange={event => setHeader(field, event.target.value)}

                                />

                              ) : (

                                String(review.scrubbed.header?.[field] ?? "")

                              )}

                            </td>

                          </tr>

                        );

                      })}

                  </tbody>

                </table>
                <div className={styles.ephysReviewSectionSave}><button type="button" className={styles.secondary} onClick={saveHeaderOnly}><Save size={16}/> Save EDF header</button><p role="status" aria-live="polite">{headerSaveStatus}</p></div>

              </section>

              <section className={styles.card}>
                <h2>EDF signal preview</h2>
                <p className={styles.helpText}>Click the waveform to add an annotation. Save changes to the EDF.</p>
                <div className={styles.ephysPreviewControls}>
                  <label>Recording
                    <select value={previewSource} onChange={e => setPreviewSource(e.target.value)}>
                      <option value="scrubbed">Scrubbed EDF</option>
                      <option value="raw">Raw EDF (read only)</option>
                    </select>
                  </label>
                  <label>Time window
                    <select value={previewWindow} onChange={e => setPreviewWindow(Number(e.target.value))}>
                      {[5,10,30,60].map(seconds => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
                    </select>
                  </label>
                  <button type="button" className={styles.secondary} disabled={previewStart <= 0} onClick={() => { const next = Math.max(0, previewStart-previewWindow); setPreviewSliderStart(next); setPreviewStart(next); }}>Previous</button>
                  <button type="button" className={styles.secondary} disabled={previewStart + previewWindow >= Number(preview?.duration_seconds ?? Infinity)} onClick={() => { const next = Math.min(Math.max(0, Number(preview?.duration_seconds ?? 0) - previewWindow), previewStart+previewWindow); setPreviewSliderStart(next); setPreviewStart(next); }}>Next</button>
                </div>
                <div className={styles.ephysPreviewModeControls} role="group" aria-label="Waveform display mode">
                  <button type="button" className={previewMode === "stacked" ? styles.ephysPreviewModeActive : ""} aria-pressed={previewMode === "stacked"} onClick={() => setPreviewMode("stacked")}>Stacked</button>
                  <button type="button" className={previewMode === "overlay" ? styles.ephysPreviewModeActive : ""} aria-pressed={previewMode === "overlay"} onClick={() => setPreviewMode("overlay")}>Overlay</button>
                </div>
                {preview && (
                  <div className={styles.ephysPreviewWindowSlider}>
                    <label htmlFor="ephys-step4-start-slider">Viewing window start: {previewSliderStart.toFixed(1)} sec</label>
                    <input id="ephys-step4-start-slider" type="range" min="0"
                      max={Math.max(0, Number(preview.duration_seconds ?? 0) - previewWindow)}
                      step="0.5" value={Math.min(previewSliderStart, Math.max(0, Number(preview.duration_seconds ?? 0) - previewWindow))}
                      onChange={e => setPreviewSliderStart(Number(e.target.value))}
                      onPointerUp={() => setPreviewStart(previewSliderStart)}
                      onKeyUp={() => setPreviewStart(previewSliderStart)}
                      onMouseUp={() => setPreviewStart(previewSliderStart)}
                      onTouchEnd={() => setPreviewStart(previewSliderStart)}
                    />
                    <div className={styles.ephysPreviewSliderLabels}>
                      <span>0 sec</span>
                      <button type="button" className={styles.secondary} onClick={() => setPreviewStart(previewSliderStart)}>Go to selected time</button>
                      <span>{Math.max(0, Number(preview.duration_seconds ?? 0) - previewWindow).toFixed(1)} sec</span>
                    </div>
                  </div>
                )}
                {previewError && <p role="alert">{previewError}</p>}
                {previewBusy && <p role="status">Loading recording signals…</p>}
                {preview && <>
                  <p className={styles.helpText}>Showing {preview.start_seconds.toFixed(1)}–{(preview.start_seconds+preview.window_seconds).toFixed(1)} s of {Math.round(preview.duration_seconds)} s. Click any trace to add a time-stamped event.</p>
                  <div className={styles.ephysPreviewChannelList}>
                    {(preview.channel_labels ?? []).map(label => <label key={label}>
                      <input type="checkbox" checked={(previewChannels.length ? previewChannels : preview.selected_channels ?? []).includes(label)}
                        onChange={() => { const current = previewChannels.length ? previewChannels : preview.selected_channels ?? [];
                          setPreviewChannels(current.includes(label) ? current.filter(v => v !== label) : [...current,label]); }} /> {label}
                    </label>)}
                  </div>
                  <div className={styles.ephysWaveformStack}>
                    {previewMode === "stacked" && (preview.signals ?? []).map(channel => {
                      const values = channel.values ?? [];
                      const low = Math.min(...values), high = Math.max(...values);
                      const spread = Math.max(1e-9, high-low);
                      const points = values.map((value,i) => `${(i/Math.max(1,values.length-1))*1000},${55-(value-low)/spread*48}`).join(" ");
                      return <div className={styles.ephysWaveformRow} key={channel.label}>
                        <strong>{channel.label}</strong>
                        <svg viewBox="0 0 1000 64" preserveAspectRatio="none"
                          role="button" aria-label={`Add annotation on ${channel.label}`}
                          onClick={event => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            insertAnnotationAt(Number(preview.start_seconds) + Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width))*Number(preview.window_seconds));
                          }}>
                          <polyline points={points} fill="none" stroke="#287aa9" strokeWidth="1.3" vectorEffect="non-scaling-stroke"/>
                          {(review.scrubbed.annotations ?? []).filter(a => Number(a.onset) >= preview.start_seconds && Number(a.onset) <= preview.start_seconds+preview.window_seconds).map((a,i) => {
                            const x=(Number(a.onset)-preview.start_seconds)/preview.window_seconds*1000;
                            return <line key={i} x1={x} x2={x} y1="0" y2="64" stroke="#cb8a21" strokeWidth="2" vectorEffect="non-scaling-stroke"/>;
                          })}
                        </svg>
                      </div>;
                    })}
                    {previewMode === "overlay" && (
                      <div className={styles.ephysWaveformOverlay}>
                        <strong>Overlay (all selected channels)</strong>
                        <div className={styles.ephysOverlayLegend} aria-label="Overlay channel legend">
                          {(preview.signals ?? []).map((channel,index) => {
                            const colors = ["#287aa9","#b46b35","#7d5ca8","#3c9276","#ba5976"];
                            return <span key={channel.label}><i style={{background:colors[index % colors.length]}} aria-hidden="true" />{channel.label}</span>;
                          })}
                        </div>
                        <svg viewBox="0 0 1000 190" preserveAspectRatio="none" role="button" aria-label="Add annotation on overlaid waveforms"
                          onClick={event => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            insertAnnotationAt(Number(preview.start_seconds) + Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width))*Number(preview.window_seconds));
                          }}>
                          {(preview.signals ?? []).map((channel,index) => {
                            const values=channel.values ?? [];
                            if (!values.length) return null;
                            const low=Math.min(...values), high=Math.max(...values), spread=Math.max(1e-9,high-low);
                            const pts=values.map((value,i) => `${i/Math.max(1,values.length-1)*1000},${95-(value-low)/spread*135+67.5}`).join(" ");
                            const colors=["#287aa9","#b46b35","#7d5ca8","#3c9276","#ba5976"];
                            return <polyline key={channel.label} points={pts} stroke={colors[index%colors.length]} strokeOpacity=".75" strokeWidth="1.2" vectorEffect="non-scaling-stroke" fill="none"/>;
                          })}
                          {(review.scrubbed.annotations ?? []).filter(a => Number(a.onset)>=preview.start_seconds && Number(a.onset)<=preview.start_seconds+preview.window_seconds).map((a,i)=>{
                            const x=(Number(a.onset)-preview.start_seconds)/preview.window_seconds*1000;
                            return <line key={i} x1={x} x2={x} y1="0" y2="190" stroke="#cb8a21" strokeWidth="2" vectorEffect="non-scaling-stroke"/>;
                          })}
                        </svg>
                      </div>
                    )}
                  </div>
                </>}
              </section>

              <section className={styles.card}>

                <h2>Annotations</h2>

                <div className={styles.annotationGrid}>

                  <div>

                    <h3>Raw EDF annotations</h3>

                    {(review.raw.annotations ?? []).length === 0 ? (

                      <div className={styles.annotationEmpty}>No annotations.</div>

                    ) : (

                      (review.raw.annotations ?? []).map((row, index) => (

                        <div className={styles.annotationRow} key={index}>

                          <span>{row.onset}</span>

                          <span>{row.duration}</span>

                          <span>{row.description}</span>

                        </div>

                      ))

                    )}

                  </div>

                  <div>

                    <div className={styles.annotationHeader}>

                      <h3>Scrubbed EDF annotations</h3>

                      <button onClick={addAnnotation}>Add</button>

                    </div>

                    <p className={styles.helpText}>Onset: seconds from recording start. Duration: seconds (0 for an instant). Description required.</p>
                    {(review.scrubbed.annotations ?? []).length === 0 ? (
                      <div className={styles.annotationEmpty}>No annotations. Select Add to describe an event.</div>
                    ) : (
                      (review.scrubbed.annotations ?? []).map((row, index) => (
                        <div className={styles.ephysAnnotationCard} key={index}>
                          <div className={styles.ephysAnnotationCardHeading}>
                            <strong>Annotation {index + 1}</strong>
                            <button type="button" onClick={() => removeAnnotation(index)}>Remove</button>
                          </div>
                          <div className={styles.ephysAnnotationInputs}>
                            <label><span>Onset (seconds)</span>
                              <input aria-label={`Annotation ${index + 1} onset in seconds`}
                                type="number" min="0" step="any" value={row.onset}
                                onChange={event => updateAnnotation(index, "onset", Number(event.target.value))} />
                            </label>
                            <label><span>Duration (seconds)</span>
                              <input aria-label={`Annotation ${index + 1} duration in seconds`}
                                type="number" min="0" step="any" value={row.duration}
                                onChange={event => updateAnnotation(index, "duration", Number(event.target.value))} />
                            </label>
                          </div>
                          <label className={styles.ephysAnnotationDescription}><span>Event description</span>
                            <input aria-label={`Annotation ${index + 1} description`}
                              placeholder="e.g., Eyes closed or seizure onset" value={row.description}
                              onChange={event => updateAnnotation(index, "description", event.target.value)} />
                          </label>
                          <div className={styles.ephysReviewSectionSave}>
                            <button type="button" className={styles.secondary} onClick={() => saveAnnotationOnly(index)}>
                              <Save size={16} /> Save annotation {index + 1}
                            </button>
                            <p role="status" aria-live="polite">{annotationSaveStatus[index] ?? ""}</p>
                          </div>
                        </div>
                      ))
                    )}

                  </div>

                </div>

              </section>

              <section className={styles.card}>
                <h2>Linked recording metadata</h2>
                <p>Save JSON changes before export. Existing final exports are not overwritten automatically.</p>
                <textarea className={styles.ephysLinkedMetadataEditor}
                  value={metadataText} rows={12}
                  onChange={event => { setMetadataText(event.target.value); setSaveStatus({ type: "", message: "" }); }}
                  spellCheck={false} aria-label="Linked recording JSON metadata" />
                {saveStatus.message && (
                  <p role="status" aria-live="polite" style={{
                    color: saveStatus.type === "success" ? "#276842" : "#a63a45",
                    fontWeight: 650,
                    marginTop: 10,
                  }}>{saveStatus.message}</p>
                )}
                <button type="button" className={styles.secondary} disabled={savingReview} onClick={saveLinkedRecording}>
                  {savingReview ? "Saving linked metadata…" : "Save linked metadata"}
                </button>
              </section>

              <div className={styles.reviewDecisionFooter}>

                <div>

                  <strong>{review.label}</strong>

                  <span>Review status: {review.status ?? "Pending"}</span>

                </div>

                <div className={styles.reviewDecisionActions}>

                  <button className={styles.secondary} onClick={holdCurrent}>
                    On Hold
                  </button>

                  <button className={styles.secondary} onClick={() => setRejectOpen(true)}>

                    Reject

                  </button>

                  <button className={styles.primary} onClick={acceptCurrent}>

                    Accept

                  </button>

                  <button className={styles.primary} disabled={!canContinue} onClick={onContinue}>

                    Continue to Step 5: Metadata & BIDS

                    <ArrowRight size={16} />

                  </button>

                </div>

              </div>

              {!reviewComplete && (

                <div className={styles.reviewHint}>

                  Review all recordings before continuing. Accepted recordings continue to Step 5; on-hold and rejected recordings are excluded from export.

                </div>

              )}

              {reviewComplete && acceptedCount === 0 && (

                <div className={styles.reviewHint}>

                  All recordings have been reviewed, but none are accepted. Accept at least one recording to continue to Metadata & BIDS.

                </div>

              )}

            </>

          )}

        </div>

      </div>

      {rejectOpen && review && (

        <div className={styles.modalBackdrop}>

          <div className={styles.reviewModal}>

            <h3>Reject this recording?</h3>

            <p>This recording will remain in the local derivatives folder but will not be included in Metadata & BIDS or the final export.</p>

            <div className={styles.modalActions}>

              <button className={styles.secondary} onClick={() => setRejectOpen(false)}>

                Cancel

              </button>

              <button className={styles.rejectButton} onClick={rejectCurrent}>

                Reject & Exclude

              </button>

            </div>

          </div>

        </div>

      )}

    </div>

  );

}

function EphysBids({
  resources,

  state,

  overwrite,

  completedSteps,

  stageState,

  onBack,

  onStarted,

  resumeState,

  autoValidate,

  onCreateClinicalAssessment,

}) {

  const [records, setRecords] = useState([]);
  const [showExported, setShowExported] = useState(true);
  const exportedCount = records.filter(r => r.record_state === "completed_recorded").length;
  const displayedRecords = records
    .filter(r => showExported || r.record_state !== "completed_recorded")
    .sort((a,b) => Number(a.record_state === "completed_recorded") - Number(b.record_state === "completed_recorded"));

  const [rules, setRules] = useState([]);

  const [activeId, setActiveId] = useState("");

  const [selectedIds, setSelectedIds] = useState([]);

  const [draft, setDraft] = useState({});

  const [project, setProject] = useState("");

  const [projectDescription, setProjectDescription] = useState("");

  const [sessionId, setSessionId] = useState("");

  const [problems, setProblems] = useState([]);

  const [confirmOpen, setConfirmOpen] = useState(false);

  const [busy, setBusy] = useState(false);

  const resumeAppliedRef = useRef(false);

  const autoValidateStartedRef = useRef(false);

  useEffect(() => {

    setRules(state?.rules ?? []);

    if (resumeState && !resumeAppliedRef.current) {

      const resumedRecords = Array.isArray(resumeState.records)
        ? resumeState.records
        : [];

      resumeAppliedRef.current = true;
      setRecords(resumedRecords);
      setSelectedIds((resumeState.selectedIds ?? []).filter(id => resumedRecords.some(r => r.id === id && r.record_state !== "completed_recorded")));
      setActiveId(resumedRecords.find(r => r.record_state !== "completed_recorded")?.id ?? resumedRecords[0]?.id ?? "");
      setDraft({ ...(resumeState.draft ?? {}) });
      setProject(resumeState.project ?? "");
      setProjectDescription(
        resumeState.projectDescription ?? ""
      );
      setSessionId(resumeState.sessionId ?? "");
      return;
    }

    const nextRecords = state?.records ?? [];

    setRecords(nextRecords);

    if (nextRecords.length > 0) {
      const firstReady = nextRecords.find(r => r.record_state !== "completed_recorded");
      const first = firstReady ?? nextRecords[0];
      setSelectedIds(firstReady ? [firstReady.id] : []);
      setActiveId(first.id);
      setDraft({ ...(first.cocanot_metadata ?? {}) });
      setProject(first.project ?? "");
      setProjectDescription(first.project_description ?? "");
      setSessionId(first.session_id ?? "");
    } else {
      setActiveId("");
      setSelectedIds([]);
      setDraft({});
      setProject("");
      setProjectDescription("");
      setSessionId("");
    }

  }, [state, resumeState]);

  useEffect(() => {

    if (
      !autoValidate ||
      autoValidateStartedRef.current ||
      records.length === 0
    ) {
      return;
    }

    autoValidateStartedRef.current = true;
    reviewMetadata();

  }, [autoValidate, records]);

  function selectRecord(record) {

    setActiveId(record.id);

    if (!selectedIds.includes(record.id)) {

      setSelectedIds([record.id]);

    }

    setDraft({ ...(record.cocanot_metadata ?? {}) });

    setProject(record.project ?? "");

    setProjectDescription(record.project_description ?? "");

    setSessionId(record.session_id ?? "");

  }

  function toggleSelected(id) {

    setSelectedIds(current =>

      current.includes(id)

        ? current.filter(value => value !== id)

        : [...current, id]

    );

  }

  function toggleInclude(id) {

    setRecords(current =>

      current.map(record =>

        record.id === id

          ? { ...record, include: !record.include }

          : record

      )

    );

  }

  function preparedRecords() {

    return records.map(record =>

      selectedIds.includes(record.id)

        ? {

            ...record,

            project,

            project_description: projectDescription,

            session_id: sessionId,

            cocanot_metadata: pruneInapplicableMetadata(structuredClone(draft)),

          }

        : record

    );

  }

  function applySelected() {

    if (selectedIds.length === 0) {

      return;

    }

    setRecords(preparedRecords());

    setProblems([]);

  }

  function includeSelected(include) {

    setRecords(current =>

      current.map(record =>

        selectedIds.includes(record.id)

          ? { ...record, include }

          : record

      )

    );

  }

  function conditionMatches(rule) {

    if (!rule.required_if_field) {

      return true;

    }

    const current = draft[rule.required_if_field];

    const expected = rule.required_if_value;

    const operator = String(rule.required_if_operator ?? "").toLowerCase();

    const currentValues = Array.isArray(current)

      ? current.map(value => String(value).trim()).filter(Boolean)

      : [String(current ?? "").trim()].filter(Boolean);

    const expectedValues = Array.isArray(expected)

      ? expected.map(value => String(value).trim()).filter(Boolean)

      : [String(expected ?? "").trim()].filter(Boolean);

    const anyMatch = expectedValues.some(value => currentValues.includes(value));

    if (

      operator.includes("not") ||

      operator === "!=" ||

      operator === "not_equals"

    ) {

      return !anyMatch;

    }

    return anyMatch;

  }

  // Conditional applicability is defined by the active MR Electrophysiology
  // dictionary, never by a list of field names. Clear descendants repeatedly
  // so changing an upstream answer also clears nested hidden questions.
  function pruneInapplicableMetadata(values) {
    const next = { ...values };
    const matches = rule => {
      if (!rule.required_if_field) return true;
      const current = next[rule.required_if_field];
      const expected = rule.required_if_value;
      const actualValues = (Array.isArray(current) ? current : [current])
        .map(value => String(value ?? "").trim()).filter(Boolean);
      const wantedValues = (Array.isArray(expected) ? expected : [expected])
        .map(value => String(value ?? "").trim()).filter(Boolean);
      const intersects = wantedValues.some(value => actualValues.includes(value));
      const op = String(rule.required_if_operator ?? "").toLowerCase();
      return op.includes("not") || op === "!=" || op === "not_equals"
        ? !intersects : intersects;
    };
    for (let pass = 0; pass < rules.length; pass += 1) {
      let changed = false;
      for (const rule of rules) {
        if (!rule.required_if_field || matches(rule)) continue;
        if (Object.prototype.hasOwnProperty.call(next, rule.field_name)) {
          delete next[rule.field_name];
          changed = true;
        }
      }
      if (!changed) break;
    }
    return next;
  }

  function buildResumeState(nextRecords = records) {

    return {
      records: nextRecords,
      selectedIds,
      activeId,
      draft: pruneInapplicableMetadata(structuredClone(draft)),
      project,
      projectDescription,
      sessionId,
    };

  }

  async function reviewMetadata() {

    const nextRecords = preparedRecords();

    setRecords(nextRecords);

    setBusy(true);

    try {

      const validation = await api()?.ephys_bids_validate?.({

        records: nextRecords,

        overwrite,

      });

      if (!validation?.ok) {

        const missingClinical =
          validation?.missing_clinical_assessments ?? [];

        setProblems(
          validation?.problems ?? ["Validation failed."]
        );

        if (
          missingClinical.length > 0 &&
          onCreateClinicalAssessment
        ) {
          onCreateClinicalAssessment(
            missingClinical[0].patient_id,
            buildResumeState(nextRecords)
          );
        }

        return;

      }

      setProblems([]);

      setRecords(validation.records ?? nextRecords);

      setConfirmOpen(true);

    } catch (error) {

      setProblems([String(error)]);

    } finally {

      setBusy(false);

    }

  }

  async function confirmAndConvert() {

    setBusy(true);

    try {

      const result = await api()?.ephys_bids_convert?.({

        records,

        overwrite,

      });

      if (!result?.ok) {

        setProblems(result?.problems ?? ["Conversion could not start."]);

        setConfirmOpen(false);

        return;

      }

      setProblems([]);

      setConfirmOpen(false);

      onStarted?.();

    } catch (error) {

      setProblems([String(error)]);

      setConfirmOpen(false);

    } finally {

      setBusy(false);

    }

  }

  const active = records.find(record => record.id === activeId);

  const derivedFields = new Set(state?.derived_fields ?? []);

  const visibleRules = rules.filter(rule =>

    !rule.system_generated &&

    !derivedFields.has(rule.field_name) &&

    conditionMatches(rule)

  );

  return (

    <div>

      <button className={styles.backLink} onClick={onBack}>

        <ArrowLeft size={16} />

        Back to Review

      </button>

      <PageHeading

        title="Electrophysiology Metadata & BIDS Review"

      />

      <WorkflowStepper current={5} completed={completedSteps} />
      <EphysResources resources={resources} />

      <WorkflowStatusCard

        title="Metadata & BIDS"

        state={stageState}

      />

      <section className={styles.card}>

        <div className={styles.bidsHeading}>

          <div>

            <span className={styles.eyebrow}>Step 5</span>

            <h2>Electrophysiology Metadata & BIDS Review</h2>

            

            {state?.local_database && (

              <p className={styles.databaseStatus}>

                Local metadata database:{" "}

                <strong>

                  {state.local_database.connected

                    ? `Connected — Site ${state.local_database.site_id}`

                    : "Not connected"}

                </strong>

              </p>

            )}

          </div>

        </div>

        {exportedCount > 0 && (
          <label className={styles.ephysExportToggle}>
            <input type="checkbox" checked={showExported} onChange={e => setShowExported(e.target.checked)} />
            Show already exported recordings ({exportedCount})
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

                <th>Recording ID</th>

                <th>Surgery ID</th>

                <th>Recording Modality</th>

              </tr>

            </thead>

            <tbody>

              {displayedRecords.length === 0 ? (

                <tr>

                  <td colSpan="9" className={styles.empty}>

                    No accepted recordings were found.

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

                    <td>{record.cocanot_metadata?.["Recording ID"] ?? ""}</td>

                    <td>{record.cocanot_metadata?.["Surgery ID"] ?? ""}</td>

                    <td>{record.cocanot_metadata?.["Recording Modality"] ?? ""}</td>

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

                    ? "Step 5 was completed and the matching Electrophysiology record is still present in the local CoCANoT database."

                    : "The processed BIDS files are still present in the final output folder, but the matching Electrophysiology record is no longer present in the local CoCANoT database. Metadata stored with the existing output has been preloaded below so the record can be recreated without starting from scratch."}

                </p>

              </div>

              <div className={styles.existingExportDetails}>

                <span>

                  Existing output: {active.existing_export.edf_path ?? active.existing_export.path ?? ""}

                </span>

              </div>

            </section>

          )}

          <section className={styles.card}>

            <h2>CoCANoT Electrophysiology Metadata</h2>

            

            <div className={styles.metadataForm}>

              {visibleRules.map(rule => (

                <EphysMetadataField

                  key={rule.field_name}

                  rule={rule}

                  values={draft}

                  value={draft[rule.field_name]}

                  onChange={value =>

                    setDraft(current => pruneInapplicableMetadata({

                      ...current,

                      [rule.field_name]: value,

                    }))

                  }

                />

              ))}

            </div>

          </section>

          <section className={styles.card}>

            <h2>Dataset Organization</h2>

            <div className={styles.datasetGrid}>

              <label>

                <span>Project *</span>

                <input

                  value={project}

                  onChange={event => setProject(event.target.value)}

                />

              </label>

              <label>

                <span>Session ID *</span>

                <input

                  value={sessionId}

                  onChange={event => setSessionId(event.target.value)}

                />

              </label>

              <label className={styles.full}>

                <span>Project Description</span>

                <input

                  value={projectDescription}

                  onChange={event => setProjectDescription(event.target.value)}

                />

              </label>

            </div>

          </section>

          <section className={styles.bidsActions}>

            <div>

              <button className={styles.secondary} onClick={() => includeSelected(true)}>

                Include Selected

              </button>

              <button className={styles.secondary} onClick={() => includeSelected(false)}>

                Exclude Selected

              </button>

              <button className={styles.secondary} onClick={applySelected}>

                Apply to Selected

              </button>

            </div>

            <button

              className={styles.primary}

              disabled={busy}

              onClick={reviewMetadata}

            >

              Review Metadata & Convert

            </button>

          </section>

        </>

      )}

      {problems.length > 0 && (

        <section className={styles.errorBox}>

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

            <h3>Confirm Electrophysiology Metadata</h3>

            <p>

              Confirm the recordings to export.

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

                      Recording ID: {record.cocanot_metadata?.["Recording ID"] ?? ""}

                    </span>

                  </div>

                ))}

            </div>

            <div className={styles.modalActions}>

              <button

                className={styles.secondary}

                onClick={() => setConfirmOpen(false)}

              >

                Back to Edit

              </button>

              <button

                className={styles.primary}

                disabled={busy}

                onClick={confirmAndConvert}

              >

                Confirm All & Convert

              </button>

            </div>

          </div>

        </div>

      )}

    </div>

  );

}

function EphysMetadataField({ rule, values, value, onChange }) {

  const label = `${rule.ui_prompt}${

    rule.required

      ? " *"

      : rule.required_if_field

        ? " * when applicable"

        : ""

  }`;

  if (rule.repeat_for_each_field) {

    const parentValue = values?.[rule.repeat_for_each_field];

    const selected = Array.isArray(parentValue)

      ? parentValue.map(String)

      : parentValue

        ? [String(parentValue)]

        : [];

    const excluded = new Set(rule.repeat_exclude_values ?? []);

    const applicable = selected.filter(item => !excluded.has(item));

    const current = value && typeof value === "object" && !Array.isArray(value)

      ? value

      : {};

    if (applicable.length === 0) {

      return null;

    }

    return (

      <fieldset className={styles.repeatField}>

        <legend>

          {label}

          {rule.help_text && <small title={rule.help_text}> ?</small>}

        </legend>

        <div className={styles.repeatRows}>

          {applicable.map(item => {

            const prompt = String(rule.repeat_prompt_template || `${rule.ui_prompt}: {value}`)

              .replaceAll("{value}", item)

              .replaceAll("{item}", item);

            return (

              <label key={item} className={styles.repeatRow}>

                <span>{prompt}</span>

                <input

                  value={current[item] ?? ""}

                  onChange={event =>

                    onChange({

                      ...current,

                      [item]: event.target.value,

                    })

                  }

                />

              </label>

            );

          })}

        </div>

      </fieldset>

    );

  }

  if (rule.input_type === "single_select") {

    return (

      <label className={styles.metadataField}>

        <span>

          {label}

          {rule.help_text && <small title={rule.help_text}> ?</small>}

        </span>

        <select value={value ?? ""} onChange={event => onChange(event.target.value)}>

          <option value="">Select…</option>

          {(rule.allowed_values ?? []).map(option => (

            <option key={option} value={option}>{option}</option>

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

    const exclusive = new Set(rule.exclusive_values ?? []);

    function setOption(option, checked) {

      let next;

      if (checked && exclusive.has(option)) {

        next = [option];

      } else if (checked) {

        next = [...selected.filter(item => !exclusive.has(item)), option];

      } else {

        next = selected.filter(item => item !== option);

      }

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

          <span className={styles.multiCount}>{selected.length} selected</span>

        </div>

        <div className={styles.multiToolbar}>

          <button

            type="button"

            className={styles.multiUtilityButton}

            onClick={() => onChange([...allowed.filter(option => !exclusive.has(option))])}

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

              className={selected.includes(option) ? styles.multiOptionSelected : ""}

            >

              <input

                type="checkbox"

                checked={selected.includes(option)}

                onChange={event => setOption(option, event.target.checked)}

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

      <input value={value ?? ""} onChange={event => onChange(event.target.value)} />

    </label>

  );

}
