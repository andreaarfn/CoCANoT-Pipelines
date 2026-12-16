import { useEffect, useMemo, useRef, useState } from "react";



import {



  Activity,



  ArrowLeft,



  Brain,



  CalendarDays,



  FileText,



  Paperclip,



  Image as ImageIcon,



  Pencil,



  Plus,



  RefreshCw,



  Scissors,



  Search,



  Trash2,



  Upload,
  Video,



  Users,
  Download,



} from "lucide-react";



import DictionaryForm, { validateRecordAgainstRules } from "./DictionaryForm";



import PatientDataReview from "./PatientDataReview";



import DocumentAttachmentRedactor from "./DocumentAttachmentRedactor";



import BatchImportWorkflow from "./BatchImportWorkflow";
import MetadataExporter from "./MetadataExporter";



import styles from "./MetadataDashboard.module.css";



const api = () => window.pywebview?.api ?? null;



const SECTION_CONFIG = {
  Video: { title: "Video Data", icon: Video, addLabel: "Process Video" },



  Clinical: {



    title: "Clinical Metadata",



    icon: FileText,



    addLabel: "Add Clinical Assessment",



    uploadLabel: "Upload Clinical Assessments",



  },



  Surgical: {



    title: "Surgical Metadata",



    icon: Scissors,



    addLabel: "Add Surgical Record",



    uploadLabel: "Upload Surgical Record",



  },



  Imaging: {



    title: "Imaging Data",



    icon: ImageIcon,



    addLabel: "Add Imaging Data",



  },



  Electrophysiology: {



    title: "Electrophysiology Data",



    icon: Activity,



    addLabel: "Add Electrophysiology Recording",



  },



};



export default function MetadataDashboard({



  initialView = "home",



  patientReviewMode = false,



  preferredPatientId = "",



  autoOpenClinical = false,



  returnPage = "",



  returnContext = {},



  attentionItems = [],



  onDataChanged,



  onNavigate,



}) {



  const [view, setView] = useState(



    initialView === "patient_explorer"



      ? "patients"



      : initialView === "bulk"



        ? "bulk"



        : "home"



  );



  const [patients, setPatients] = useState([]);



  const [patientId, setPatientId] = useState("");



  const [loadedPatientId, setLoadedPatientId] = useState("");



  const [summary, setSummary] = useState(null);
  const [patientLoading, setPatientLoading] = useState(false);
  const [patientLoadError, setPatientLoadError] = useState("");
  const patientRequestRef = useRef(0);
  const requestedPatientRef = useRef("");



  const [editor, setEditor] = useState(null);

  const [pendingAddAfterClinical, setPendingAddAfterClinical] = useState(null);



  const [rules, setRules] = useState([]);



  const [draft, setDraft] = useState({});



  const [realSurgeryDate, setRealSurgeryDate] = useState("");



  const [message, setMessage] = useState("");



  const [deleteRequest, setDeleteRequest] = useState(null);



  const [editorError, setEditorError] = useState("");



  const [fieldErrors, setFieldErrors] = useState({});



  const [dataReview, setDataReview] = useState(null);
  const [associatedReviewStack, setAssociatedReviewStack] = useState([]);



  const [batchImport, setBatchImport] = useState(null);



  const [documentManager, setDocumentManager] = useState(null);



  const autoOpenClinicalRef = useRef(false);



  const [selected, setSelected] = useState({



    Clinical: [],



    Surgical: [],



    Imaging: [],



    Electrophysiology: [],



  });



  useEffect(() => {



    if (view !== "patients") {



      return;



    }



    async function initializePatients() {



      await loadPatients();



      const preferred = String(



        preferredPatientId ?? ""



      ).trim();



      if (preferred) {



        const loaded = await loadPatient(preferred);



        if (



          loaded && autoOpenClinical &&



          !autoOpenClinicalRef.current



        ) {



          autoOpenClinicalRef.current = true;



          await openEditor("Clinical", null, preferred);



        }



      }



    }



    initializePatients().catch(error => setPatientLoadError(String(error?.message || error)));



  }, [view, preferredPatientId, autoOpenClinical]);



  async function currentSiteId() {



    return (await api()?.get_site_id?.()) ?? "";



  }



  async function loadPatients() {



    const siteId = await currentSiteId();



    const rows = await api()?.metadata_get_patients?.(siteId);



    const ids = (rows ?? []).map(row => String(row.patient_id));



    setPatients(ids);



    if (



      loadedPatientId &&



      !ids.includes(loadedPatientId)



    ) {



      setPatientId("");



      setLoadedPatientId("");



      setSummary(null);



      clearSelections();



    }



  }



  async function loadPatient(id) {
    const clean = String(id ?? "").trim();
    const request = ++patientRequestRef.current;
    requestedPatientRef.current = clean;
    setPatientId(clean);
    setLoadedPatientId("");
    setSummary(null);
    setPatientLoadError("");
    clearSelections();
    if (!clean) {
      setPatientLoading(false);
      return false;
    }

    setPatientLoading(true);
    try {
      const bridge = api();
      if (!bridge?.metadata_get_patient) {
        throw new Error("Patient data service is unavailable. Restart CoCANoT after rebuilding the application.");
      }
      const siteId = await currentSiteId();
      if (!siteId) throw new Error("No active site. Sign in and try again.");
      const result = await bridge.metadata_get_patient(siteId, clean);
      if (!result || typeof result !== "object" || Array.isArray(result) ||
          !result.patient_id || !["clinical", "surgical", "imaging", "electrophysiology"].every(
            key => Array.isArray(result[key])
          )) {
        throw new Error("The patient data service did not return a valid patient summary.");
      }
      if (request !== patientRequestRef.current) return false;
      setLoadedPatientId(String(result.patient_id));
      setSummary(result);
      return true;
    } catch (error) {
      if (request === patientRequestRef.current) {
        setPatientLoadError(String(error?.message || error));
      }
      return false;
    } finally {
      if (request === patientRequestRef.current) setPatientLoading(false);
    }
  }

  function clearSelections() {



    setSelected({



      Clinical: [],



      Surgical: [],



      Imaging: [],



      Electrophysiology: [],
      Video: [],



    });



  }



  async function addPatient() {



    const id = window.prompt(



      "Enter the new CoCANoT Patient ID."



    );



    if (!id) return;



    const clean = id.trim();



    const siteId = await currentSiteId();



    const createdPatient = await api()?.metadata_create_patient?.(
      siteId,
      clean
    );
    await loadPatients();
    await loadPatient(createdPatient?.patient_id ?? clean);



    await onDataChanged?.();



  }



  async function openEditor(



    tableName,



    record = null,



    patientIdOverride = "",

    returnToVideoReview = false

  ) {



    const effectivePatientId = String(



      patientIdOverride || loadedPatientId || ""



    ).trim();



    let patientSnapshot = summary;



    if (

      effectivePatientId &&

      (!patientSnapshot ||

        String(loadedPatientId || "").trim() !== effectivePatientId)

    ) {

      const siteId = await currentSiteId();



      patientSnapshot =

        await api()?.metadata_get_patient?.(

          siteId,

          effectivePatientId

        );

    }



    const currentClinicalId = String(



      patientSnapshot?.clinical?.[0]?.record_id ?? ""



    ).trim();



    const selectedRecordId = String(



      record?.record_id ?? ""



    );



    const historicalClinical =



      tableName === "Clinical" &&



      Boolean(record) &&



      Boolean(selectedRecordId) &&



      selectedRecordId !== currentClinicalId;



    const dictionaryVersion =



      historicalClinical



        ? String(record?.dictionary_version ?? "")



        : "";



    const nextRules =



      await api()?.metadata_get_rules?.(



        tableName,



        dictionaryVersion



      );



    const activeRules = nextRules ?? [];



    const values = {



      ...(record?.metadata ?? {}),



    };



    if (



      effectivePatientId &&



      !values["CoCANoT Patient ID"]



    ) {



      values["CoCANoT Patient ID"] =



        effectivePatientId;



    }



    if (

      tableName === "Surgical" &&

      currentClinicalId &&

      !values["Clinical Assessment ID"]

    ) {

      values["Clinical Assessment ID"] =

        currentClinicalId;

    }



    setRules(activeRules);



    setDraft(values);



    setRealSurgeryDate("");



    setFieldErrors({});



    setEditor({



      tableName,



      record,



      context: record?.context ?? {},



      historicalClinical,



      dictionaryVersion,



      patientId: effectivePatientId,

      returnToVideoReview,

    });



    setEditorError("");



    setMessage("");



    let localDate = "";



    if (tableName === "Surgical" && record) {



      try {



        const siteId = await currentSiteId();



        const surgeryId =



          values["Surgery ID"] ||



          record?.record_id ||



          "";



        if (surgeryId) {



          const tracking =



            await api()?.metadata_get_real_surgery_date?.(



              siteId,



              effectivePatientId,



              surgeryId



            );



          localDate =



            typeof tracking === "string"



              ? tracking



              : tracking?.real_surgery_date ?? "";



        }



      } catch (error) {



        setEditorError(String(error));



      }



    }



    setRealSurgeryDate(localDate);



    if (record) {



      setFieldErrors(



        validateRecordAgainstRules(



          activeRules,



          values,



          {



            actual_surgery_date: localDate,



          }



        )



      );



    }



  }



  function normalizeFieldName(value) {



    return String(value ?? "")



      .replace(/<br\s*\/?>/gi, " ")



      .replace(/\s+/g, " ")



      .trim()



      .toLowerCase();



  }



  function parseValidationErrors(errorText) {



    const nextFieldErrors = {};



    const generalErrors = [];



    const activeRules = new Map(



      (rules ?? []).map(rule => [



        normalizeFieldName(rule.field_name),



        rule.field_name,



      ])



    );



    String(errorText ?? "")



      .split(/\r?\n/)



      .map(line => line.trim())



      .filter(Boolean)



      .forEach(line => {



        const separator = line.indexOf(":");



        if (separator <= 0) {



          generalErrors.push(line);



          return;



        }



        const rawField = line.slice(0, separator).trim();



        const message = line.slice(separator + 1).trim();



        const canonicalField =



          activeRules.get(normalizeFieldName(rawField));



        if (canonicalField) {



          nextFieldErrors[canonicalField] = message;



        } else {



          generalErrors.push(line);



        }



      });



    return {



      fieldErrors: nextFieldErrors,



      generalErrors,



    };



  }



  async function saveEditor() {



    const targetPatientId = String(



      editor?.patientId || loadedPatientId || ""



    ).trim();



    const savedTableName = editor?.tableName ?? "";
    let refreshedVideoForReview = null;



    try {



      setEditorError("");



      setFieldErrors({});



      if (

        editor.tableName === "Surgical" &&

        !String(

          draft["Clinical Assessment ID"] ?? ""

        ).trim()

      ) {

        const siteId = await currentSiteId();



        const patientSnapshot =

          await api()?.metadata_get_patient?.(

            siteId,

            targetPatientId

          );



        const latestClinicalId = String(

          patientSnapshot?.clinical?.[0]?.record_id ?? ""

        ).trim();



        if (!latestClinicalId) {

          setPendingAddAfterClinical({

            tableName: "Surgical",

            patientId: targetPatientId,

            draft: structuredClone(draft),

            realSurgeryDate: String(

              realSurgeryDate ?? ""

            ),

          });



          setMessage(

            "Add the patient's first Clinical Assessment before saving the Surgical record."

          );



          await openEditor(

            "Clinical",

            null,

            targetPatientId

          );

          return;

        }



        setDraft(current => ({

          ...current,

          "Clinical Assessment ID":

            latestClinicalId,

        }));



        draft["Clinical Assessment ID"] =

          latestClinicalId;

      }



      if (



        editor.tableName === "Surgical" &&



        !String(realSurgeryDate ?? "").trim()



      ) {



        setEditorError(



          "Enter the actual surgery date to enable local follow-up tracking. This date stays on this computer and is never included in consortium metadata."



        );



        return;



      }



      if (editor.tableName === "Video") {
        if (!editor.record?.record_id) {
          throw new Error("Select an existing Video record to edit.");
        }
        if (!api()?.video_update_patient_metadata) {
          throw new Error("Video metadata editing is unavailable in this desktop build.");
        }
        const savedVideo = await api().video_update_patient_metadata(
          targetPatientId,
          editor.record.record_id,
          draft
        );
        if (
          savedVideo?.saved !== true ||
          savedVideo.record_id !== editor.record.record_id ||
          !savedVideo.path ||
          !savedVideo.metadata_path
        ) {
          throw new Error("The Video metadata update was not confirmed. No save success was reported.");
        }
        // Confirm the editor will receive the persisted values when the patient
        // is reloaded, instead of trusting only the bridge's success message.
        const refreshedVideos = await api().video_get_patient_exports(targetPatientId);
        const persistedVideo = (refreshedVideos || []).find(
          item => item.record_id === savedVideo.record_id
        );
        if (
          !persistedVideo ||
          !persistedVideo.exists ||
          persistedVideo.path !== savedVideo.path ||
          persistedVideo.linked_table !== savedVideo.linked_table ||
          persistedVideo.linked_record_id !== savedVideo.linked_record_id ||
          JSON.stringify(persistedVideo.linked_records || {}) !== JSON.stringify(savedVideo.linked_records || {}) ||
          JSON.stringify(persistedVideo.metadata) !== JSON.stringify(savedVideo.metadata)
        ) {
          throw new Error("Video metadata could not be verified after saving. Reopen the record and retry.");
        }
        refreshedVideoForReview = persistedVideo;
      } else if (editor.tableName === "Clinical") {



        await api()?.metadata_save_clinical?.(



          targetPatientId,



          draft,



          editor.record?.record_id ?? ""



        );



      } else {



        await api()?.metadata_save_record?.(



          editor.tableName,



          draft,



          editor.context ?? {},



          editor.tableName === "Surgical"



            ? {



                actual_surgery_date:



                  realSurgeryDate,



              }



            : {
                original_record_id: String(editor.record?.record_id ?? "").trim(),
              }



        );



        if (editor.tableName === "Surgical") {



          const siteId = await currentSiteId();



          const surgeryId = String(



            draft["Surgery ID"] ?? ""



          ).trim();



          if (surgeryId) {



            const requestedDate = String(



              realSurgeryDate ?? ""



            ).trim();



            const savedTracking =



              await api()?.metadata_save_real_surgery_date?.(



                siteId,



                loadedPatientId,



                surgeryId,



                requestedDate



              );



            const savedDate =



              typeof savedTracking === "string"



                ? savedTracking



                : savedTracking?.real_surgery_date ?? "";



            if (savedDate !== requestedDate) {



              throw new Error(



                `Actual Surgery Date was not saved correctly. Expected ${requestedDate}, received ${savedDate || "blank"}.`



              );



            }



            setRealSurgeryDate(savedDate);



          }



        }



      }



      // Do not close the editor or announce success until the refreshed
      // patient record is available. This matters especially for Video, whose
      // sidecar and filename may have changed as part of the save.
      await loadPatient(targetPatientId);
      await onDataChanged?.();

      // Return to the same Video review after saving, using its freshly
      // persisted record (including any renamed MP4 and updated metadata).
      // Other editor entry points retain their existing navigation.
      if (savedTableName === "Video" && editor.returnToVideoReview) {
        if (!refreshedVideoForReview) {
          throw new Error("The updated video record could not be reopened.");
        }
        setDataReview({ tableName: "Video", record: refreshedVideoForReview });
      }
      setEditor(null);
      setMessage(`${editor.tableName} metadata saved.`);



      if (

        savedTableName === "Clinical" &&

        pendingAddAfterClinical?.tableName === "Surgical"

      ) {

        const pending = pendingAddAfterClinical;



        setPendingAddAfterClinical(null);



        await loadPatient(targetPatientId);



        await openEditor(

          "Surgical",

          null,

          targetPatientId

        );



        if (pending?.draft) {

          const siteId = await currentSiteId();



          const patientSnapshot =

            await api()?.metadata_get_patient?.(

              siteId,

              targetPatientId

            );



          const latestClinicalId = String(

            patientSnapshot?.clinical?.[0]?.record_id ?? ""

          ).trim();



          setDraft(current => ({

            ...current,

            ...pending.draft,

            "CoCANoT Patient ID":

              targetPatientId,

            "Clinical Assessment ID":

              latestClinicalId,

          }));



          setRealSurgeryDate(

            pending.realSurgeryDate ?? ""

          );

        }



        setMessage(

          "Clinical Assessment saved. Continue the Surgical record."

        );

        return;

      }



      if (



        savedTableName === "Clinical" &&



        returnPage



      ) {



        onNavigate(returnPage, returnContext);



        return;



      }



    } catch (error) {



      const text = (



        error?.message ||



        String(error) ||



        "Unable to save metadata."



      ).replace(/^Error:\s\*/i, "");



      const parsed = parseValidationErrors(text);



      setFieldErrors(parsed.fieldErrors);



      setEditorError(parsed.generalErrors.join("\n"));



    }



  }



  async function importRecords(tableName) {



    try {



      const result =



        await api()?.metadata_import_records?.(



          tableName



        );



      if (!result) return;



      const details =



        result.failed > 0



          ? ` ${result.failed} row(s) failed.`



          : "";



      setMessage(



        `Imported ${result.imported ?? 0} ${tableName} record(s).${details}`



      );



      await loadPatient(loadedPatientId);



      await onDataChanged?.();



    } catch (error) {



      setMessage(String(error));



    }



  }



  function toggleSelected(tableName, recordId) {



    setSelected(current => {



      const values = current[tableName] ?? [];



      return {



        ...current,



        [tableName]: values.includes(recordId)



          ? values.filter(id => id !== recordId)



          : [...values, recordId],



      };



    });



  }



  function selectedRows(tableName) {



    const ids = selected[tableName] ?? [];



    return recordsFor(tableName).filter(



      row => ids.includes(row.record_id)



    );



  }



  function recordsFor(tableName) {



    if (!summary) return [];



    if (tableName === "Clinical") {



      return summary.clinical ?? [];



    }



    if (tableName === "Surgical") {



      return summary.surgical ?? [];



    }



    if (tableName === "Imaging") {



      return summary.imaging ?? [];



    }



    if (tableName === "Video") return summary.video ?? [];
    return summary.electrophysiology ?? [];



  }



  async function reviewSelected(tableName) {



    const rows = selectedRows(tableName);



    if (rows.length !== 1) {



      setMessage(



        `Select exactly one ${tableName} record to review or edit.`



      );



      return;



    }



    if (



      tableName === "Imaging" ||



      tableName === "Electrophysiology" ||
      tableName === "Video" ||



      (patientReviewMode &&



        (tableName === "Clinical" || tableName === "Surgical"))



    ) {



      setAssociatedReviewStack([]);
      setDataReview({ tableName, record: rows[0] });



      setMessage("");



      return;



    }



    try {



      await openEditor(



        tableName,



        rows[0]



      );



    } catch (error) {



      setMessage(



        String(error)



      );



    }



  }



  function deleteSelected(tableName) {
    if (tableName === "Video") {
      const ids = selected.Video ?? [];
      if (!ids.length) { setMessage("Select video records first."); return; }
      if (!window.confirm("Remove selected video links from this patient? The MP4 files will remain on disk.")) return;
      (async () => {
        try {
          for (const recordId of ids) await api()?.video_delete_patient_export?.(loadedPatientId,recordId);
          await loadPatient(loadedPatientId);
          setMessage("Video record link(s) removed. Files were not deleted.");
        } catch(error) { setMessage(String(error)); }
      })();
      return;
    }



    const ids = selected[tableName] ?? [];



    if (!ids.length) {



      setMessage(`Select one or more ${tableName} records first.`);



      return;



    }



    setDeleteRequest({



      tableName,



      ids: [...ids],



    });



    setMessage("");



  }



  async function confirmDelete(deleteProcessedFiles) {



    if (!deleteRequest) return;



    const { tableName, ids } = deleteRequest;



    setDeleteRequest(null);



    try {



      const result = await api()?.metadata_delete_records?.(



        tableName,



        loadedPatientId,



        ids,



        Boolean(deleteProcessedFiles)



      );



      const deleted = result?.deleted ?? [];



      const blocked = result?.blocked ?? [];



      const fileCleanup = result?.file_cleanup ?? {};



      let nextMessage =



        deleted.length > 0



          ? `Deleted ${deleted.length} ${tableName} record(s).`



          : `No ${tableName} records were deleted.`;



      if (deleteProcessedFiles && Number(fileCleanup.deleted_count ?? 0) > 0) {



        nextMessage += ` Deleted ${fileCleanup.deleted_count} linked processed file(s).`;



      }



      if (deleteProcessedFiles && Number(fileCleanup.skipped_shared_count ?? 0) > 0) {



        nextMessage += ` Kept ${fileCleanup.skipped_shared_count} shared file(s) that are still linked to other records.`;



      }



      if (blocked.length) {



        nextMessage +=



          " " +



          blocked



            .map(item => `${item.record_id}: ${item.reason}`)



            .join(" | ");



      }



      setMessage(nextMessage);



      await loadPatient(loadedPatientId);



      await onDataChanged?.();



    } catch (error) {



      setMessage(String(error));



    }



  }



  async function addFor(tableName) {
    if (tableName === "Video") { onNavigate("video"); return; }



    if (tableName === "Imaging") {

      onNavigate("imaging-processing");

      return;

    }



    if (tableName === "Electrophysiology") {

      onNavigate("ephys-processing");

      return;

    }



    await openEditor(tableName);



  }





  if (batchImport) {



    return (



      <BatchImportWorkflow



        tableName={batchImport}
        targetPatientId={view === "patients" ? loadedPatientId : ""}
        backLabel={view === "patients" ? "Back to Manage One Patient" : "Back to Bulk Upload"}



        onBack={() => setBatchImport(null)}



        onFinished={async result => {
          setMessage(`Imported ${result.imported ?? 0} ${batchImport} record(s).`);
          await loadPatients();
          if (loadedPatientId) await loadPatient(loadedPatientId);
          await onDataChanged?.();
        }}



      />



    );



  }



  if (dataReview) {



    return (



      <PatientDataReview



        patientId={loadedPatientId}



        tableName={dataReview.tableName}



        record={dataReview.record}



        onBack={() => {
          if (associatedReviewStack.length > 0) {
            setDataReview(associatedReviewStack[associatedReviewStack.length - 1]);
            setAssociatedReviewStack(current => current.slice(0, -1));
          } else {
            setDataReview(null);
          }
        }}
        onOpenAssociated={async (targetTable, targetId) => {
          try {
            const site = await currentSiteId();
            const refreshed = await api()?.metadata_get_patient?.(site, loadedPatientId);
            const keyByTable = {
              Clinical: "clinical",
              Surgical: "surgical",
              Imaging: "imaging",
              Electrophysiology: "electrophysiology",
              Video: "video",
            };
            const records = refreshed?.[keyByTable[targetTable]] || [];
            const linked = records.find(item => String(item.record_id) === String(targetId));
            if (!linked) {
              throw new Error("The associated record is no longer available. Reopen the current review to refresh links.");
            }
            setAssociatedReviewStack(current => [...current, dataReview]);
            setDataReview({ tableName: targetTable, record: linked });
          } catch (error) {
            window.alert(String(error?.message || error));
          }
        }}



        onEdit={async () => {



          const current = dataReview;



          setDataReview(null);
          setAssociatedReviewStack([]);

          await openEditor(

            current.tableName,

            current.record,

            "",

            current.tableName === "Video"

          );



        }}



      />



    );



  }



  if (initialView === "export") {
    return <MetadataExporter onBack={() => onNavigate("metadata-home")} />;
  }

  if (view === "home") {



    return (



      <div>



        <PageHeading



          eyebrow="METADATA MANAGEMENT"



          title="Manage CoCANoT metadata"



          text="Review patient records, import metadata in batches, or export selected patient metadata."



        />



        <div className={styles.homeCards}>



          <button onClick={() => onNavigate("metadata-patients")}>



            <Users size={29} />



            <strong>Manage one patient</strong>



            <span>



              Review Clinical, Surgical, Imaging,



              and Electrophysiology records.



            </span>



          </button>



          <button onClick={() => onNavigate("metadata-bulk")}>



            <Upload size={29} />



            <strong>Bulk upload</strong>



            <span>



              Import Clinical or Surgical metadata,



              or open the Imaging and



              Electrophysiology workflows.



            </span>



          </button>


          <button onClick={() => onNavigate("metadata-export")}>
            <Download size={29} />
            <strong>Export Metadata</strong>
            <span>
              Export all or selected Clinical, Surgical, Imaging,
              Electrophysiology and Video metadata for one or more patients.
            </span>
          </button>



        </div>



      </div>



    );



  }



  if (view === "bulk") {



    return (



      <div>



        <div className={styles.breadcrumb}>
        <button
          onClick={() => onNavigate("metadata-home")}
        >
          <ArrowLeft size={14} />
          Metadata Management
        </button>
      </div>

      <PageHeading



          eyebrow="BULK UPLOAD"



          title="Bulk metadata workflows"



          text="Clinical and Surgical files are imported into the local CoCANoT database. Imaging and Electrophysiology use their dedicated de-identification workflows."



        />



        <div className={styles.bulkGrid}>



          <ActionCard



            icon={FileText}



            title="Clinical metadata"



            text="Choose a file, review rows, validate metadata, and then import Clinical Assessments."



            onClick={() => setBatchImport("Clinical")}



          />



          <ActionCard



            icon={Scissors}



            title="Surgical metadata"



            text="Choose a file, review rows, validate metadata, and then import Surgical records."



            onClick={() => setBatchImport("Surgical")}



          />



          <ActionCard



            icon={Brain}



            title="Imaging"



            text="Open the Imaging processing workflow."



            onClick={() =>
            onNavigate("imaging-processing", {
              returnPage: "metadata-bulk",
            })
          }



          />



          <ActionCard



            icon={Activity}



            title="Electrophysiology"



            text="Open the Electrophysiology processing workflow."



            onClick={() =>
            onNavigate("ephys-processing", {
              returnPage: "metadata-bulk",
            })
          }



          />



        </div>



        {message && (



          <div className={styles.message}>



            {message}



          </div>



        )}



      </div>



    );



  }



  const patientAttentionItems = (attentionItems ?? []).filter(



    item =>



      String(item?.patient_id ?? "") ===



      String(loadedPatientId ?? "")



  );



  return (



    <div>



      {!patientReviewMode && (



        <div className={styles.breadcrumb}>



          <button



            onClick={() => onNavigate("metadata-home")}



          >



            <ArrowLeft size={14} />



            Metadata Management



          </button>



          <span>›</span>



          <strong>Manage One Patient</strong>



        </div>



      )}



      {patientReviewMode && (



        <div className={styles.breadcrumb}>



          <button



            onClick={() => onNavigate("home")}



          >



            <ArrowLeft size={14} />



            Home



          </button>



          <span>›</span>



          <strong>Patient Data Review</strong>



        </div>



      )}



      <PageHeading



        title={



          patientReviewMode



            ? "Patient Data Review"



            : "Manage One Patient"



        }



        text={



          patientReviewMode



            ? "Review stored clinical, surgical, imaging, and electrophysiology data for a patient."



            : "Review or update metadata for one patient."



        }



      />



      <section className={styles.patientLookup}>



        <label>



          <span>CoCANoT Patient ID</span>



          <div className={styles.patientSelect}>



            <Search size={17} />



            <select



              value={patientId}



              onChange={event =>



                loadPatient(event.target.value)



              }



            >



              <option value="">



                Select a patient…



              </option>



              {patients.map(id => (



                <option key={id} value={id}>



                  {id}



                </option>



              ))}



            </select>



          </div>



        </label>



        <button



          className={styles.outlinePrimary}



          onClick={addPatient}



        >



          <Plus size={17} />



          Add New Patient



        </button>



        <button



          className={styles.iconButton}



          title="Refresh patient list and selected patient"



          onClick={async () => {
            try {
              await loadPatients();
              if (requestedPatientRef.current) await loadPatient(requestedPatientRef.current);
            } catch (error) {
              setPatientLoadError(String(error?.message || error));
            }
          }}



        >



          <RefreshCw size={17} />



        </button>



      </section>



      {patientLoading ? (
        <div className={styles.emptyState} role="status">Loading patient records…</div>
      ) : patientLoadError ? (
        <div className={styles.emptyState} role="alert">
          <strong>Unable to load patient records.</strong>
          <p>{patientLoadError}</p>
          <button type="button" className={styles.iconButton}
            onClick={() => patientId ? loadPatient(patientId) : loadPatients().catch(error => setPatientLoadError(String(error?.message || error)))}>
            <RefreshCw size={16} /> Retry
          </button>
        </div>
      ) : summary ? (
        <div className={styles.recordSections}>
          {summary.load_warnings?.length > 0 && (
            <div className={styles.message} role="alert">
              {summary.load_warnings.map(warning => <p key={warning}>{warning}</p>)}
              <button type="button" className={styles.iconButton} onClick={() => loadPatient(patientId)}>
                <RefreshCw size={16} /> Retry
              </button>
            </div>
          )}



          {[



            "Clinical",



            "Surgical",



            "Imaging",



            "Electrophysiology",
            "Video",



          ].filter(tableName => !summary.unavailable_sections?.includes(tableName)).map(tableName => (



            <PatientRecordSection



              key={tableName}



              tableName={tableName}



              rows={recordsFor(tableName)}



              selected={



                selected[tableName] ?? []



              }



              onToggle={recordId =>



                toggleSelected(



                  tableName,



                  recordId



                )



              }



              onAdd={() => addFor(tableName)}



              onUpload={



                tableName === "Clinical" ||



                tableName === "Surgical"



                  ? () => setBatchImport(tableName)



                  : null



              }



              onDelete={() =>



                deleteSelected(tableName)



              }



              onDocuments={



                tableName === "Clinical" ||



                tableName === "Surgical"



                  ? () => {



                      const rows = selectedRows(tableName);



                      if (rows.length !== 1) {



                        setMessage(`Select exactly one ${tableName} record to manage associated documents.`);



                        return;



                      }



                      setDocumentManager({ patientId: loadedPatientId, tableName, record: rows[0] });



                      setMessage("");



                    }



                  : null



              }



              onReview={() =>



                reviewSelected(tableName)



              }



              reviewLabel={



                tableName === "Imaging" ||



                tableName === "Electrophysiology" || tableName === "Video"



                  ? "Review Patient Data"



                  : patientReviewMode



                    ? "Review Selected"



                    : "Review / Edit Selected"



              }



              reviewOnly={patientReviewMode}



              attentionItems={patientAttentionItems}



            />



          ))}



        </div>



      ) : (



        <div className={styles.emptyState}>



          {patientId ? "Patient records have not loaded. Use Refresh to try again." : "Select a patient to review their stored data."}



        </div>



      )}



      {message && (



        <div className={styles.message}>



          {message}



        </div>



      )}



      {documentManager && (



        <DocumentAttachmentRedactor



          patientId={documentManager.patientId}



          tableName={documentManager.tableName}



          recordId={documentManager.record.record_id}



          onClose={() => setDocumentManager(null)}



          onChanged={async () => {



            if (requestedPatientRef.current === documentManager.patientId) {
              await loadPatient(documentManager.patientId);
            }



            await onDataChanged?.();



          }}



        />



      )}



      {deleteRequest && (



        <div className={styles.modalBackdrop}>



          <div className={styles.modal}>



            <div className={styles.modalHeader}>



              <div>



                <span>DELETE RECORD</span>



                <h2>Delete selected {deleteRequest.tableName} record{deleteRequest.ids.length === 1 ? "" : "s"}?</h2>



              </div>



              <button onClick={() => setDeleteRequest(null)}>



                Cancel



              </button>



            </div>



            <div className={styles.localOnlyCard}>



              <div className={styles.localOnlyHeading}>



                <div>



                  <strong>{(deleteRequest.tableName === "Imaging" || deleteRequest.tableName === "Electrophysiology") ? "Delete record only" : "Delete record"}</strong>



                </div>



              </div>



              <p>



                {(deleteRequest.tableName === "Imaging" ||



                  deleteRequest.tableName === "Electrophysiology")



                  ? `Removes ${deleteRequest.ids.length === 1 ? "this record" : "these records"} from CoCANoT. Processed files will remain in the derivatives folder and final output folder selected when ${deleteRequest.ids.length === 1 ? "this record was" : "these records were"} processed.`



                  : `Removes ${deleteRequest.ids.length === 1 ? "this record" : "these records"} from CoCANoT.`}



              </p>



            </div>



            {(deleteRequest.tableName === "Imaging" ||



              deleteRequest.tableName === "Electrophysiology") && (



              <div className={styles.localOnlyCard}>



                <div className={styles.localOnlyHeading}>



                  <div>



                    <strong>Delete record and processed files</strong>



                  </div>



                </div>



                <p>



                  Removes {deleteRequest.ids.length === 1 ? "this record" : "these records"} from CoCANoT and deletes the linked processed files from the derivatives folder and final output folder used during processing. Raw source files are not deleted.



                </p>



              </div>



            )}



            <div className={styles.modalActions}>



              <button onClick={() => setDeleteRequest(null)}>



                Cancel



              </button>



              <button onClick={() => confirmDelete(false)}>



                {(deleteRequest.tableName === "Imaging" || deleteRequest.tableName === "Electrophysiology") ? "Delete Record Only" : "Delete Record"}



              </button>



              {(deleteRequest.tableName === "Imaging" ||



                deleteRequest.tableName === "Electrophysiology") && (



                <button onClick={() => confirmDelete(true)}>



                  Delete Record + Processed Files



                </button>



              )}



            </div>



          </div>



        </div>



      )}



      {editor && (



        <div className={styles.modalBackdrop}>



          <div className={styles.modal}>



            <div className={styles.modalHeader}>



              <div>



                <span>



                  {editor.tableName.toUpperCase()}



                </span>



                <h2>



                  {editor.record



                    ? "Review / Edit Metadata"



                    : `Add ${editor.tableName} Metadata`}



                </h2>



              </div>



              <button



                onClick={() => {



                  setEditorError("");



                  setFieldErrors({});



                  setEditor(null);



                }}



              >



                Close



              </button>



            </div>



            {editor.tableName === "Surgical" && (



              <section className={styles.localOnlyCard}>



                <div className={styles.localOnlyHeading}>



                  <CalendarDays size={18} />



                  <div>



                    <strong>Actual Surgery Date</strong>



                    <span>LOCAL ONLY — NEVER UPLOADED</span>



                  </div>



                </div>



                <p>



                  Used only on this computer to calculate 12-, 24-, 36-,



                  48-, and 60-month follow-up reminders. This value is



                  stored separately from Surgical metadata.



                </p>



                <label>



                  <span>Actual surgery date \*</span>



                  <input



                    type="date"



                    value={realSurgeryDate || ""}



                    onChange={event =>



                      setRealSurgeryDate(



                        event.target.value || ""



                      )



                    }



                    autoComplete="off"



                  />



                </label>



              </section>



            )}



            <DictionaryForm



              rules={rules}



              values={draft}



              context={{



                actual_surgery_date:



                  editor.tableName === "Surgical"



                    ? realSurgeryDate



                    : "",



              }}



              errors={fieldErrors}



              initiallyValidate={Boolean(editor.record)}



              onFieldValid={field =>



                setFieldErrors(current => {



                  if (!current[field]) return current;



                  const next = { ...current };



                  delete next[field];



                  return next;



                })



              }



              onChange={(field, value) =>
                setDraft(current => {
                  const next = {...current, [field]: value};
                  if (editor?.tableName === "Imaging" &&
                      field === "Imaging Modality" && value !== "MRI") {
                    for (const key of Object.keys(next)) {
                      if (key.startsWith("MRI Sequence(s)")) delete next[key];
                    }
                  }
                  return next;
                })
              }



            />



            {editorError && (



              <div



                className={styles.editorError}



                role="alert"



                aria-live="assertive"



              >



                <strong>Unable to save metadata</strong>



                <pre>{editorError}</pre>



              </div>



            )}



            <div className={styles.modalActions}>



              <button



                onClick={() => {



                  setEditorError("");



                  setFieldErrors({});



                  setEditor(null);



                }}



              >



                Cancel



              </button>



              <button



                className={styles.primary}



                onClick={saveEditor}



              >



                Save Metadata



              </button>



            </div>



          </div>



        </div>



      )}



    </div>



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



function ActionCard({



  icon: Icon,



  title,



  text,



  onClick,



}) {



  return (



    <button



      className={styles.actionCard}



      onClick={onClick}



    >



      <Icon size={28} />



      <strong>{title}</strong>



      <span>{text}</span>



    </button>



  );



}



function PatientRecordSection({



  tableName,



  rows,



  selected,



  onToggle,



  onAdd,



  onUpload,



  onDelete,



  onDocuments,



  onReview,



  reviewLabel,



  reviewOnly = false,



  attentionItems = [],



}) {



  const config = SECTION_CONFIG[tableName];



  const Icon = config.icon;



  function attentionForRecord(row) {



    const rowId = String(row?.record_id ?? "");



    return (attentionItems ?? []).filter(item => {



      const itemRecordId = String(



        item?.record_id ??



        item?.surgery_id ??



        ""



      );



      const sameTable =



        String(item?.table_name ?? "") ===



          tableName ||



        (



          tableName === "Surgical" &&



          (



            item?.category === "followup" ||



            item?.category === "local_surgery_date"



          )



        );



      return sameTable && itemRecordId === rowId;



    });



  }



  return (



    <section className={styles.recordSection}>



      <div className={styles.sectionHeader}>



        <div className={styles.sectionTitle} style={{ flexShrink: 0 }}>



          <Icon size={21} />



          <h2 style={{ whiteSpace: "nowrap" }}>{config.title}</h2>



        </div>



        <div className={styles.sectionActions}>



          {!reviewOnly && (



            <>



              <button



                className={styles.primarySmall}



                style={{ fontSize: "11px", whiteSpace: "nowrap" }}



                onClick={onAdd}



              >



                <Plus size={14} />



                {config.addLabel}



              </button>



              {onUpload && (



                <button



                  className={styles.outlineSmall}



                style={{ fontSize: "11px", whiteSpace: "nowrap" }}



                  onClick={onUpload}



                >



                  <Upload size={14} />



                  {config.uploadLabel}



                </button>



              )}



              <button



                className={styles.dangerSmall}



                style={{ fontSize: "11px", whiteSpace: "nowrap" }}



                disabled={!selected.length}



                onClick={onDelete}



              >



                <Trash2 size={14} />



                Delete Selected



              </button>



              {onDocuments && (



                <button



                  className={styles.outlineSmall}



                style={{ fontSize: "11px", whiteSpace: "nowrap" }}



                  disabled={selected.length !== 1}



                  onClick={onDocuments}



                >



                  <Paperclip size={14} />



                  Associated Documents



                </button>



              )}



            </>



          )}



          <button



            type="button"



            className={styles.outlineSmall}



                style={{ fontSize: "11px", whiteSpace: "nowrap" }}



            disabled={selected.length !== 1}



            onClick={event => {



              event.preventDefault();



              event.stopPropagation();



              onReview();



            }}



          >



            <Pencil size={14} />



            {reviewLabel}



          </button>



        </div>



      </div>



      <div className={styles.tableWrap}>



        <table className={styles.table}>



          <thead>



            <tr>



              <th className={styles.checkColumn}></th>



              <th>Record</th>



              <th>Summary</th>



              <th>Review Status</th>



              <th>Updated</th>



            </tr>



          </thead>



          <tbody>



            {!rows.length ? (



              <tr>



                <td



                  colSpan={5}



                  className={styles.emptyRow}



                >



                  No records found.



                </td>



              </tr>



            ) : (



              rows.map((row, index) => {



                const rowAttention =



                  attentionForRecord(row);



                const issueCount = rowAttention.reduce(



                  (total, item) => {



                    const fieldErrorCount = Object.keys(



                      item?.field_errors ?? {}



                    ).length;



                    return total + (



                      fieldErrorCount > 0



                        ? fieldErrorCount



                        : 1



                    );



                  },



                  0



                );



                const videoIssues = tableName === "Video" ? (row.review_issues ?? []) : [];
                const totalIssueCount = tableName === "Video"
                  ? Math.max(videoIssues.length, row.review_status === "Needs Review" ? 1 : 0)
                  : issueCount;
                const needsReview = totalIssueCount > 0 ||
                  (tableName === "Video" && row.review_status === "Needs Review");



                return (



                  <tr



                    key={row.record_id}



                    className={



                      needsReview



                        ? styles.needsReviewRow



                        : ""



                    }



                  >



                    <td>



                      <input



                        type="checkbox"



                        checked={selected.includes(



                          row.record_id



                        )}



                        onChange={() =>



                          onToggle(row.record_id)



                        }



                        onClick={event =>



                          event.stopPropagation()



                        }



                      />



                    </td>



                    <td>{tableName === "Video" ? (row.metadata?.["Video ID"] || "Video ID unavailable") : row.record_id}</td>



                    <td>



                      {summarizeRecord(



                        tableName,



                        row,



                        index === 0



                      )}



                    </td>



                    <td>



                      {needsReview ? (



                        <div



                          className={



                            styles.reviewStatusWrap



                          }



                        >



                          <span



                            className={



                              styles.needsReviewBadge



                            }



                          >



                            Needs Review



                          </span>



                          <span



                            className={



                              styles.reviewIssueCount



                            }



                            title={(tableName === "Video" ? videoIssues : rowAttention.map(item => item.message)).join("\n")}



                          >



                            {totalIssueCount}{" "}



                            {totalIssueCount === 1



                              ? "issue"



                              : "issues"}



                          </span>



                        </div>



                      ) : (



                        <span



                          className={



                            styles.reviewOkBadge



                          }



                        >



                          Up to date



                        </span>



                      )}



                    </td>



                    <td>



                      {formatUpdated(



                        row.updated_at



                      )}



                    </td>



                  </tr>



                );



              })



            )}



          </tbody>



        </table>



      </div>



    </section>



  );



}



function displayValue(value) {



  if (Array.isArray(value)) {



    return value.join(", ");



  }



  return String(value ?? "");



}



function summarizeRecord(



  tableName,



  row,



  currentClinical



) {



  const metadata = row.metadata ?? {};



  if (tableName === "Video") {
    const recordingId = metadata["Recording ID"];
    const purposeKey = Object.keys(metadata).find(key =>
      /^purpose(?: of (?:video|recording))?(?:\s*\(multiselect\))?$/i.test(key.trim())
    ) || Object.keys(metadata).find(key => /^purpose\b/i.test(key.trim()));
    const purpose = purposeKey ? metadata[purposeKey] : null;
    return [
      `Recording ID: ${recordingId && String(displayValue(recordingId)).trim() ? displayValue(recordingId) : "—"}`,
      `Purpose: ${purpose != null && String(displayValue(purpose)).trim() ? displayValue(purpose) : "—"}`,
    ].join(" | ");
  }
  if (tableName === "Clinical") {



    const parts = [



      currentClinical ? "Current" : "Previous",



      metadata["Visit Type"],



      metadata["Primary Diagnosis"],



    ].filter(Boolean);



    return parts.join(" | ");



  }



  if (tableName === "Surgical") {



    return [



      metadata["Surgery ID"] &&



        `Surgery ID: ${metadata["Surgery ID"]}`,



      metadata[



        "Intent of Surgery (multiselect)"



      ] &&



        `Intent: ${displayValue(



          metadata[



            "Intent of Surgery (multiselect)"



          ]



        )}`,



      metadata[



        "Type(s) of surgery (multiselect)"



      ] &&



        `Type: ${displayValue(



          metadata[



            "Type(s) of surgery (multiselect)"



          ]



        )}`,



    ]



      .filter(Boolean)



      .join(" | ");



  }



  if (tableName === "Imaging") {



    return [



      metadata["Image ID"] &&



        `Image ID: ${metadata["Image ID"]}`,



      metadata["Imaging Modality"] &&



        `Modality: ${metadata["Imaging Modality"]}`,



      metadata[



        "Purpose of Imaging (multiselect)"



      ] &&



        `Purpose: ${displayValue(



          metadata[



            "Purpose of Imaging (multiselect)"



          ]



        )}`,



    ]



      .filter(Boolean)



      .join(" | ");



  }



  return [



    metadata["Recording ID"] &&



      `Recording ID: ${metadata["Recording ID"]}`,



    metadata["Recording Modality"] &&



      `Modality: ${metadata["Recording Modality"]}`,



    metadata["Purpose of Recording"] &&



      `Purpose: ${displayValue(



        metadata["Purpose of Recording"]



      )}`,



  ]



    .filter(Boolean)



    .join(" | ");



}



function formatUpdated(value) {



  if (!value) return "";



  const date = new Date(value);



  if (Number.isNaN(date.getTime())) {



    return value;



  }



  return date.toLocaleString([], {



    year: "numeric",



    month: "short",



    day: "2-digit",



    hour: "2-digit",



    minute: "2-digit",



  });



}
