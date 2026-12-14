import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleHelp, RefreshCw } from "lucide-react";
import styles from "./ImagingDashboard.module.css";

const api = () => window.pywebview?.api;
const name = path => String(path || "").split(/[\\/]/).pop();
const choices = [["skip","Skip preprocessing"],["import","Import preprocessed DWI"],["local","Preprocess on CoCANoT"]];
function check(result) {
  if (result?.request_conflict || result?.ok === false) {
    const error = new Error(result.message || result.error || "Imaging request unavailable.");
    error.requestConflict = result?.request_conflict === true;
    throw error;
  }
  return result;
}
export default function DwiPreprocessing({ready,scrubReady,busy,selectionKey,choice,onChoiceChange,onDwiStarted,onDwiInvalidated,dwiComplete}) {
  const [expanded,setExpanded]=useState(false);
  const [rows,setRows]=useState(null);
  const setChoice=onChoiceChange;
  const [primary,setPrimary]=useState("");
  const [method,setMethod]=useState("");
  const [reverse,setReverse]=useState("");
  const [confirmReverse,setConfirmReverse]=useState(false);
  const [shellMode,setShellMode]=useState("manual");
  const [shellRange,setShellRange]=useState("");
  const [confirmShells,setConfirmShells]=useState(false);
  const [files,setFiles]=useState({});
  const [overrides,setOverrides]=useState({});
  const [manual,setManual]=useState({});
  const [advanced,setAdvanced]=useState(false);
  function editOverride(key,field,value){setOverrides(old=>({...old,[key]:{...old[key],[field]:value}}));setResult(null);setExperimental(false);onDwiInvalidated();}
  function editManual(field,value){setManual(old=>({...old,[field]:value}));setResult(null);setExperimental(false);onDwiInvalidated();}
  const selectedOverrides=()=>Object.fromEntries([primary,reverse].filter(Boolean).map(key=>[key,Object.fromEntries(Object.entries(overrides[key]||{}).filter(([,v])=>v!==""&&v!=null).map(([k,v])=>[k,k==="readout_time"?Number(v):v]))]));
  const manualOptions=()=>({...Object.fromEntries(Object.entries(manual).filter(([,v])=>v!==""&&v!=null).map(([k,v])=>[k,["primary_b0","reverse_b0","threads","bet_threshold"].includes(k)?Number(v):v])),acquisitions:selectedOverrides()});
  const [originals,setOriginals]=useState([]);
  const [confirmJoint,setConfirmJoint]=useState(false);
  const [result,setResult]=useState(null);
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const [scanRetry,setScanRetry]=useState(0);
  const [scanDeferred,setScanDeferred]=useState(false);
  const [scanFailed,setScanFailed]=useState(false);
  const busyRef=useRef(busy);
  busyRef.current=busy;
  const [help,setHelp]=useState("");
  const [experimental,setExperimental]=useState(false);
  const planPayload=()=>({primary,method,reverse,confirm_reverse:confirmReverse,confirm_joint:confirmJoint,shell_mode:shellMode,shell_range:shellMode==="manual"?Number(shellRange):null,confirm_shells:confirmShells,manual_options:manualOptions()});
  async function start(kind){
    await run(()=>api().imaging_dwi_start({kind,experimental_confirmed:experimental,plan:planPayload(),files:{...files,originals}}),value=>{setResult({status:"started",job_id:value.job_id});onDwiStarted(value.job_id);setExperimental(false);});
  }
  const toggleHelp = key => setHelp(old=>old===key?"":key);
  const generation=useRef(0);
  const request=useRef(false);
  useEffect(()=>{
    generation.current++;
    setScanRetry(0);setScanDeferred(false);setScanFailed(false);
    setRows(null);setPrimary("");setMethod("");setReverse("");setResult(null);setOriginals([]);setFiles({});setOverrides({});setManual({});setError("");
  },[selectionKey,ready]);
  async function run(action,commit,{isScan=false}={}) {
    if(request.current)return;
    request.current=true;setPending(true);setError("");setResult(null);
    if (!isScan) onDwiInvalidated();
    const current=generation.current;
    try{
      let value;
      for(let attempt=0;;attempt++){
        if(current!==generation.current || (isScan && busyRef.current))return;
        try{value=check(await action());break;}
        catch(e){
          // Only read-only acquisition detection is retried. Never retry a
          // processing launch or another mutation automatically.
          if(!isScan || !e.requestConflict)throw e;
          if(current!==generation.current)return;
          setScanDeferred(true);
          if(attempt>=4){setScanRetry(n=>n+1);return;}
          await new Promise(resolve=>window.setTimeout(resolve,Math.min(2500,500*(attempt+1))));
        }
      }
      if(current===generation.current){if(isScan){setScanDeferred(false);setScanFailed(false);}commit(value);}
    }catch(e){if(current===generation.current){if(isScan){setScanDeferred(false);setScanFailed(true);}setError(String(e?.message || e));}}
    finally{request.current=false;setPending(false);}
  }
  function scan(){
    setScanFailed(false);
    return run(()=>api().imaging_dwi_candidates(),value=>{setRows(value.rows);setPrimary("");setMethod("");setReverse("");setOriginals([]);onDwiInvalidated();},{isScan:true});
  }
  useEffect(()=>{
    if(!ready||!expanded||choice==="skip"||busy||pending||scanFailed||(rows!==null&&!scanDeferred))return;
    const timer=window.setTimeout(()=>{if(!request.current)void scan();},scanDeferred?2000:350);
    return ()=>window.clearTimeout(timer);
  },[ready,expanded,choice,busy,pending,selectionKey,rows,scanRetry,scanDeferred,scanFailed]);
  const selected=rows?.find(row=>row.value===primary);
  const candidates=(rows||[]).filter(row=>row.classification==="diffusion");
  const selectable=(rows||[]).filter(row=>row.volumes>1);
  const joint=method==="topup_eddy_joint";
  const usesReference=method!==""&&method!=="eddy_only";
  const references=(rows||[]).filter(row=>row.value!==primary);
  function changePrimary(value){
    setPrimary(value);setResult(null);setReverse("");setConfirmReverse(false);setConfirmShells(false);
    setMethod("");setConfirmJoint(false);setManual({});
  }
  async function pick(kind){
    await run(()=>api().imaging_dwi_pick_file(kind),value=>{
      if(value)setFiles(old=>kind==="image"?{image:value}:{...old,[kind]:value});
    });
  }
  const disabled=busy||pending;
  const configurationKey=JSON.stringify([choice,primary,method,reverse,confirmReverse,confirmJoint,shellMode,shellRange,confirmShells,files,originals,overrides,manual]);
  const previousConfiguration=useRef(configurationKey);
  useEffect(()=>{
    if(previousConfiguration.current!==configurationKey){
      previousConfiguration.current=configurationKey;
      if(dwiComplete)onDwiInvalidated();
    }
  },[configurationKey,dwiComplete]);
  if(!ready)return <section className={styles.dwiWorkspace}><div className={styles.dwiPanelHeading}><h3><span className={styles.processStep}>3C</span> DWI preprocessing <span className={styles.dwiOptional}>(optional)</span></h3><span className={styles.dwiOptional}>Available after Step 3A</span></div></section>;
  return <section className={styles.dwiWorkspace}>
    <div className={styles.dwiPanelHeading}>
      <h3><span className={styles.processStep}>3C</span> DWI preprocessing <span className={styles.dwiOptional}>(optional)</span></h3>
      <button type="button" className={styles.secondaryButton} aria-expanded={expanded} aria-controls="dwi-preprocessing-content" onClick={()=>setExpanded(value=>!value)}>
        {expanded?<ChevronDown size={15} aria-hidden="true"/>:<ChevronRight size={15} aria-hidden="true"/>} {expanded?"Hide DWI preprocessing":"Show DWI preprocessing"}
      </button>
    </div>
    <div id="dwi-preprocessing-content" hidden={!expanded}>
    {expanded&&<div style={{display:"grid",gap:16}}>
      <div className={styles.dwiPanelHeading}>
      <button type="button" className={styles.secondaryButton} disabled={disabled} onClick={scan}>
        <RefreshCw size={13}/> {scanDeferred?"Waiting to read metadata…":pending && rows===null?"Reading metadata…":rows===null?"Read acquisition metadata":"Refresh metadata"}
      </button>
    </div>
    <section className={styles.dwiAcquisitions}>
      <div className={styles.dwiPanelHeading}>
        <h4>Acquisition metadata{rows!==null?" ("+rows.length+")":""}</h4>
      </div>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead><tr><th>Acquisition</th><th>Type</th><th>Volumes</th><th>b0</th><th>Phase encoding</th><th>Readout (s)</th><th>Input checks</th></tr></thead>
          <tbody>{!rows?.length?<tr><td colSpan={7} className={styles.empty}>{rows===null?(scanDeferred?"Waiting for imaging requests…":pending?"Reading acquisition metadata…":"Not scanned"):"No acquisition metadata available"}</td></tr>:rows.map(row=><tr key={row.value} className={(primary===row.value||(joint&&reverse===row.value))&&choice==="local"?styles.dwiSelectedRow:undefined}>
            <td className={styles.dwiFilename}><strong title={row.value}>{name(row.value)}</strong>{row.issues?.length>0&&<details className={styles.dwiIssues}><summary>{row.issues.length} issue{row.issues.length===1?"":"s"}</summary><ul>{row.issues.map(issue=><li key={issue}>{issue}</li>)}</ul></details>}</td>
            <td>{{diffusion:"DWI",baseline:"b0 reference",possible_diffusion:"Possible DWI",unknown:"Unknown",no_evidence:"Unconfirmed reference"}[row.classification]||row.classification}</td>
            <td>{row.volumes??"—"}</td><td>{row.b0_count??"—"}</td><td>{row.phase_encoding??"—"}</td><td title={String(row.readout_time??"")}>{row.readout_time==null?"—":Number(row.readout_time.toPrecision(7)).toString()}</td>
            <td>{row.primary_ready?"Gradient and acquisition metadata checks passed":row.issues?.length?"Review required":"—"}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <div className={styles.dwiChoiceBlock}>
      <h4>Preprocessing method</h4>
      <div role="group" aria-label="Preprocessing method" className={styles.dwiChoices}>
        {choices.map(([value,label])=><button key={value} type="button" aria-pressed={choice===value} disabled={disabled} onClick={()=>{setChoice(value);setResult(null);setError("");setHelp("");setExperimental(false);}}>{label}</button>)}
      </div>
    </div>
    {choice==="import"&&<section className={styles.dwiForm}>
      <h4>Import preprocessed DWI</h4>
      <div className={styles.metadataField}><span>Associated original acquisitions ({originals.length})</span>
        <div className={styles.dwiSourceChoices}>
          {candidates.length===0?<span className={styles.dwiOptional}>No original DWI available</span>:candidates.map(row=><label className={styles.checkbox} key={row.value}>
            <input type="checkbox" disabled={disabled} checked={originals.includes(row.value)} onChange={e=>{setOriginals(old=>e.target.checked?[...old,row.value]:old.filter(key=>key!==row.value));setResult(null);}}/>
            <span title={row.value}>{name(row.value)}</span>
          </label>)}
        </div>
      </div>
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
        <div>{result.association?.originals?.length?result.association.originals.length+" original acquisition(s) proposed; not confirmed.":"Original not associated."}</div>
        {result.association?.originals?.length>0&&<div>Combined original volume count: {result.association.original_volume_count}. Volume count {result.association.same_volume_count?"matches":"differs"}; spatial shape {result.association.same_spatial_shape?"matches":"differs"}.</div>}
        <div>{result.limitations.join(" ")}</div>
      </div>}
      <div className={styles.dwiFormFooter}><span className={styles.dwiOptional}>Experimental import</span><button type="button" disabled={disabled||!files.image} className={styles.ctaButton} onClick={()=>run(()=>api().imaging_dwi_inspect_import({...files,originals}),setResult)}>Validate files</button></div>
    </section>}
    {choice==="local"&&<section className={styles.dwiForm}>
      <h4>Correction configuration</h4>
      <p className={styles.dwiOptional}>Select acquisitions from the same patient and imaging session. Review the acquisition details before configuring correction.</p>
      <div className={styles.dwiFields}>
        <label className={styles.metadataField}><span>{joint?"First DWI acquisition":"Primary DWI"}</span><select disabled={disabled} value={primary} onChange={e=>changePrimary(e.target.value)}>
          <option value="">Select acquisition</option>{selectable.map(row=><option value={row.value} key={row.value}>{name(row.value)}</option>)}
        </select></label>
        <label className={styles.metadataField}><span>Correction method</span><select disabled={disabled||!selected} value={primary?method:""} onChange={e=>{setMethod(e.target.value);setReverse("");setConfirmJoint(false);setConfirmReverse(false);setConfirmShells(false);setResult(null);}}>
          <option value="">{primary?"Select correction method":"Select primary DWI first"}</option><option value="eddy_only">EDDY only</option><option value="topup_eddy">TOPUP + EDDY (single acquisition)</option><option value="topup_eddy_joint">TOPUP + EDDY (joint acquisitions)</option>
        </select></label>
        {usesReference&&primary&&<label className={styles.metadataField}><span>{joint?"Second DWI acquisition":"Reverse phase-encoded reference"}</span><select disabled={disabled} value={reverse} onChange={e=>{setReverse(e.target.value);setConfirmReverse(false);setConfirmJoint(false);setConfirmShells(false);setResult(null);}}>
          <option value="">Select reference</option>{references.map(ref=><option key={ref.value} value={ref.value}>{name(ref.value)} </option>)}
        </select></label>}
        <div className={styles.metadataField}><span className={styles.estimateLabel}>Shell tolerance <button type="button" className={styles.estimateHelpButton} aria-label="About shell tolerance" aria-expanded={help==="shell"} onClick={()=>toggleHelp("shell")}><CircleHelp size={14}/></button></span>
          <select aria-label="Shell tolerance" disabled={disabled||!selected} value={shellMode} onChange={e=>{setShellMode(e.target.value);setConfirmShells(false);setResult(null);}}><option value="manual">Manual entry</option></select>
          {help==="shell"&&<small className={styles.estimateHelpText}>EDDY groups nearby b-values into shells using this tolerance. Enter the tolerance specified by your acquisition protocol; CoCANoT does not recommend a value.</small>}
        </div>
        {shellMode==="manual"&&<label className={styles.metadataField}><span>Range (s/mm²)</span><input type="number" min="1" max="250" disabled={disabled} value={shellRange} onChange={e=>{setShellRange(e.target.value);setConfirmShells(false);setResult(null);}}/></label>}
      </div>
      {method==="topup_eddy"&&reverse&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmReverse} onChange={e=>{setConfirmReverse(e.target.checked);setResult(null);}}/> Confirm this single volume is a b0.</label>}
      {selected&&method&&<div className={styles.dwiForm}>
        <h4>Acquisition metadata — review and correct if needed</h4>
        {[primary,...(usesReference&&reverse?[reverse]:[])].map((key,i)=>{
          const row=rows.find(item=>item.value===key);
          const values=overrides[key]||{};
          return <div key={key} className={styles.dwiForm}>
            <strong title={key}>{name(key)}</strong>
            <div className={styles.dwiFields}>
              <label className={styles.metadataField}><span>Phase encoding (source: {row?.phase_encoding||"missing"})</span>
                <select disabled={disabled} value={values.phase_encoding||""} onChange={e=>editOverride(key,"phase_encoding",e.target.value)}>
                  <option value="">Use source metadata</option>{["i","i-","j","j-","k","k-"].map(v=><option key={v}>{v}</option>)}
                </select></label>
              <label className={styles.metadataField}><span>Total readout time (s)</span><input type="number" min="0" step="any" disabled={disabled} placeholder={row?.readout_time==null?"Missing — enter value":String(row.readout_time)} value={values.readout_time??""} onChange={e=>editOverride(key,"readout_time",e.target.value)}/></label>
              {["bval","bvec"].map(kind=><div className={styles.field} key={kind}><span>{kind==="bval"?"B-values":"B-vectors"} override</span><div className={styles.dwiFileInput}><input readOnly aria-label={kind+" override for "+name(key)} value={values[kind]?name(values[kind]):""} placeholder="Use source sidecar"/><button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>run(()=>api().imaging_dwi_pick_file(kind),value=>{if(value)editOverride(key,kind,value);})}>Browse…</button>{values[kind]&&<button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>editOverride(key,kind,"")}>Reset</button>}</div></div>)}
              <label className={styles.metadataField}><span>Baseline volume index (0-based)</span><input type="number" min="0" max={Math.max(0,(row?.volumes||1)-1)} step="1" disabled={disabled} placeholder="First validated b0" value={manual[i?"reverse_b0":"primary_b0"]??""} onChange={e=>editManual(i?"reverse_b0":"primary_b0",e.target.value)}/><small>Source b0 indices: {row?.b0_indices?.join(", ")||"none reported"}</small></label>
            </div>
          </div>;
        })}
        <button type="button" className={styles.secondaryButton} aria-expanded={advanced} onClick={()=>setAdvanced(v=>!v)}>{advanced?"Hide":"Show"} mask, TOPUP and resource overrides</button>
        {advanced&&<div className={styles.dwiFields}>
          {usesReference&&<label className={styles.metadataField}><span>TOPUP configuration</span><select disabled={disabled} value={manual.topup_config||""} onChange={e=>editManual("topup_config",e.target.value)}><option value="">Use dimension-compatible default</option>{["b02b0_1.cnf","b02b0_2.cnf","b02b0_4.cnf"].map(v=><option key={v}>{v}</option>)}</select></label>}
          <label className={styles.metadataField}><span>BET fractional intensity threshold</span><input type="number" min="0" max="1" step="0.01" disabled={disabled||!!manual.mask} value={manual.bet_threshold??""} placeholder="FSL default" onChange={e=>editManual("bet_threshold",e.target.value)}/></label>
          <div className={styles.field}><span>Custom binary brain mask</span><div className={styles.dwiFileInput}><input readOnly aria-label="Custom brain mask" placeholder="Generate with BET" value={manual.mask?name(manual.mask):""}/><button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>run(()=>api().imaging_dwi_pick_file("mask"),value=>{if(value)editManual("mask",value);})}>Browse…</button>{manual.mask&&<button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>editManual("mask","")}>Reset</button>}</div></div>
          <label className={styles.metadataField}><span>CPU threads (within current budget)</span><input type="number" min="1" step="1" disabled={disabled} value={manual.threads??""} placeholder="Current processing budget" onChange={e=>editManual("threads",e.target.value)}/></label>
        </div>}
      </div>}
      {joint&&reverse&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmJoint} onChange={e=>{setConfirmJoint(e.target.checked);setResult(null);}}/> Both acquisitions belong to the same imaging session and are appropriate for joint correction.</label>}
      {selected&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmShells} onChange={e=>{setConfirmShells(e.target.checked);setResult(null);}}/> I have verified the acquisition shells.</label>}
      {result?.status==="configuration_only"&&<div className={styles.infoStrip} role="status"><strong>Configuration validated — {result.volume_count} planned volumes</strong>{result.joint_correction&&<div className={styles.tableWrapper}><table className={styles.table}><thead><tr><th>Source acquisition</th><th>Planned output volumes</th><th>PE row</th></tr></thead><tbody>{result.source_ranges.map(source=><tr key={source.source}><td>{name(source.source)}</td><td>{source.start+1}–{source.stop}</td><td>{source.acquisition_row}</td></tr>)}</tbody></table></div>}<details><summary>Acquisition parameters</summary><pre>{result.acqparams.map(row=>row.join(" ")).join("\n")}</pre><div>{result.index.length} volume indices · shell tolerance {result.shell_range} s/mm².</div><div>{result.warning}</div></details></div>}
      <div className={styles.dwiFormFooter}><span className={styles.dwiOptional}>Experimental CPU correction</span><button type="button" className={styles.ctaButton} disabled={disabled||!method||!selected||!shellRange||!confirmShells||(usesReference&&!reverse)||(joint&&!confirmJoint)} onClick={()=>run(()=>api().imaging_dwi_plan(planPayload()),setResult)}>Validate configuration</button></div>
    </section>}
    {((choice==="local"&&result?.status==="configuration_only")||(choice==="import"&&result?.status==="header_and_gradients_validated"))&&<div className={styles.dwiForm}>
      <div className={styles.infoStrip}>Experimental workflow: correction precedes derivative defacing. Scientific validation is pending. Use approved test data only. Outputs require separate privacy and preprocessing review.</div>
      <label className={styles.checkbox}><input type="checkbox" checked={experimental} disabled={disabled} onChange={e=>setExperimental(e.target.checked)}/> I confirm experimental processing.</label>
      <div className={styles.dwiFormFooter}>{choice==="local"&&!scrubReady&&<span className={styles.dwiOptional}>Complete Step 3B first.</span>}<button type="button" className={styles.ctaButton} disabled={disabled||!experimental||(choice==="local"&&!scrubReady)} onClick={()=>start(choice==="local"?"correction":"import")}>{choice==="local"?"Start preprocessing":"Import and de-identify"}</button></div>
    </div>}
    {dwiComplete?<div className={styles.infoStrip} role="status">Step 3C complete. Step 3D is available once its other prerequisites are met.</div>:choice!=="skip"&&<div className={styles.infoStrip} role="status">Step 3D is locked until this DWI job completes successfully. {result?.status==="started"?"See Pipeline Log for progress.":""}</div>}
    {error&&<div className={styles.problemBox} role="alert">{error}</div>}
    </div>}
    </div>
  </section>;
}
