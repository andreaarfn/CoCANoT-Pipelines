import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Download, FolderOpen, RefreshCw, Search } from "lucide-react";
import styles from "./MetadataExporter.module.css";

const bridge = () => window.pywebview?.api ?? null;
const groups = [
  ["Clinical", "clinical", "Clinical Assessment ID"],
  ["Surgical", "surgical", "Surgery ID"],
  ["Imaging", "imaging", "Image ID"],
  ["Electrophysiology", "electrophysiology", "Recording ID"],
  ["Video", "video", "Video ID"],
];

const keyOf = record => `${record.table_name}:${record.record_id}`;

export default function MetadataExporter({ onBack }) {
  const [patients, setPatients] = useState([]);
  const [selectedPatients, setSelectedPatients] = useState({});
  const [inventories, setInventories] = useState({});
  const [loadingPatients, setLoadingPatients] = useState(true);
  const [loadingRecords, setLoadingRecords] = useState({});
  const [folder, setFolder] = useState("");
  const [documentSelections, setDocumentSelections] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [patientSearch, setPatientSearch] = useState("");
  const [recordSearches, setRecordSearches] = useState({});
  const [expandedGroups, setExpandedGroups] = useState({});

  async function loadPatients() {
    setLoadingPatients(true);
    setError("");
    try {
      if (!bridge()?.metadata_get_patients) throw new Error("The desktop metadata service is unavailable.");
      const site = await bridge().get_site_id();
      const rows = await bridge().metadata_get_patients(site);
      setPatients((rows || []).map(item => item.patient_id).filter(Boolean));
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setLoadingPatients(false);
    }
  }

  useEffect(() => { loadPatients(); }, []);

  async function loadPatientRecords(patientId) {
    if (!bridge()?.metadata_get_patient) throw new Error("The patient metadata service is unavailable.");
    setLoadingRecords(old => ({ ...old, [patientId]: true }));
    try {
      const site = await bridge().get_site_id();
      const summary = await bridge().metadata_get_patient(site, patientId);
      if (!bridge().metadata_export_document_inventory) throw new Error("Associated document inventory unavailable. Restart after updating CoCANoT.");
      const documents = await bridge().metadata_export_document_inventory(patientId);
      const records = groups.flatMap(([table_name, key, idField]) =>
        (summary?.[key] || []).map(record => ({
          table_name,
          record_id: String(record.record_id),
          label: String(record.metadata?.[idField] || record.record_id),
          documents: (documents || []).filter(doc => doc.table_name === table_name && String(doc.record_id) === String(record.record_id)),
        }))
      );
      setInventories(old => ({ ...old, [patientId]: records }));
      return records;
    } finally {
      setLoadingRecords(old => ({ ...old, [patientId]: false }));
    }
  }

  async function togglePatient(patientId, enabled) {
    setError("");
    setResult(null);
    if (!enabled) {
      setSelectedPatients(old => {
        const next = { ...old };
        delete next[patientId];
        return next;
      });
      return;
    }
    setSelectedPatients(old => ({ ...old, [patientId]: { mode: "all", records: [] } }));
    {
      try { await loadPatientRecords(patientId); }
      catch (err) { setError(String(err?.message || err)); }
    }
  }

  function toggleRecord(patientId, record, checked) {
    setSelectedPatients(old => {
      const previous = old[patientId];
      if (!previous) return old;
      const allKeys = (inventories[patientId] || []).map(keyOf);
      const selected = previous.mode === "all" ? allKeys : previous.records;
      const nextKeys = checked
        ? [...new Set([...selected, keyOf(record)])]
        : selected.filter(key => key !== keyOf(record));
      return { ...old, [patientId]: { mode: "custom", records: nextKeys } };
    });
    setResult(null);
  }

  function toggleGroup(patientId, tableName, checked) {
    setSelectedPatients(old => {
      const prior = old[patientId];
      if (!prior) return old;
      const inventory = inventories[patientId] || [];
      const keys = new Set(prior.mode === "all" ? inventory.map(keyOf) : prior.records);
      inventory.filter(record => record.table_name === tableName).forEach(record => {
        if (checked) keys.add(keyOf(record));
        else keys.delete(keyOf(record));
      });
      return { ...old, [patientId]: { mode: "custom", records: [...keys] } };
    });
    setResult(null);
  }

  function toggleGroupExpanded(patientId, tableName) {
    const key = `${patientId}:${tableName}`;
    setExpandedGroups(old => ({ ...old, [key]: !(old[key] ?? (inventories[patientId] || []).some(r=>r.table_name===tableName && r.documents?.length>0)) }));
  }

  const docKey = (patient, record) => JSON.stringify([patient, record.table_name, record.record_id]);
  const selectedDocs = (patient, record) => {
    const wanted = documentSelections[docKey(patient, record)] || [];
    return (record.documents || []).filter(doc => doc.available && wanted.includes(doc.document_id)).map(doc => doc.document_id);
  };
  function toggleDocuments(patient, record, ids, checked) {
    const key = docKey(patient, record);
    setDocumentSelections(old => {
      const next = new Set(old[key] || []);
      ids.forEach(id => checked ? next.add(id) : next.delete(id));
      return {...old, [key]: [...next]};
    });
    setResult(null);
  }
  const selection = useMemo(() => Object.entries(selectedPatients).flatMap(([patientId, options]) => {
    const records = inventories[patientId] || [];
    return records.flatMap(record => {
      const include_metadata = options.mode === "all" || options.records.includes(keyOf(record));
      const document_ids = selectedDocs(patientId, record);
      return include_metadata || document_ids.length ? [{
        patient_id: patientId, table_name: record.table_name, record_id: record.record_id,
        include_metadata, document_ids,
      }] : [];
    });
  }), [selectedPatients, inventories, documentSelections]);
  const metadataCount = selection.filter(item => item.include_metadata).length;
  const documentCount = selection.reduce((n, item) => n + item.document_ids.length, 0);

  async function chooseFolder() {
    setError("");
    try {
      if (!bridge()?.metadata_choose_export_folder) throw new Error("Folder selection is unavailable.");
      const path = await bridge().metadata_choose_export_folder();
      if (path) { setFolder(path); setResult(null); }
    } catch (err) { setError(String(err?.message || err)); }
  }

  async function exportMetadata() {
    if (!selection.length || !folder) return;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      if (!bridge()?.metadata_export_records) throw new Error("Metadata export is unavailable.");
      const response = await bridge().metadata_export_records(selection, folder);
      if (!response || !Array.isArray(response.results)) throw new Error("Export did not return a verifiable result.");
      setResult(response);
    } catch (err) { setError(String(err?.message || err)); }
    finally { setBusy(false); }
  }

  // Keep the export log approachable without changing backend statuses:
  // newly exported and versioned files are both successful exports.
  const exportOutcome = item => {
    if (item.status === "exported" || item.status === "versioned") {
      return { label: "Success", detail: "" };
    }
    if (item.status === "skipped") {
      return { label: "Skipped", detail: "" };
    }
    return {
      label: "Failed",
      detail: String(item.message || `Unexpected export status: ${item.status || "unknown"}`),
    };
  };
  const totals = (result?.results || []).reduce((counts, item) => {
    const outcome = exportOutcome(item);
    counts[outcome.label] = (counts[outcome.label] || 0) + 1;
    return counts;
  }, {});

  return <main className={styles.page}>
    <button type="button" className={styles.back} onClick={onBack}>
      <ArrowLeft size={16}/> Metadata
    </button>
    <header className={styles.heading}>
      <span>METADATA EXPORT</span>
      <h1>Export Metadata</h1>
      <p>Export saved CoCANoT metadata as JSON and select associated sanitized documents to include. Identical files are skipped. Review exported data before sharing.</p>
    </header>
    <section className={styles.panel}>
      <div className={styles.panelHeader}>
        <div><h2>Select patients and records</h2><p>Select metadata and associated documents independently.</p></div>
        <button type="button" className={styles.secondary} onClick={loadPatients} disabled={busy || loadingPatients}>
          <RefreshCw size={14}/> Refresh patients
        </button>
      </div>
      {loadingPatients && <p className={styles.muted}>Loading patients…</p>}
      {!loadingPatients && patients.length === 0 && <p className={styles.muted}>No locally stored patients were found.</p>}
      {patients.length > 0 && <label className={styles.searchField}>
        <Search size={15}/>
        <input type="search" value={patientSearch} onChange={event => setPatientSearch(event.target.value)}
          placeholder="Find a patient by ID" aria-label="Search patients"/>
      </label>}
      {patients.filter(patient => patient.toLowerCase().includes(patientSearch.trim().toLowerCase())).map(patient => {
        const enabled = Boolean(selectedPatients[patient]);
        const inventory = inventories[patient] || [];
        const isLoading = Boolean(loadingRecords[patient]);
        const mode = selectedPatients[patient]?.mode || "all";
        const currentKeys = new Set(mode === "all" ? inventory.map(keyOf) : selectedPatients[patient]?.records || []);
        return <div className={styles.patient} key={patient}>
          <label className={styles.patientHeader}>
            <input type="checkbox" checked={enabled} disabled={busy}
              onChange={event => togglePatient(patient, event.target.checked)}/>
            <strong>Patient {patient}</strong>
            <span>{enabled ? `${currentKeys.size} selected records` : "Not selected"}</span>
          </label>
          {enabled && <div className={styles.patientBody}>
            <div className={styles.mode}>
              <label><input type="radio" checked={mode === "all"} disabled={busy}
                onChange={() => setSelectedPatients(old => ({ ...old, [patient]: { mode: "all", records: [] } }))}/> Export all metadata for this patient</label>
              <label><input type="radio" checked={mode === "custom"} disabled={busy}
                onChange={() => setSelectedPatients(old => ({
                  ...old, [patient]: { mode: "custom", records: inventory.map(keyOf) },
                }))}/> Select individual records</label>
            </div>
            {!isLoading && inventory.length > 0 && <div className={styles.documentToolbar}>
              <span>{inventory.reduce((n,r)=>n+(r.documents || []).filter(d=>d.available).length,0)} associated documents available</span>
              <button type="button" className={styles.secondary} disabled={busy || !inventory.some(r=>(r.documents || []).some(d=>d.available))} onClick={()=>inventory.forEach(r=>toggleDocuments(patient,r,(r.documents || []).filter(d=>d.available).map(d=>d.document_id),true))}>Select all documents</button>
              <button type="button" className={styles.secondary} disabled={busy || !inventory.some(r=>selectedDocs(patient,r).length)} onClick={()=>inventory.forEach(r=>toggleDocuments(patient,r,selectedDocs(patient,r),false))}>Clear documents</button>
            </div>}
            {isLoading ? <p className={styles.muted}>Loading records…</p>
              : inventory.length === 0 ? <p className={styles.muted}>No metadata records found for this patient.</p>
              : <>
                <label className={styles.searchField}>
                  <Search size={15}/>
                  <input type="search" value={recordSearches[patient] || ""}
                    onChange={event => setRecordSearches(old => ({ ...old, [patient]: event.target.value }))}
                    placeholder="Search records by ID or data type" aria-label={`Search records for patient ${patient}`}/>
                </label>
                <div className={styles.groupList}>
                  {groups.map(([tableName]) => {
                    const records = inventory.filter(record => record.table_name === tableName);
                    if (!records.length) return null;
                    const query = (recordSearches[patient] || "").trim().toLowerCase();
                    const filtered = query
                      ? records.filter(record => (record.label + " " + record.table_name).toLowerCase().includes(query))
                      : records;
                    if (!filtered.length) return null;
                    const selectedCount = records.filter(record => currentKeys.has(keyOf(record))).length;
                    const expanded = (expandedGroups[`${patient}:${tableName}`] ?? records.some(r=>r.documents?.length > 0)) || Boolean(query);
                    const groupDocuments = records.reduce((n,r)=>n+(r.documents || []).length,0);
                    return <div className={styles.group} key={tableName}>
                      <div className={styles.groupHeader}>
                        <input type="checkbox" checked={selectedCount === records.length}
                          ref={node => { if (node) node.indeterminate = selectedCount > 0 && selectedCount < records.length; }}
                          aria-label={`Select all ${tableName} for patient ${patient}`}
                          disabled={busy}
                          onChange={event => toggleGroup(patient, tableName, event.target.checked)}/>
                        <button type="button" className={styles.groupToggle}
                          aria-expanded={expanded}
                          onClick={() => toggleGroupExpanded(patient, tableName)}>
                          {expanded ? <ChevronDown size={16}/> : <ChevronRight size={16}/>}
                          <strong>{tableName}</strong>
                          <span>{selectedCount} of {records.length} selected{groupDocuments > 0 ? ` · ${groupDocuments} documents` : ""}</span>
                        </button>
                      </div>
                      {expanded && <div className={styles.groupRecords}>
                        {filtered.map(record => {
                          const docs = record.documents || [];
                          const available = docs.filter(doc=>doc.available);
                          const chosen = selectedDocs(patient,record);
                          return <div key={keyOf(record)} className={styles.recordBlock}>
                            <div className={styles.record}>
                              <label className={styles.recordChoice}>
                                <input type="checkbox" checked={currentKeys.has(keyOf(record))} disabled={busy}
                                  onChange={event=>toggleRecord(patient,record,event.target.checked)}/>
                                <span>{record.label}</span>
                              </label>
                              <label className={styles.documentChoice}>
                                <input type="checkbox" checked={available.length > 0 && chosen.length === available.length}
                                  ref={node=>{if(node)node.indeterminate=chosen.length>0 && chosen.length<available.length;}}
                                  disabled={busy || !available.length} onChange={event=>toggleDocuments(patient,record,available.map(d=>d.document_id),event.target.checked)}/>
                                {docs.length ? `${docs.length} associated document${docs.length===1?"":"s"}` : "No associated documents"}
                              </label>
                            </div>
                            {docs.length>0 && <div className={styles.documentList}>{docs.map(doc=><label key={doc.document_id}>
                              <input type="checkbox" checked={chosen.includes(doc.document_id)} disabled={busy || !doc.available}
                                onChange={event=>toggleDocuments(patient,record,[doc.document_id],event.target.checked)}/>
                              <span>{doc.file_name}{!doc.available && " · File unavailable"}</span>
                            </label>)}</div>}
                          </div>;
                        })}
                      </div>}
                    </div>;
                  })}
                  {(recordSearches[patient] || "").trim() && !inventory.some(record =>
                    (record.label + " " + record.table_name).toLowerCase().includes(recordSearches[patient].trim().toLowerCase())
                  ) && <p className={styles.muted}>No matching records.</p>}
                </div>
              </>}
          </div>}
        </div>;
      })}
    </section>
    <section className={styles.panel}>
      <h2>Export destination</h2>
      <p className={styles.muted}>Select an existing folder. Files will be grouped by patient and modality, with a manifest tracking duplicates and versions.</p>
      <div className={styles.folder}>
        <code>{folder || "No destination selected"}</code>
        <button className={styles.secondary} type="button" onClick={chooseFolder} disabled={busy}>
          <FolderOpen size={16}/> Browse
        </button>
      </div>
    </section>
    {error && <div className={styles.error} role="alert">{error}</div>}
    <div className={styles.actions}>
      <span>{metadataCount} metadata record{metadataCount === 1 ? "" : "s"} · {documentCount} document{documentCount===1?"":"s"} selected</span>
      <button className={styles.primary} disabled={busy || !folder || !selection.length || Object.values(loadingRecords).some(Boolean)}
        type="button" onClick={exportMetadata}>
        <Download size={16}/>{busy ? "Exporting…" : "Export Selected Files"}
      </button>
    </div>
    {result && <section className={styles.panel} aria-live="polite">
      <h2><CheckCircle2 size={17}/> Export results</h2>
      <p className={styles.muted}>
        {totals.Success || 0} successful · {totals.Skipped || 0} skipped · {totals.Failed || 0} failed
      </p>
      <div className={styles.results}>
        {result.results.map((item, index) => {
          const outcome = exportOutcome(item);
          return <div key={index} className={styles.result}>
            <strong>{item.patient_id} · {item.table_name} · {item.record_id}{item.kind === "document" ? ` · ${item.file_name || "Associated document"}` : " · Metadata"}</strong>
            <span className={outcome.label === "Failed" ? styles.resultError : undefined}>
              {outcome.label}{outcome.detail ? `: ${outcome.detail}` : ""}
            </span>
          </div>;
        })}
      </div>
    </section>}
  </main>;
}
