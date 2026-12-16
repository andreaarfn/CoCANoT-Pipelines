import { useEffect, useState } from "react";
import { AlertTriangle, Upload, Activity } from "lucide-react";
import styles from "./ElectrophysiologyDashboard.module.css";

const api = () => window.pywebview?.api;
const operations = [["coreg","Import coregistration spreadsheet"],["anatomy","Anatomical channel mapping"],["quality","Check channel quality"],["channels","Select channels"],["notch","Line noise filtering"],["downsample","Resting-state downsampling"]];
const fields = ["channel","region","x","y","z","space"];
const key = x => String(x ?? "").trim().toLowerCase();
export default function EphysPreprocessing({ mode, onMode, records, plans, onPlans, preparation, busy, stage, onRun, ready, configureOnly=false, executeOnly=false, onEdit }) {
  const [selected, setSelected] = useState("");
  const included = [...new Map(records.filter(r => r.include).map(r=>[r.edf_path,r])).values()];
  const path = included.some(r=>r.edf_path===selected) ? selected : included[0]?.edf_path;
  const [info,setInfo] = useState(null);
  const [error,setError] = useState("");
  const [loading,setLoading] = useState(false);
  const [region,setRegion] = useState("");
  const plan = plans[path] || {};
  const sourcePlan = preparation[path] || {};
  useEffect(() => {
    let live = true;
    setInfo(null); setError(""); setRegion("");
    if (executeOnly || mode !== "local" || !path) { setLoading(false); return; }
    setLoading(true);
    api().ephys_inspect_source(path).then(result => {
      if (!live) return;
      setInfo({...result,path});
      onPlans(old => old[path] ? old : {...old,[path]:{channels:result.channels.map(c=>c.index),target:null,notch:null}});
    }).catch(e=>{if(live)setError(String(e));}).finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },[mode,path,executeOnly]);
  function update(patch) { onPlans(old=>({...old,[path]:{...old[path],...patch}})); }
  const enabled = plan.enabled || [];
  const has = id => enabled.includes(id);
  function toggleOperation(id) {
    let next = has(id) ? enabled.filter(v=>v!==id) : [...enabled,id];
    if (!next.includes("coreg")) next=next.filter(v=>v!=="anatomy");
    // Keep the existing backend dependency internal to the single UI operation.
    next=next.filter(v=>v!=="rate");
    if (next.includes("downsample")) next.push("rate");
    update({enabled:next});
  }
  const table = has("coreg") ? plan.table : null;
  const mapping = plan.mapping || {};
  const channels = info?.path===path ? info.channels : [];
  const mapped = new Map(), duplicate = new Set();
  for (const row of table?.rows || []) {
    const label = key(row[mapping.channel]);
    if (!label) continue;
    if (mapped.has(label)) duplicate.add(label);
    else mapped.set(label,row);
  }
  const labels = new Set(channels.map(c=>key(c.label)));
  const labelCounts = new Map();
  channels.forEach(c=>labelCounts.set(key(c.label),(labelCounts.get(key(c.label))||0)+1));
  const rowFor = c => duplicate.has(key(c.label)) || labelCounts.get(key(c.label))!==1 ? null : mapped.get(key(c.label));
  const regionFor = c => has("anatomy") && c ? String(rowFor(c)?.[mapping.region] ?? "").trim() : "";
  const regions = [...new Set(channels.map(regionFor).filter(Boolean))].sort();
  const chosen = has("channels") ? (plan.channels || []) : channels.map(c=>c.index);
  const rates = channels.filter(c=>chosen.includes(c.index)).map(c=>c.sampling_frequency);
  const targets = [50,100,125,128,200,250,256,400,500,512,1000,1024,2000].filter(t=>rates.length&&rates.every(r=>r%t===0)&&rates.some(r=>r>t));
  const issueMap = new Map((has("quality") ? plan.quality||[] : []).map(q=>[q.index,q.issues]));
  const missing = table ? channels.filter(c=>!rowFor(c)).length : 0;
  const unmatched = [...mapped.keys()].filter(k=>!labels.has(k)).length;
  const coordinates = channels.map(c=>{
    const row=rowFor(c);
    if (!row || !["x","y","z","space"].every(k=>mapping[k]&&String(row[mapping[k]]??"").trim())) return null;
    const xyz=["x","y","z"].map(k=>Number(row[mapping[k]]));
    return xyz.every(Number.isFinite)?{...c,xyz,space:String(row[mapping.space]).trim()}:null;
  }).filter(Boolean);
  const oneSpace = coordinates.length && new Set(coordinates.map(c=>c.space)).size===1;
  const extent = axis => [Math.min(...coordinates.map(c=>c.xyz[axis])),Math.max(...coordinates.map(c=>c.xyz[axis]))];
  function toggle(i) { update({channels:chosen.includes(i)?chosen.filter(v=>v!==i):[...chosen,i],target:null}); }
  async function importTable() {
    setError("");setLoading(true);
    try {const result=await api().ephys_coreg_import();if(result?.headers)update({table:result,mapping:result.mapping});}
    catch(e){setError(String(e));} finally{setLoading(false);}
  }
  async function screen() {
    setError("");setLoading(true);
    try {update({quality:await api().ephys_screen_channels(path)});}
    catch(e){setError(String(e));}finally{setLoading(false);}
  }
  const problems = included.map(r => {
    const p=plans[r.edf_path]; const e=p?.enabled||[]; const prep=preparation[r.edf_path]||{};
    if (!p) return {record:r.file_name,issue:"Review settings"};
    if (e.includes("coreg") && (!p.table||!p.mapping?.channel)) return {record:r.file_name,issue:"Map channel column"};
    if (e.includes("quality") && !p.quality) return {record:r.file_name,issue:"Run quality check"};
    if (e.includes("channels") && !p.channels?.length) return {record:r.file_name,issue:"Select channels"};
    if (e.includes("downsample") && (!p.target||prep.kind!=="resting")) return {record:r.file_name,issue:"Confirm resting-state and target rate"};
    if (e.includes("notch") && !p.notch) return {record:r.file_name,issue:"Enter notch frequency"};
    if (prep.trim && (!Number.isInteger(Number(prep.start))||!Number.isInteger(Number(prep.end))||Number(prep.end)<=Number(prep.start))) return {record:r.file_name,issue:"Enter whole seconds for crop start and end, with end after start."};
    return null;
  }).filter(Boolean);
  const anyOperation=included.some(r=>(plans[r.edf_path]?.enabled||[]).some(id=>id!=="rate")||preparation[r.edf_path]?.trim);
  if (executeOnly) return <section className={`${styles.card} ${styles.recordingPreparation}`}>
    <div className={styles.recordingNav}><h2 className={styles.recordingHeading}><Activity size={19}/> Optional preprocessing</h2><button type="button" className={styles.secondary} disabled={busy} onClick={onEdit}>Edit settings</button></div>
    <div style={{overflowX:"auto"}}><table className={styles.table}><thead><tr><th>Recording</th><th>Operations</th><th>Sampling frequency</th><th>Line noise filter</th><th>Crop</th></tr></thead><tbody>{included.map(r=>{
      const p=plans[r.edf_path]||{}, e=p.enabled||[], prep=preparation[r.edf_path]||{};
      return <tr key={r.edf_path}><td>{r.file_name}</td><td>{operations.filter(([id])=>e.includes(id)).map(([,label])=>label).join(", ")||"None"}</td><td>{e.includes("downsample")?(p.target?p.target+" Hz":"Not set"):"Original"}</td><td>{e.includes("notch")?(p.notch?p.notch+" Hz":"Not set"):"Off"}</td><td>{prep.trim?prep.start+" – "+prep.end+" s":"Full recording"}</td></tr>;
    })}</tbody></table></div>
    {problems.length>0&&<div className={styles.recordingNotice} role="status">{problems.map((p,i)=><div key={i}>{p.record}: {p.issue}</div>)}</div>}
    {!anyOperation&&<div className={styles.recordingNotice}>Select preprocessing operations in Step 2 or skip preprocessing.</div>}
    <div className={styles.recordingNav}><button type="button" className={styles.primary} disabled={busy||!included.length||!anyOperation||problems.length>0} onClick={onRun}>Run preprocessing</button>{stage==="running"||ready||stage==="failed"?<span className={styles.recordingNotice} role="status">{stage==="running"?"Processing…":ready?"Preprocessing complete":"Preprocessing failed"}</span>:null}</div>
  </section>;
  return <section className={`${styles.card} ${styles.recordingPreparation}`}>
    <h2 className={styles.recordingHeading}><Activity size={19}/> Optional preprocessing</h2>
    <div className={styles.ephysPreviewModeControls} role="group" aria-label="Preprocessing option">
      {[["skip","Skip preprocessing"],["local","Configure preprocessing"]].map(([v,label])=><button key={v} type="button" disabled={busy} aria-pressed={mode===v} className={mode===v?styles.ephysPreviewModeActive:""} onClick={()=>onMode(v)}>{label}</button>)}
    </div>
    {mode==="local" && <>
      <label className={styles.recordingField}>Recording<select disabled={busy||loading} value={path||""} onChange={e=>setSelected(e.target.value)}>{included.map(r=><option key={r.edf_path} value={r.edf_path}>{r.file_name}</option>)}</select></label>
      {loading&&<div className={styles.recordingNotice} role="status">Reading recording data…</div>}
      {error&&<div className={styles.errorBox} role="alert">{error}</div>}
      {info?.path===path&&<>
        <div className={styles.recordingSubsection}>
          <h3>Select preprocessing operations</h3>
          <div className={styles.preprocessingChecklist}>
            {operations.map(([id,label])=><label key={id} className={styles.preprocessingOption}><input type="checkbox" checked={has(id)} disabled={busy||(id==="anatomy"&&!has("coreg"))||(id==="downsample"&&(!has("downsample")&&sourcePlan.kind!=="resting"))} onChange={()=>toggleOperation(id)}/> <span>{label}</span>{id==="downsample"&&sourcePlan.kind!=="resting"?<small>Set resting-state in Step 1</small>:id==="anatomy"&&!has("coreg")?<small>Requires coregistration</small>:null}</label>)}
          </div>
        </div>
        {has("coreg") && <div className={styles.recordingSubsection}>
          <div className={styles.recordingNav}><h3>Coregistration</h3><button type="button" className={styles.secondary} disabled={busy||loading} onClick={importTable}><Upload size={15}/> Import spreadsheet</button>{table&&<button type="button" className={styles.secondary} disabled={busy} onClick={()=>update({table:null,mapping:{}})}>Remove</button>}</div>
          {table&&<>
            <div className={styles.recordingFieldGrid}>{fields.map(f=><label key={f} className={styles.recordingField}>{({channel:"Channel identifier",region:"Brain region",space:"Coordinate space"})[f]||f.toUpperCase()}<select disabled={busy} value={mapping[f]||""} onChange={e=>update({mapping:{...mapping,[f]:e.target.value}})}><option value="">Not mapped</option>{table.headers.map(h=><option key={h}>{h}</option>)}</select></label>)}</div>
            <div className={styles.recordingNotice}>{missing} unmapped channels · {duplicate.size} duplicate spreadsheet identifiers · {unmatched} unmatched identifiers</div>
            {has("anatomy")&&oneSpace? <div className={styles.recordingPlot}><svg viewBox="0 0 360 220" role="img" aria-label="Electrode coordinate XY projection">
              <text x="12" y="15" fontSize="11" fill="currentColor">XY projection · {coordinates[0].space}</text>
              {coordinates.map(c=>{const [a,b]=extent(0),[d,e]=extent(1);return <circle key={c.index} cx={30+300*(c.xyz[0]-a)/(b-a||1)} cy={190-155*(c.xyz[1]-d)/(e-d||1)} r="5" fill={chosen.includes(c.index)?"#287aa9":"#94a3b8"} stroke="white" role="button" tabIndex={busy||!has("channels")?-1:0} aria-label={c.label} onClick={()=>!busy&&has("channels")&&toggle(c.index)} onKeyDown={ev=>{if(!busy&&has("channels")&&["Enter"," "].includes(ev.key)){ev.preventDefault();toggle(c.index);}}}><title>{c.label}</title></circle>;})}
            </svg></div>:null}
          </>}
        </div>}
        {(has("channels")||has("quality")||has("anatomy")) && <div className={styles.recordingSubsection}>
          <div className={styles.recordingNav}><h3>Channel selection</h3>{has("quality")&&<button type="button" className={styles.secondary} disabled={busy||loading} onClick={screen}>Check signal quality</button>}<button type="button" className={styles.secondary} disabled={busy||!has("channels")} onClick={()=>update({channels:channels.map(c=>c.index),target:null})}>Select all</button><button type="button" className={styles.secondary} disabled={busy} onClick={()=>update({channels:[],target:null})}>Clear all</button></div>
          {has("channels")&&regions.length>0&&<div className={styles.recordingNav}><label className={styles.recordingField}>Brain region<select value={region} onChange={e=>setRegion(e.target.value)}><option value="">Select region</option>{regions.map(r=><option key={r}>{r}</option>)}</select></label><button className={styles.secondary} type="button" disabled={busy||!region||!has("channels")} onClick={()=>update({channels:[...new Set([...chosen,...channels.filter(c=>regionFor(c)===region).map(c=>c.index)])],target:null})}>Include region</button><button className={styles.secondary} type="button" disabled={busy||!region} onClick={()=>update({channels:chosen.filter(i=>regionFor(channels.find(c=>c.index===i))!==region),target:null})}>Exclude region</button></div>}
          <div style={{maxHeight:320,overflow:"auto"}}><table className={styles.table}><thead><tr>{has("channels")&&<th>Include</th>}<th>Channel</th>{has("anatomy")&&<th>Brain region</th>}<th>Hz</th>{has("quality")&&<th>Quality</th>}</tr></thead><tbody>{channels.map(c=><tr key={c.index}>{has("channels")&&<td><input type="checkbox" aria-label={"Include "+c.label} disabled={busy} checked={chosen.includes(c.index)} onChange={()=>toggle(c.index)}/></td>}<td>{c.label}</td>{has("anatomy")&&<td>{regionFor(c)||"Unmapped"}</td>}<td>{c.sampling_frequency}</td>{has("quality")&&<td>{issueMap.has(c.index)?issueMap.get(c.index).join(", ")||"No sampled concerns":"Not checked"}</td>}</tr>)}</tbody></table></div>
        </div>}
        {(has("downsample")||has("notch")||sourcePlan.trim) && <div className={styles.recordingSubsection}>
          <h3>Signal processing</h3>
          <div className={styles.recordingFieldGrid}>
            {has("downsample")&&<label className={styles.recordingField}>Target sampling frequency<select disabled={busy||sourcePlan.kind!=="resting"} value={plan.target??""} onChange={e=>update({target:e.target.value?Number(e.target.value):null})}><option value="">Select frequency</option>{targets.map(t=><option key={t} value={t}>{t} Hz</option>)}</select></label>}
            {has("notch")&&<label className={styles.recordingField}>Notch frequency (Hz)<input type="number" disabled={busy} min="2" placeholder="Off" value={plan.notch??""} onChange={e=>update({notch:e.target.value===""?null:Number(e.target.value)})}/></label>}
          </div>
          {has("downsample")&&sourcePlan.kind!=="resting"&&<div className={`${styles.recordingNotice} ${styles.recordingNoticeWarning}`}><AlertTriangle size={16}/> Downsampling requires a confirmed resting-state recording in Step 1.</div>}
          {sourcePlan.trim&&<div className={styles.recordingNotice}>Crop: {sourcePlan.start}–{sourcePlan.end} s</div>}
        </div>}
        <div className={styles.recordingSubsection}><h3>Processing summary</h3>{has("downsample")&&<div className={styles.recordingNotice}>Anti-aliasing filter applied before downsampling.</div>}<div className={styles.recordingSummary}><div><span>Channels retained</span><strong>{chosen.length} / {channels.length}</strong></div><div><span>Sampling frequency</span><strong>{has("downsample")?(plan.target?plan.target+" Hz":"Select frequency"):"Original"}</strong></div><div><span>Notch filter</span><strong>{has("notch")&&plan.notch?plan.notch+" Hz":"Off"}</strong></div><div><span>Crop</span><strong>{sourcePlan.trim?sourcePlan.start+" – "+sourcePlan.end+" s":"Full recording"}</strong></div></div></div>
      </>}
      {problems.length>0&&<div className={styles.recordingNotice} role="status">{problems.map((p,i)=><div key={i}>{p.record}: {p.issue}</div>)}</div>}
      {!configureOnly&&<div className={styles.recordingNav}><button type="button" className={styles.primary} disabled={busy||loading||!included.length||!anyOperation||problems.length>0} onClick={onRun}>Run preprocessing</button>{stage==="running"||ready||stage==="failed"?<span className={styles.recordingNotice} role="status">{stage==="running"?"Processing…":ready?"Preprocessing complete" :"Preprocessing failed"}</span>:null}</div>}
    </>}
  </section>;
}
