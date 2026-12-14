import { useEffect, useRef, useState } from "react";
import styles from "./ImagingDashboard.module.css";

const api = () => window.pywebview?.api;
const name = path => String(path || "").split(/[\\/]/).pop();
const choices = [["skip","Skip preprocessing"],["import","Import preprocessed DWI"],["local","Preprocess on CoCANoT"]];
function check(result) {
  if (result?.request_conflict || result?.ok === false) throw new Error(result.message || result.error || "Imaging is busy. Retry.");
  return result;
}
export default function DwiPreprocessing({ready,busy,selectionKey}) {
  const [rows,setRows]=useState(null);
  const [choice,setChoice]=useState("skip");
  const [primary,setPrimary]=useState("");
  const [method,setMethod]=useState("eddy_only");
  const [reverse,setReverse]=useState("");
  const [confirmReverse,setConfirmReverse]=useState(false);
  const [shellMode,setShellMode]=useState("auto");
  const [shellRange,setShellRange]=useState("50");
  const [confirmShells,setConfirmShells]=useState(false);
  const [files,setFiles]=useState({});
  const [original,setOriginal]=useState("");
  const [result,setResult]=useState(null);
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const generation=useRef(0);
  const request=useRef(false);
  useEffect(()=>{
    generation.current++;
    setRows(null);setPrimary("");setReverse("");setResult(null);setOriginal("");setFiles({});setError("");setChoice("skip");
  },[selectionKey,ready]);
  async function run(action,commit) {
    if(request.current)return;
    request.current=true;setPending(true);setError("");setResult(null);
    const current=generation.current;
    try{
      const value=check(await action());
      if(current===generation.current)commit(value);
    }catch(e){if(current===generation.current)setError(String(e?.message || e));}
    finally{request.current=false;setPending(false);}
  }
  function scan(){
    return run(()=>api().imaging_dwi_candidates(),value=>{setRows(value.rows);setPrimary("");setReverse("");setOriginal("");});
  }
  useEffect(()=>{if(ready && !busy && rows===null && !request.current) void scan();},[ready,busy,selectionKey]);
  const selected=rows?.find(row=>row.value===primary);
  const candidates=(rows||[]).filter(row=>row.classification==="diffusion");
  function changePrimary(value){
    setPrimary(value);setResult(null);setReverse("");setConfirmReverse(false);setConfirmShells(false);
    const row=rows.find(item=>item.value===value);
    setMethod(row?.recommendation==="topup_eddy"?"topup_eddy":"eddy_only");
  }
  async function pick(kind){
    await run(()=>api().imaging_dwi_pick_file(kind),value=>{
      if(value)setFiles(old=>kind==="image"?{image:value}:{...old,[kind]:value});
    });
  }
  const disabled=busy||pending;
  if(!ready)return null;
  return <section style={{border:"1px solid #dce5ec",borderRadius:8,padding:16,margin:"16px 0",display:"grid",gap:12}}>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}>
      <h3 style={{margin:0}}>DWI preprocessing (optional)</h3>
      <button type="button" className={styles.secondaryButton} disabled={disabled} onClick={scan}>{pending?"Checking…":"Detect acquisitions"}</button>
    </div>
    {rows && <div style={{display:"grid",gap:8}}>
      {rows.length===0?<span>No diffusion candidates detected.</span>:rows.map(row=><div key={row.value} style={{borderBottom:"1px solid #e2e8ee",paddingBottom:8}}>
        <strong>{name(row.value)}</strong>
        <div>{row.classification.replaceAll("_"," ")} · {row.volumes??"?"} volumes · {row.b0_count??"?"} b0 · {row.phase_encoding??"PE unknown"} · {row.readout_time==null?"readout unknown":row.readout_time+" s"}</div>
        {row.issues?.map(issue=><small key={issue} style={{display:"block"}}>{issue}</small>)}
      </div>)}
    </div>}
    <div role="group" aria-label="Preprocessing method" style={{display:"flex",flexWrap:"wrap",gap:8}}>
      {choices.map(([value,label])=><button key={value} type="button" aria-pressed={choice===value} className={choice===value?styles.ctaButton:styles.secondaryButton} disabled={disabled} onClick={()=>{setChoice(value);setResult(null);setError("");}}>{label}</button>)}
    </div>
    {choice==="skip"&&<small>Continue with header scrubbing, defacing and the existing review workflow.</small>}
    {choice==="import"&&<>
      <label>Associated original acquisition <select value={original} disabled={disabled} onChange={e=>{setOriginal(e.target.value);setResult(null);}}>
        <option value="">Original not provided / not selected</option>
        {candidates.map(row=><option key={row.value} value={row.value}>{name(row.value)}</option>)}
      </select></label>
      {[["image","Preprocessed NIfTI"],["bval","B-values"],["bvec","Corrected b-vectors"],["metadata","Processing JSON (optional)"]].map(([kind,label])=><div key={kind} style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <strong>{label}</strong><span>{files[kind]?name(files[kind]):kind==="image"?"Not selected":"Auto-match sidecar"}</span>
        <button type="button" disabled={disabled} className={styles.secondaryButton} onClick={()=>pick(kind)}>Browse</button>
        {files[kind]&&kind!=="image"&&<button type="button" disabled={disabled} className={styles.secondaryButton} onClick={()=>{setFiles(old=>({...old,[kind]:undefined}));setResult(null);}}>Clear</button>}
      </div>)}
      <button type="button" disabled={disabled||!files.image} className={styles.ctaButton} onClick={()=>run(()=>api().imaging_dwi_inspect_import({...files,original}),setResult)}>Validate files</button>
      <small>Intake preview only. Files are not copied or approved for export.</small>
      {result?.status==="header_and_gradients_validated"&&<div role="status">
        <strong>Header and gradients validated</strong>
        <div>{result.volumes} volumes · {result.b0_count} b0 · {result.shape.join(" × ")}</div>
        <div>{result.association?.original?"Original association proposed; not confirmed.":"Original not associated."}</div>
        {result.association?.original&&<div>Volume count {result.association.same_volume_count?"matches":"differs"}; spatial shape {result.association.same_spatial_shape?"matches":"differs"}.</div>}
        <small>{result.limitations.join(" ")}</small>
      </div>}
    </>}
    {choice==="local"&&<>
      <label>Primary DWI <select disabled={disabled} value={primary} onChange={e=>changePrimary(e.target.value)}>
        <option value="">Select acquisition</option>{candidates.map(row=><option value={row.value} key={row.value} disabled={!row.primary_ready}>{name(row.value)}</option>)}
      </select></label>
      <label>Correction method <select disabled={disabled} value={method} onChange={e=>{setMethod(e.target.value);setResult(null);}}>
        <option value="eddy_only">EDDY only</option><option value="topup_eddy">TOPUP + EDDY</option>
      </select></label>
      {method==="topup_eddy"&&<>
        <label>Reverse phase-encoded reference <select disabled={disabled} value={reverse} onChange={e=>{setReverse(e.target.value);setConfirmReverse(false);setResult(null);}}>
          <option value="">Select reference</option>{(selected?.references||[]).map(ref=><option key={ref.value} value={ref.value}>{name(ref.value)} ({ref.classification})</option>)}
        </select></label>
        {selected?.references?.find(ref=>ref.value===reverse)?.requires_b0_confirmation&&<label><input type="checkbox" checked={confirmReverse} onChange={e=>{setConfirmReverse(e.target.checked);setResult(null);}}/> Confirm this single volume is a b0.</label>}
      </>}
      {selected&&<small>Phase encoding: {selected.phase_encoding} · Total readout: {selected.readout_time} s · Recommended shell tolerance: {selected.shell_summary?.recommended_range??"review required"}</small>}
      <label>Shell tolerance <select disabled={disabled} value={shellMode} onChange={e=>{setShellMode(e.target.value);setConfirmShells(false);setResult(null);}}><option value="auto">Recommended</option><option value="manual">Manual</option></select></label>
      {shellMode==="manual"&&<label>Range (s/mm²) <input type="number" min="1" max="250" value={shellRange} onChange={e=>{setShellRange(e.target.value);setConfirmShells(false);setResult(null);}}/></label>}
      <label><input type="checkbox" checked={confirmShells} onChange={e=>{setConfirmShells(e.target.checked);setResult(null);}}/> I have verified the acquisition shells.</label>
      <button type="button" className={styles.ctaButton} disabled={disabled||!selected?.primary_ready||(method==="topup_eddy"&&!reverse)} onClick={()=>run(()=>api().imaging_dwi_plan({primary,method,reverse,confirm_reverse:confirmReverse,shell_mode:shellMode,shell_range:shellMode==="manual"?Number(shellRange):null,confirm_shells:confirmShells}),setResult)}>Validate configuration</button>
      {result?.status==="configuration_only"&&<div role="status"><strong>Configuration validated</strong><pre>{result.acqparams.map(row=>row.join(" ")).join("\n")}</pre><small>{result.index.length} volume indices · shell tolerance {result.shell_range} s/mm². {result.warning}</small></div>}
      <small>Correction execution remains disabled pending scientific validation of the defacing order and correction workflow.</small>
    </>}
    {error&&<div role="alert">{error}</div>}
  </section>;
}
