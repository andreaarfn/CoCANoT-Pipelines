import { useEffect, useRef, useState } from "react";
import { CircleHelp, RefreshCw } from "lucide-react";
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
  const [help,setHelp]=useState("");
  const toggleHelp = key => setHelp(old=>old===key?"":key);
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
  return <section className={styles.dwiWorkspace}>
    <div className={styles.dwiPanelHeading}>
      <h3>DWI preprocessing <span className={styles.dwiOptional}>(optional)</span></h3>
      <button type="button" className={styles.secondaryButton} disabled={disabled} onClick={scan}>
        <RefreshCw size={13}/> {pending && rows===null?"Detecting…":rows===null?"Detect acquisitions":"Refresh acquisitions"}
      </button>
    </div>
    <section className={styles.dwiAcquisitions}>
      <div className={styles.dwiPanelHeading}>
        <h4>Detected acquisitions{rows!==null?" ("+rows.length+")":""}</h4>
      </div>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead><tr><th>Acquisition</th><th>Type</th><th>Volumes</th><th>b0</th><th>Phase encoding</th><th>Readout (s)</th><th>Recommendation</th></tr></thead>
          <tbody>{!rows?.length?<tr><td colSpan={7} className={styles.empty}>{rows===null?(pending?"Detecting acquisitions…":"Not scanned"):"No diffusion candidates detected"}</td></tr>:rows.map(row=><tr key={row.value} className={primary===row.value&&choice==="local"?styles.dwiSelectedRow:undefined}>
            <td className={styles.dwiFilename}><strong title={row.value}>{name(row.value)}</strong>{row.issues?.length>0&&<details className={styles.dwiIssues}><summary>{row.issues.length} issue{row.issues.length===1?"":"s"}</summary><ul>{row.issues.map(issue=><li key={issue}>{issue}</li>)}</ul></details>}</td>
            <td>{{diffusion:"DWI",baseline:"b0 reference",possible_diffusion:"Possible DWI",unknown:"Unknown",no_evidence:"Unconfirmed reference"}[row.classification]||row.classification}</td>
            <td>{row.volumes??"—"}</td><td>{row.b0_count??"—"}</td><td>{row.phase_encoding??"—"}</td><td title={String(row.readout_time??"")}>{row.readout_time==null?"—":Number(row.readout_time.toPrecision(7)).toString()}</td>
            <td>{{topup_eddy:"TOPUP + EDDY",eddy_only:"EDDY only",reference:"Reference",review:"Review required",skip:"—"}[row.recommendation]||"—"}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <div className={styles.dwiChoiceBlock}>
      <h4>Preprocessing method</h4>
      <div role="group" aria-label="Preprocessing method" className={styles.dwiChoices}>
        {choices.map(([value,label])=><button key={value} type="button" aria-pressed={choice===value} disabled={disabled} onClick={()=>{setChoice(value);setResult(null);setError("");setHelp("");}}>{label}</button>)}
      </div>
    </div>
    {choice==="import"&&<section className={styles.dwiForm}>
      <h4>Import preprocessed DWI</h4>
      <label className={styles.metadataField}><span>Associated original acquisition</span><select value={original} disabled={disabled} onChange={e=>{setOriginal(e.target.value);setResult(null);}}>
        <option value="">No original selected</option>
        {candidates.map(row=><option key={row.value} value={row.value}>{name(row.value)}</option>)}
      </select></label>
      <div className={styles.dwiFields}>
        {[["image","Preprocessed NIfTI"],["bval","B-values"],["bvec","Corrected b-vectors"],["metadata","Processing JSON (optional)"]].map(([kind,label])=><div key={kind} className={styles.field}>
          <span>{label}</span><div className={styles.dwiFileInput}>
          <input aria-label={label} readOnly value={files[kind]?name(files[kind]):""} title={files[kind]||""} placeholder={kind==="image"?"Select file":"Auto-match sidecar"}/>
          <button type="button" disabled={disabled} className={styles.secondaryButton} onClick={()=>pick(kind)}>Browse…</button>
          {files[kind]&&kind!=="image"&&<button type="button" disabled={disabled} className={styles.secondaryButton} onClick={()=>{setFiles(old=>({...old,[kind]:undefined}));setResult(null);}}>Clear</button>}</div>
        </div>)}
      </div>
      {result?.status==="header_and_gradients_validated"&&<div className={styles.infoStrip} role="status">
        <strong>Header and gradients validated</strong>
        <div>{result.volumes} volumes · {result.b0_count} b0 · {result.shape.join(" × ")}</div>
        <div>{result.association?.original?"Original association proposed; not confirmed.":"Original not associated."}</div>
        {result.association?.original&&<div>Volume count {result.association.same_volume_count?"matches":"differs"}; spatial shape {result.association.same_spatial_shape?"matches":"differs"}.</div>}
        <div>{result.limitations.join(" ")}</div>
      </div>}
      <div className={styles.dwiFormFooter}><span className={styles.dwiOptional}>Validation only — import not yet enabled</span><button type="button" disabled={disabled||!files.image} className={styles.ctaButton} onClick={()=>run(()=>api().imaging_dwi_inspect_import({...files,original}),setResult)}>Validate files</button></div>
    </section>}
    {choice==="local"&&<section className={styles.dwiForm}>
      <h4>Correction configuration</h4>
      <div className={styles.dwiFields}>
        <label className={styles.metadataField}><span>Primary DWI</span><select disabled={disabled} value={primary} onChange={e=>changePrimary(e.target.value)}>
          <option value="">Select acquisition</option>{candidates.map(row=><option value={row.value} key={row.value} disabled={!row.primary_ready}>{name(row.value)}</option>)}
        </select></label>
        <label className={styles.metadataField}><span>Correction method</span><select disabled={disabled||!selected} value={primary?method:""} onChange={e=>{setMethod(e.target.value);setResult(null);}}>
          {!primary&&<option value="">Select primary DWI first</option>}<option value="eddy_only">EDDY only</option><option value="topup_eddy">TOPUP + EDDY</option>
        </select></label>
        {method==="topup_eddy"&&primary&&<label className={styles.metadataField}><span>Reverse phase-encoded reference</span><select disabled={disabled} value={reverse} onChange={e=>{setReverse(e.target.value);setConfirmReverse(false);setResult(null);}}>
          <option value="">Select reference</option>{(selected?.references||[]).map(ref=><option key={ref.value} value={ref.value}>{name(ref.value)} ({ref.classification==="diffusion"?"DWI":"b0/reference"})</option>)}
        </select></label>}
        <div className={styles.metadataField}><span className={styles.estimateLabel}>Shell tolerance <button type="button" className={styles.estimateHelpButton} aria-label="About shell tolerance" aria-expanded={help==="shell"} onClick={()=>toggleHelp("shell")}><CircleHelp size={14}/></button></span>
          <select aria-label="Shell tolerance" disabled={disabled||!selected} value={shellMode} onChange={e=>{setShellMode(e.target.value);setConfirmShells(false);setResult(null);}}><option value="auto">Recommended{selected?.shell_summary?.recommended_range!=null?" ("+selected.shell_summary.recommended_range+" s/mm²)":""}</option><option value="manual">Manual</option></select>
          {help==="shell"&&<small className={styles.estimateHelpText}>EDDY groups nearby b-values into shells using this tolerance. Verify the acquisition protocol before overriding the recommended value.</small>}
        </div>
        {shellMode==="manual"&&<label className={styles.metadataField}><span>Range (s/mm²)</span><input type="number" min="1" max="250" disabled={disabled} value={shellRange} onChange={e=>{setShellRange(e.target.value);setConfirmShells(false);setResult(null);}}/></label>}
      </div>
      {method==="topup_eddy"&&selected?.references?.find(ref=>ref.value===reverse)?.requires_b0_confirmation&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmReverse} onChange={e=>{setConfirmReverse(e.target.checked);setResult(null);}}/> Confirm this single volume is a b0.</label>}
      {selected&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmShells} onChange={e=>{setConfirmShells(e.target.checked);setResult(null);}}/> I have verified the acquisition shells.</label>}
      {result?.status==="configuration_only"&&<div className={styles.infoStrip} role="status"><strong>Configuration validated</strong><details><summary>Acquisition parameters</summary><pre>{result.acqparams.map(row=>row.join(" ")).join("\n")}</pre><div>{result.index.length} volume indices · shell tolerance {result.shell_range} s/mm².</div><div>{result.warning}</div></details></div>}
      <div className={styles.dwiFormFooter}><span className={styles.dwiOptional}>Correction execution not yet enabled</span><button type="button" className={styles.ctaButton} disabled={disabled||!selected?.primary_ready||(method==="topup_eddy"&&!reverse)} onClick={()=>run(()=>api().imaging_dwi_plan({primary,method,reverse,confirm_reverse:confirmReverse,shell_mode:shellMode,shell_range:shellMode==="manual"?Number(shellRange):null,confirm_shells:confirmShells}),setResult)}>Validate configuration</button></div>
    </section>}
    {error&&<div className={styles.problemBox} role="alert">{error}</div>}
  </section>;
}
