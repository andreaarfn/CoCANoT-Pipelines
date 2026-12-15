import { useEffect,useState,useRef } from "react";
import styles from "./ImagingDashboard.module.css";
const api=()=>window.pywebview?.api;
const name=path=>String(path||"").split(/[\\/]/).pop();
const methodLabel={external:"External preprocessing",topup_eddy:"TOPUP + EDDY",topup_eddy_joint:"TOPUP + EDDY (joint)",eddy_only:"EDDY only"};
function checked(value){if(value?.request_conflict||value?.ok===false)throw new Error(value.message||value.error||"Imaging is busy.");return value;}
export default function DwiDerivativeReview({exportOnly=false}){
 const [jobs,setJobs]=useState([]);
 const [selected,setSelected]=useState("");
 const [volume,setVolume]=useState(0);
 const [slice,setSlice]=useState(0.5);
 const [preview,setPreview]=useState(null);
 const [privacy,setPrivacy]=useState(false);
 const [qc,setQc]=useState(false);
 const [pending,setPending]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const [previewBusy,setPreviewBusy]=useState(false);
 const revision=useRef(0);
 const job=jobs.find(item=>item.id===selected);
 async function refresh(){try{const result=checked(await api().imaging_dwi_jobs());const reviewable=(result.jobs||[]).filter(item=>["pending_review","accepted","exported"].includes(item.status));setJobs(reviewable);setSelected(old=>reviewable.some(item=>item.id===old)?old:reviewable[0]?.id||"");}catch(e){setError(String(e?.message||e));}}
 useEffect(()=>{void refresh();},[]);
 useEffect(()=>{setVolume(0);setSlice(0.5);setPreview(null);setPrivacy(false);setQc(false);setNotice("");},[selected]);
 useEffect(()=>{
  if(exportOnly||!selected)return;
  const current=++revision.current;
  setPreviewBusy(true);
  const timer=setTimeout(async()=>{
   try{const value=checked(await api().imaging_dwi_preview(selected,volume,slice));if(current===revision.current){setPreview(value);setError("");}}
   catch(e){if(current===revision.current){setPreview(null);setError(String(e?.message||e));}}
   finally{if(current===revision.current)setPreviewBusy(false);}
  },180);
  return()=>{clearTimeout(timer);revision.current++;};
 },[selected,volume,slice,exportOnly]);
 async function act(action){setPending(true);setError("");setNotice("");try{const value=checked(await action());setNotice(value.status==="exported"?"Derivative exported.":"Review saved.");await refresh();}catch(e){setError(String(e?.message||e));}finally{setPending(false);}}
 if(!jobs.length&&!error)return null;
 return <section className={styles.dwiWorkspace}>
   <div className={styles.dwiPanelHeading}><h3>{exportOnly?"DWI derivatives export":"DWI derivative review"}</h3><button type="button" className={styles.secondaryButton} onClick={refresh} disabled={pending}>Refresh</button></div>
   <label className={styles.metadataField}><span>Derivative</span><select value={selected} onChange={e=>setSelected(e.target.value)} disabled={pending}>{jobs.map((item,index)=><option key={item.id} value={item.id}>{methodLabel[item.method]||item.method} · {item.shape?.[3]} volumes · {item.status.replaceAll("_"," ")} ({index+1})</option>)}</select></label>
   {job&&<div className={styles.dwiForm}>
     <div className={styles.dwiPanelHeading}><h4>{methodLabel[job.method]||job.method}</h4><span>{job.status.replaceAll("_"," ")}</span></div>
     {job.sources?.length>0&&<div className={styles.dwiSourceChoices}>{job.sources.map(source=><div key={source} title={source}>{name(source)}</div>)}</div>}
     {!exportOnly&&<>
       <div className={styles.dwiFields}>
        <label className={styles.metadataField}><span>Volume {volume+1} of {job.shape?.[3]}</span><input type="range" min={0} max={Math.max(0,(job.shape?.[3]||1)-1)} value={volume} onChange={e=>setVolume(Number(e.target.value))}/></label>
        <label className={styles.metadataField}><span>Axial slice position</span><input type="range" min={0} max={1} step={0.01} value={slice} onChange={e=>setSlice(Number(e.target.value))}/></label>
       </div>
       {previewBusy&&<small>Updating preview…</small>}
       {preview&&<><div className={styles.dwiPreviewGrid}>{[["Original acquisition",preview.original],["Before defacing",preview.before_defacing],["Defaced derivative",preview.corrected]].filter(([,image])=>image).map(([label,image])=><div key={label}><strong>{label}</strong><img src={image} alt={label}/></div>)}</div>
       {preview.source&&<small>{name(preview.source)} · Original volume {preview.source_index+1}</small>}
       <small>Axial previews use independent intensity scaling and slice fractions; not a registered comparison.</small></>}
       {job.status!=="exported"&&<>
        <label className={styles.checkbox}><input type="checkbox" checked={privacy} disabled={pending} onChange={e=>setPrivacy(e.target.checked)}/> I reviewed all volumes for identifying anatomy and approved de-identification.</label>
        <label className={styles.checkbox}><input type="checkbox" checked={qc} disabled={pending} onChange={e=>setQc(e.target.checked)}/> I independently reviewed and approved preprocessing quality.</label>
        <div className={styles.dwiFormFooter}><button type="button" className={styles.ctaButton} disabled={pending} onClick={()=>act(()=>api().imaging_dwi_review(selected,privacy,qc))}>Save review</button></div>
       </>}
     </>}
     {exportOnly&&<div className={styles.dwiFormFooter}><span className={styles.dwiOptional}>Export original acquisitions first.</span><button type="button" className={styles.ctaButton} disabled={pending||job.status!=="accepted"||!job.sources?.length} onClick={()=>act(()=>api().imaging_dwi_export(selected))}>Export derivative</button></div>}
   </div>}
   {notice&&<div className={styles.infoStrip} role="status">{notice}</div>}
   {error&&<div className={styles.problemBox} role="alert">{error}</div>}
 </section>;
}
