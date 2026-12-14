import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import styles from "./ImagingDashboard.module.css";

const api = () => window.pywebview?.api;
const name = path => String(path || "").split(/[\\/]/).pop();
function check(result) {
  if (result?.request_conflict || result?.ok === false) {
    const error = new Error(result.message || result.error || "Imaging request unavailable.");
    error.requestConflict = result?.request_conflict === true;
    throw error;
  }
  return result;
}
function DwiGroup({ready,scrubReady,busy,selectionKey,choice,group,excluded,onDwiStarted,onDwiInvalidated,onSourcesChange,onRemove,onChoiceChange}) {
  const [expanded,setExpanded]=useState(!group.complete);
  const dwiComplete=group.complete;
  const [associationConfirmed,setAssociationConfirmed]=useState(false);
  const [rows,setRows]=useState(null);
  const [primary,setPrimary]=useState(choice==="local"?group.sources?.[0]||"":"");
  const [method,setMethod]=useState("");
  const [reverse,setReverse]=useState(choice==="local"?group.sources?.[1]||"":"");
  const [confirmReverse,setConfirmReverse]=useState(false);
  const [shellRange,setShellRange]=useState("");
  const shellMode=shellRange.trim()===""?"default":"manual";
  const [showAll,setShowAll]=useState(false);
  const [confirmShells,setConfirmShells]=useState(false);
  const [files,setFiles]=useState({});
  const [overrides,setOverrides]=useState({});
  const [manual,setManual]=useState({});
  const [advanced,setAdvanced]=useState(false);
  function editOverride(key,field,value){setOverrides(old=>({...old,[key]:{...old[key],[field]:value}}));setResult(null);setExperimental(false);onDwiInvalidated();}
  function editManual(field,value){setManual(old=>({...old,[field]:value}));setResult(null);setExperimental(false);onDwiInvalidated();}
  const selectedOverrides=()=>Object.fromEntries([primary,reverse].filter(Boolean).map(key=>[key,Object.fromEntries(Object.entries(overrides[key]||{}).filter(([,v])=>v!==""&&v!=null).map(([k,v])=>[k,k==="readout_time"?Number(v):v]))]));
  const manualOptions=()=>({...Object.fromEntries(Object.entries(manual).filter(([,v])=>v!==""&&v!=null).map(([k,v])=>[k,["primary_b0","reverse_b0","threads","bet_threshold"].includes(k)?Number(v):v])),acquisitions:selectedOverrides()});
  const [originals,setOriginals]=useState(choice==="import"?group.sources||[]:[]);
  const [confirmJoint,setConfirmJoint]=useState(false);
  const [result,setResult]=useState(null);
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const [scanRetry,setScanRetry]=useState(0);
  const [scanDeferred,setScanDeferred]=useState(false);
  const [scanFailed,setScanFailed]=useState(false);
  const busyRef=useRef(busy);
  busyRef.current=busy;
  const [experimental,setExperimental]=useState(false);
  const planPayload=()=>({primary,method,reverse,confirm_reverse:confirmReverse,confirm_joint:confirmJoint,shell_mode:shellMode,shell_range:shellMode==="manual"?Number(shellRange):null,confirm_shells:confirmShells,manual_options:manualOptions()});
  async function start(kind){
    await run(()=>api().imaging_dwi_start({kind,experimental_confirmed:experimental,plan:planPayload(),files:{...files,originals},association_confirmed:associationConfirmed}),value=>{setResult({status:"started",job_id:value.job_id});onDwiStarted(value.job_id);setExperimental(false);});
  }
  const generation=useRef(0);
  const request=useRef(false);
  useEffect(()=>{
    generation.current++;
    return ()=>{generation.current++;};
  },[]);
  function reset(){
    setScanRetry(0);setScanDeferred(false);setScanFailed(false);
    setShowAll(false);setRows(null);setPrimary("");setMethod("");setReverse("");setConfirmReverse(false);setConfirmJoint(false);setConfirmShells(false);setExperimental(false);setResult(null);setOriginals([]);setFiles({});setOverrides({});setManual({});setError("");setAssociationConfirmed(false);
  }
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
    return run(()=>api().imaging_dwi_candidates(),value=>{setRows(value.rows);},{isScan:true});
  }
  useEffect(()=>{
    if(!ready||!expanded||dwiComplete||choice==="skip"||busy||pending||scanFailed||(rows!==null&&!scanDeferred))return;
    const timer=window.setTimeout(()=>{if(!request.current)void scan();},scanDeferred?2000:350);
    return ()=>window.clearTimeout(timer);
  },[ready,expanded,dwiComplete,choice,busy,pending,selectionKey,rows,scanRetry,scanDeferred,scanFailed]);
  const selected=rows?.find(row=>row.value===primary);
  const candidates=(rows||[]).filter(row=>!excluded.includes(row.value)&& (row.classification==="diffusion"||(showAll&&row.volumes>1)));
  const visibleRows=(rows||[]).filter(row=>showAll||row.classification==="diffusion"||row.classification==="baseline"||row.classification==="possible_diffusion"||row.manual_reference_possible||row.value===primary||row.value===reverse||originals.includes(row.value));
  const selectable=visibleRows.filter(row=>row.volumes>1&&!excluded.includes(row.value));
  const joint=method==="topup_eddy_joint";
  const reverseRow=rows?.find(row=>row.value===reverse);
  const usesReference=method!==""&&method!=="eddy_only";
  const references=visibleRows.filter(row=>row.value!==primary&&!excluded.includes(row.value));
  function changePrimary(value){
    setPrimary(value);setResult(null);setReverse("");setConfirmReverse(false);setConfirmShells(false);
    setMethod("");setConfirmJoint(false);setManual({});
  }
  async function pick(kind){
    await run(()=>api().imaging_dwi_pick_file(kind),value=>{
      if(value)setFiles(old=>kind==="image"?{image:value}:{...old,[kind]:value});
    });
  }
  const disabled=busy||pending||dwiComplete;
  const sources=choice==="import"?originals:[primary,reverse].filter(Boolean);
  const sourceKey=JSON.stringify(sources);
  const sourceConflict=sources.some(key=>excluded.includes(key));
  const lastSourceKey=useRef(sourceKey);
  useEffect(()=>{if(lastSourceKey.current!==sourceKey){lastSourceKey.current=sourceKey;setAssociationConfirmed(false);setResult(null);setExperimental(false);onSourcesChange(sources);}},[sourceKey]);
  const configurationKey=JSON.stringify([choice,primary,method,reverse,confirmReverse,confirmJoint,shellMode,shellRange,confirmShells,files,originals,overrides,manual]);
  const previousConfiguration=useRef(configurationKey);
  useEffect(()=>{
    if(previousConfiguration.current!==configurationKey){
      previousConfiguration.current=configurationKey;
      setExperimental(false);
      onDwiInvalidated();
    }
  },[configurationKey,dwiComplete]);
  return <section className={styles.dwiForm}>
    <div className={styles.dwiPanelHeading}>
      <button type="button" className={styles.secondaryButton} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?<ChevronDown size={15}/>:<ChevronRight size={15}/>} Group {group.number}</button>
      <span className={styles.dwiOptional}>{dwiComplete?"Complete":group.jobId?(busy?"Processing":"Check Pipeline Log / retry"):result?.status==="configuration_only"||result?.status==="header_and_gradients_validated"?"Validated":"Not configured"}</span>
      <button type="button" className={styles.secondaryButton} disabled={busy||pending||!!group.jobId&&!dwiComplete} onClick={onRemove}>Remove</button>
    </div>
    {!expanded&&group.sources?.length>0&&<div className={styles.dwiGroupSummary}>{group.sources.map(key=>name(key)).join(" · ")}</div>}
    <div hidden={!expanded}>
    {dwiComplete?<div className={styles.dwiFormFooter}><button type="button" className={styles.secondaryButton} disabled={busy} onClick={()=>{reset();onSourcesChange([]);onDwiInvalidated();}}>Reconfigure</button></div>:<div className={styles.dwiGroupContent}>
    <label className={styles.metadataField}><span>Workflow</span><select disabled={disabled} value={choice} onChange={e=>{reset();onSourcesChange([]);onChoiceChange(e.target.value);}}><option value="local">Preprocess on CoCANoT</option><option value="import">Import preprocessed DWI</option></select></label>
    {choice!=="skip"&&<section className={styles.dwiAcquisitions}>
      <div className={styles.dwiPanelHeading}>
        <h4>Available acquisitions{rows!==null?" ("+visibleRows.filter(row=>!excluded.includes(row.value)).length+")":""}</h4>
        <label className={styles.dwiShowAll}><input type="checkbox" checked={showAll} disabled={disabled} onChange={e=>setShowAll(e.target.checked)}/> Show all acquisitions</label>
        <button type="button" className={styles.secondaryButton} disabled={disabled} onClick={scan}><RefreshCw size={13}/> {pending&&rows===null?"Loading…":"Refresh"}</button>
      </div>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead><tr><th>Acquisition</th><th>Type</th><th>Volumes</th><th>b0</th><th>Phase encoding</th><th>Readout (s)</th></tr></thead>
          <tbody>{!visibleRows.length?<tr><td colSpan={6} className={styles.empty}>{rows===null?(scanDeferred?"Waiting for imaging requests…":pending?"Reading acquisition metadata…":"Loading acquisitions…"):"No acquisitions available"}</td></tr>:visibleRows.filter(row=>!excluded.includes(row.value)).map(row=><tr key={row.value} className={(primary===row.value||reverse===row.value)&&choice==="local"?styles.dwiSelectedRow:undefined}>
            <td className={styles.dwiFilename}><strong title={row.value}>{name(row.value)}</strong>{row.issues?.length>0&&<details className={styles.dwiIssues}><summary>{row.issues.length} issue{row.issues.length===1?"":"s"}</summary><ul>{row.issues.map(issue=><li key={issue}>{issue}</li>)}</ul></details>}</td>
            <td>{{diffusion:"DWI",baseline:"b0 reference",possible_diffusion:"Possible DWI",unknown:"Unknown",no_evidence:"No diffusion metadata"}[row.classification]||row.classification}</td>
            <td>{row.volumes??"—"}</td><td>{row.b0_count??"—"}</td><td>{row.phase_encoding??"—"}</td><td title={String(row.readout_time??"")}>{row.readout_time==null?"—":Number(row.readout_time.toPrecision(7)).toString()}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>}
    {choice==="import"&&<section className={styles.dwiForm}>
      <h4>Imported files</h4>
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
      <div className={styles.dwiFormFooter}><button type="button" disabled={disabled||!files.image||!originals.length||sourceConflict} className={styles.ctaButton} onClick={()=>run(()=>api().imaging_dwi_inspect_import({...files,originals}),setResult)}>Validate files</button></div>
    </section>}
    {choice==="local"&&<section className={styles.dwiForm}>
      <h4>Correction configuration</h4>
      <p className={styles.dwiOptional}>Select acquisitions from the same patient and imaging session.</p>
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
        
      </div>
      {method==="topup_eddy"&&reverseRow?.volumes===1&&!reverseRow?.b_values?.length&&!overrides[reverse]?.bval&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmReverse} onChange={e=>{setConfirmReverse(e.target.checked);setResult(null);}}/> Confirm the selected reference is a b0 image (required if b-values are missing).</label>}
      {selected&&method&&<div className={styles.dwiForm}>
        <h4>Acquisition parameters</h4>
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
        <button type="button" className={styles.secondaryButton} aria-expanded={advanced} onClick={()=>setAdvanced(v=>!v)}>{advanced?"Hide":"Show"} advanced settings</button>
        {advanced&&<div className={styles.dwiFields}>
          <label className={styles.metadataField}><span>Shell tolerance (s/mm²)</span><input type="number" min="1" max="250" disabled={disabled||!selected} placeholder="FSL default" value={shellRange} onChange={e=>{setShellRange(e.target.value);setConfirmShells(false);setResult(null);}}/></label>
          {usesReference&&<label className={styles.metadataField}><span>TOPUP configuration</span><select disabled={disabled} value={manual.topup_config||""} onChange={e=>editManual("topup_config",e.target.value)}><option value="">Use dimension-compatible default</option>{["b02b0_1.cnf","b02b0_2.cnf","b02b0_4.cnf"].map(v=><option key={v}>{v}</option>)}</select></label>}
          <label className={styles.metadataField}><span>BET fractional intensity threshold</span><input type="number" min="0" max="1" step="0.01" disabled={disabled||!!manual.mask} value={manual.bet_threshold??""} placeholder="FSL default" onChange={e=>editManual("bet_threshold",e.target.value)}/></label>
          <div className={styles.field}><span>Custom binary brain mask</span><div className={styles.dwiFileInput}><input readOnly aria-label="Custom brain mask" placeholder="Generate with BET" value={manual.mask?name(manual.mask):""}/><button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>run(()=>api().imaging_dwi_pick_file("mask"),value=>{if(value)editManual("mask",value);})}>Browse…</button>{manual.mask&&<button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>editManual("mask","")}>Reset</button>}</div></div>
          <label className={styles.metadataField}><span>CPU threads (within current budget)</span><input type="number" min="1" step="1" disabled={disabled} value={manual.threads??""} placeholder="Current processing budget" onChange={e=>editManual("threads",e.target.value)}/></label>
        </div>}
      </div>}
      {joint&&reverse&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmJoint} onChange={e=>{setConfirmJoint(e.target.checked);setResult(null);}}/> Both acquisitions belong to the same imaging session and are appropriate for joint correction.</label>}
      {selected&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmShells} onChange={e=>{setConfirmShells(e.target.checked);setResult(null);}}/> I have verified the acquisition shells.</label>}
      {result?.status==="configuration_only"&&<div className={styles.infoStrip} role="status"><strong>Configuration validated — {result.volume_count} planned volumes</strong>{result.joint_correction&&<div className={styles.tableWrapper}><table className={styles.table}><thead><tr><th>Source acquisition</th><th>Planned output volumes</th><th>PE row</th></tr></thead><tbody>{result.source_ranges.map(source=><tr key={source.source}><td>{name(source.source)}</td><td>{source.start+1}–{source.stop}</td><td>{source.acquisition_row}</td></tr>)}</tbody></table></div>}<details><summary>Acquisition parameters</summary><pre>{result.acqparams.map(row=>row.join(" ")).join("\n")}</pre><div>{result.index.length} volume indices · shell tolerance {result.shell_range==null?"FSL default":result.shell_range+" s/mm²"}.</div><div>{result.warning}</div></details></div>}
      <div className={styles.dwiFormFooter}><button type="button" className={styles.ctaButton} disabled={disabled||sourceConflict||!method||!selected||!confirmShells||(usesReference&&!reverse)||(joint&&!confirmJoint)} onClick={()=>run(()=>api().imaging_dwi_plan(planPayload()),setResult)}>Validate configuration</button></div>
    </section>}
    {sourceConflict&&<div className={styles.problemBox} role="alert">An acquisition is already assigned to another group.</div>}
    {sources.length>0&&<label className={styles.checkbox}><input type="checkbox" checked={associationConfirmed} disabled={disabled} onChange={e=>setAssociationConfirmed(e.target.checked)}/> I confirm these acquisitions belong to the same patient and imaging session.</label>}
    {((choice==="local"&&result?.status==="configuration_only")||(choice==="import"&&result?.status==="header_and_gradients_validated"))&&<div className={styles.dwiForm}>
      <div className={styles.infoStrip}>Experimental workflow. Use approved test data only; preprocessing and privacy review are required.</div>
      <label className={styles.checkbox}><input type="checkbox" checked={experimental} disabled={disabled} onChange={e=>setExperimental(e.target.checked)}/> I confirm experimental processing.</label>
      <div className={styles.dwiFormFooter}>{choice==="local"&&!scrubReady&&<span className={styles.dwiOptional}>Complete Step 3B first.</span>}<button type="button" className={styles.ctaButton} disabled={disabled||sourceConflict||!associationConfirmed||!experimental||(choice==="local"&&!scrubReady)} onClick={()=>start(choice==="local"?"correction":"import")}>{choice==="local"?"Start preprocessing":"Import and de-identify"}</button></div>
    </div>}
    {group.jobId&&!dwiComplete&&<div className={styles.infoStrip} role="status">See Pipeline Log for processing status.</div>}
    {error&&<div className={styles.problemBox} role="alert">{error}</div>}
    </div>}
    </div>
  </section>;
}

export default function DwiPreprocessing({ready,scrubReady,busy,selectionKey,choice,groups,onChoiceChange,onGroupAdd,onGroupRemove,onGroupUpdate,dwiComplete}) {
  const [expanded,setExpanded]=useState(false);
  return <section className={styles.dwiWorkspace}>
    <div className={styles.dwiPanelHeading}>
      <h3><span className={styles.processStep}>3C</span> DWI preprocessing <span className={styles.dwiOptional}>(optional)</span></h3>
      {ready?<button type="button" className={styles.secondaryButton} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?<ChevronDown size={15}/>:<ChevronRight size={15}/>} {expanded?"Hide":"Show"} DWI preprocessing</button>:<span className={styles.dwiOptional}>Available after Step 3A</span>}
    </div>
    <div hidden={!expanded||!ready} className={styles.dwiGroupContent}>
      <div role="group" aria-label="Preprocessing" className={styles.dwiChoices}>
        <button type="button" disabled={busy} aria-pressed={choice==="skip"} onClick={()=>onChoiceChange("skip")}>Skip preprocessing</button>
        <button type="button" disabled={busy} aria-pressed={choice!=="skip"} onClick={()=>onChoiceChange("local")}>Configure preprocessing</button>
      </div>
      {choice!=="skip"&&<>
        <div className={styles.dwiPanelHeading}><h4>Preprocessing groups ({groups.length})</h4><button type="button" className={styles.secondaryButton} disabled={busy} onClick={()=>onGroupAdd("local")}>+ Add group</button></div>
        <span className={styles.dwiOptional}>Group acquisitions from the same patient and imaging session.</span>
        {groups.map((group,index)=><DwiGroup key={selectionKey+":"+group.id} ready={ready&&expanded} scrubReady={scrubReady} busy={busy} selectionKey={selectionKey} choice={group.choice} group={{...group,number:index+1}} excluded={groups.filter(g=>g.id!==group.id).flatMap(g=>g.sources||[])}
          onDwiStarted={jobId=>onGroupUpdate(group.id,{jobId,complete:false})}
          onDwiInvalidated={()=>onGroupUpdate(group.id,{jobId:"",complete:false})}
          onSourcesChange={sources=>onGroupUpdate(group.id,{sources,jobId:"",complete:false})}
          onChoiceChange={choice=>onGroupUpdate(group.id,{choice,sources:[],jobId:"",complete:false})}
          onRemove={()=>onGroupRemove(group.id)}/>)}
        <div className={styles.dwiPanelHeading}><span className={styles.dwiOptional}>{groups.filter(g=>g.complete).length} of {groups.length} groups complete</span><span className={styles.dwiOptional}>{dwiComplete?"Preprocessing complete":"Complete all groups to unlock Step 3D."}</span></div>
      </>}
    </div>
  </section>;
}
