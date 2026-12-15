import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleHelp, RefreshCw } from "lucide-react";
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
function DwiHelp({label,children}) {
  const [open,setOpen]=useState(false);
  const id=useId();
  return <span className={styles.dwiHelp}>
    <button type="button" className={styles.dwiHelpButton} aria-label={"About "+label} aria-expanded={open} aria-controls={id}
      onClick={e=>{e.preventDefault();e.stopPropagation();setOpen(v=>!v);}} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setOpen(false);}}}><CircleHelp size={14} aria-hidden="true"/></button>
    {open&&<span className={styles.dwiHelpText} id={id}>{children}</span>}
  </span>;
}
function ShellDistribution({summary,source="Source b-values"}) {
  if(!summary)return <small className={styles.dwiOptional}>B-value distribution unavailable.</small>;
  return <details className={styles.dwiGroupAcquisitions}>
    <summary>{source} · {summary.baseline_count} b0 · {summary.shell_count} estimated weighted group{summary.shell_count===1?"":"s"}</summary>
    <div className={styles.tableWrapper}><table className={styles.table}><thead><tr><th>Estimated group (s/mm²)</th><th>Volumes</th></tr></thead><tbody>
      <tr><td>Baseline (≤ 50)</td><td>{summary.baseline_count}</td></tr>
      {summary.shells.map((shell,i)=><tr key={i}><td>{shell.min===shell.max?shell.min:shell.min+"–"+shell.max}</td><td>{shell.count}</td></tr>)}
    </tbody></table></div>
    <details><summary>Exact b-values ({summary.distinct_count} distinct)</summary><div className={styles.tableWrapper}><table className={styles.table}><thead><tr><th>b-value (s/mm²)</th><th>Volumes</th></tr></thead><tbody>{summary.distribution.map(v=><tr key={v.b}><td>{v.b}</td><td>{v.count}</td></tr>)}</tbody></table></div>{summary.distinct_count>summary.distribution.length&&<small>Showing first {summary.distribution.length} distinct values.</small>}</details>
    <small className={styles.dwiOptional}>Estimated groups are not FSL shell validation.</small>
    {summary.kind==="uncertain"&&<div className={styles.infoStrip}>Uncertain shell structure. Verify the acquisition protocol before processing.</div>}
  </details>;
}
function GroupAcquisitions({sources,rows}) {
  return <details className={styles.dwiGroupAcquisitions}>
    <summary>{sources.length} acquisition{sources.length===1?"":"s"}</summary>
    {sources.length===0?<span className={styles.dwiOptional}>No acquisitions assigned</span>:<ul>{sources.map(key=>{
      const row=rows?.find(item=>item.value===key);
      return <li key={key}><span title={key}>{name(key)}</span>{row&&<small>{[row.volumes!=null?row.volumes+" volumes":null,row.phase_encoding].filter(Boolean).join(" · ")}</small>}</li>;
    })}</ul>}
  </details>;
}
function DwiGroup({scrubReady,busy,choice,group,rows,onDwiStarted,onDwiInvalidated,onChoiceChange,onEditGroups}) {
  const [expanded,setExpanded]=useState(!group.complete);
  const dwiComplete=group.complete;
  const associationConfirmed=group.confirmed===true;
  const [primary,setPrimary]=useState(()=>group.sources.length===1&&rows?.find(r=>r.value===group.sources[0])?.primary_ready?group.sources[0]:"");
  const [method,setMethod]=useState(()=>group.sources.length===1&&rows?.find(r=>r.value===group.sources[0])?.primary_ready?"eddy_only":"");
  const [reverse,setReverse]=useState("");
  const [confirmReverse,setConfirmReverse]=useState(false);
  const [shellRange,setShellRange]=useState("");
  const [shellMode,setShellMode]=useState("auto");
  const [showAll,setShowAll]=useState(false);
  const [confirmShells,setConfirmShells]=useState(false);
  const [shellPreview,setShellPreview]=useState(null);
  const [shellPreviewKey,setShellPreviewKey]=useState("");
  const [files,setFiles]=useState({});
  const [overrides,setOverrides]=useState({});
  const [manual,setManual]=useState({});
  const [advanced,setAdvanced]=useState(false);
  function editOverride(key,field,value){setConfirmShells(false);setOverrides(old=>({...old,[key]:{...old[key],[field]:value}}));setResult(null);onDwiInvalidated();}
  function editManual(field,value){setManual(old=>({...old,[field]:value}));setResult(null);onDwiInvalidated();}
  const selectedOverrides=()=>Object.fromEntries([primary,reverse].filter(Boolean).map(key=>[key,Object.fromEntries(Object.entries(overrides[key]||{}).filter(([,v])=>v!==""&&v!=null).map(([k,v])=>[k,k==="readout_time"?Number(v):v]))]));
  const manualOptions=()=>({...Object.fromEntries(Object.entries(manual).filter(([,v])=>v!==""&&v!=null).map(([k,v])=>[k,["primary_b0","reverse_b0","threads","bet_threshold"].includes(k)?Number(v):v])),acquisitions:selectedOverrides()});
  const originals=group.sources;
  const [confirmJoint,setConfirmJoint]=useState(false);
  const [result,setResult]=useState(null);
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  
  const planPayload=()=>({primary,method,reverse,confirm_reverse:confirmReverse,confirm_joint:confirmJoint,shell_mode:shellMode,shell_range:shellMode==="manual"?Number(shellRange):null,confirm_shells:confirmShells,manual_options:manualOptions()});
  async function start(kind){
    await run(()=>api().imaging_dwi_start({kind,plan:planPayload(),files:{...files,originals},association_confirmed:associationConfirmed}),value=>{setResult({status:"started",job_id:value.job_id});onDwiStarted(value.job_id);});
  }
  const generation=useRef(0);
  const request=useRef(false);
  useEffect(()=>{
    generation.current++;
    return ()=>{generation.current++;};
  },[]);
  async function run(action,commit,{preserveResult=false}={}) {
    if(request.current)return;
    request.current=true;setPending(true);setError("");if(!preserveResult)setResult(null);
    const current=generation.current;
    try{const value=check(await action());if(current===generation.current)commit(value);}
    catch(e){if(current===generation.current)setError(String(e?.message||e));}
    finally{request.current=false;setPending(false);}
  }
  const selected=rows?.find(row=>row.value===primary);
  const selectable=(rows||[]).filter(row=>group.sources.includes(row.value)&&row.volumes>1);
  const joint=method==="topup_eddy_joint";
  const reverseRow=rows?.find(row=>row.value===reverse);
  const usesReference=method!==""&&method!=="eddy_only";
  const references=(rows||[]).filter(row=>group.sources.includes(row.value)&&row.value!==primary);
  function changePrimary(value){
    setPrimary(value);setResult(null);setReverse("");setConfirmReverse(false);setConfirmShells(false);
    setMethod("");setConfirmJoint(false);setManual({});
  }
  async function browse(kind){
    const result=check(await api().imaging_dwi_pick_file(kind));
    return typeof result==="string"?result:result?.path||null;
  }
  async function pick(kind){
    await run(()=>browse(kind),value=>{
      if(value)setFiles(old=>kind==="image"?{image:value}:{...old,[kind]:value});
    },{preserveResult:true});
  }
  const disabled=busy||pending||dwiComplete;
  const sourceConflict=choice==="local"&&(!primary||group.sources.length!==(usesReference?2:1)||!group.sources.includes(primary)||(usesReference&&(!reverse||!group.sources.includes(reverse)||reverse===primary)));
  const numericError=[primary,...(usesReference&&reverse?[reverse]:[])].some(key=>{const v=overrides[key]?.readout_time;return v!=null&&v!==""&&(!Number.isFinite(Number(v))||Number(v)<=0);})|| (manual.threads!=null&&manual.threads!==""&&(!Number.isInteger(Number(manual.threads))||Number(manual.threads)<1)) || (!manual.mask&&manual.bet_threshold!=null&&manual.bet_threshold!==""&&(!Number.isFinite(Number(manual.bet_threshold))||Number(manual.bet_threshold)<=0||Number(manual.bet_threshold)>=1));
  const baselineError=[primary,...(usesReference&&reverse?[reverse]:[])].some((key,i)=>{const v=manual[i?"reverse_b0":"primary_b0"];const row=rows?.find(r=>r.value===key);return v!=null&&v!==""&&(!Number.isInteger(Number(v))||Number(v)<0||Number(v)>=(row?.volumes||0)||(!overrides[key]?.bval&&row?.b0_indices?.length&&!row.b0_indices.includes(Number(v))));});
  const shellKey=JSON.stringify([primary,method,reverse,overrides]);
  const previewCurrent=shellPreviewKey===shellKey&&!!shellPreview;
  const effectiveSummary=previewCurrent?shellPreview.shell_summary:null;
  const effectiveTolerance=shellMode==="auto"?effectiveSummary?.recommended_range:shellMode==="default"?effectiveSummary?.default_range:Number(shellRange);
  const shellBlocked=!effectiveSummary||effectiveTolerance==null||!Number.isInteger(effectiveTolerance)||effectiveTolerance<1||effectiveTolerance>250||effectiveSummary.min_weighted==null||effectiveSummary.min_weighted-effectiveSummary.max_baseline<=effectiveTolerance;
  const needsOverridePreview=[primary,...(usesReference&&reverse?[reverse]:[])].some(key=>overrides[key]?.bval||overrides[key]?.bvec);
  async function previewShells(){const key=shellKey;setShellPreview(null);setConfirmShells(false);await run(()=>api().imaging_dwi_shell_preview(planPayload()),value=>{setShellPreview(value);setShellPreviewKey(key);setConfirmShells(false);});}
  const configurationKey=JSON.stringify([choice,primary,method,reverse,confirmReverse,confirmJoint,shellMode,shellRange,confirmShells,files,originals,overrides,manual]);
  const previousConfiguration=useRef(configurationKey);
  useEffect(()=>{
    if(previousConfiguration.current!==configurationKey){
      previousConfiguration.current=configurationKey;
      
      setResult(null);
      onDwiInvalidated();
    }
  },[configurationKey,dwiComplete]);
  return <section className={styles.dwiForm}>
    <div className={styles.dwiPanelHeading}>
      <button type="button" className={styles.secondaryButton} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?<ChevronDown size={15}/>:<ChevronRight size={15}/>} Group {group.number}</button>
      <span className={styles.dwiOptional}>{dwiComplete?"Complete":group.jobId?(busy?"Processing":"Check Pipeline Log / retry"):result?.status==="configuration_only"||result?.status==="header_and_gradients_validated"?"Validated":"Not configured"}</span>
    </div>
    <GroupAcquisitions sources={group.sources} rows={rows}/>
    <div hidden={!expanded}>
    {dwiComplete?<div className={styles.dwiFormFooter}><button type="button" className={styles.secondaryButton} disabled={busy} onClick={onDwiInvalidated}>Reconfigure</button></div>:<div className={styles.dwiGroupContent}>
    <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>Workflow<DwiHelp label="Workflow">Import uses an already corrected NIfTI and its matching gradients. Local preprocessing runs the installed FSL tools. Neither choice replaces quality review.</DwiHelp></span><select disabled={disabled} value={choice} onChange={e=>onChoiceChange(e.target.value)}><option value="">Select workflow</option><option value="local">Preprocess on CoCANoT</option><option value="import">Import preprocessed DWI</option></select></label>
    {choice==="import"&&<section className={styles.dwiForm}>
      <h4 className={styles.dwiHelpLabel}>Imported files<DwiHelp label="imported files">Select the corrected NIfTI and its corresponding b-values and rotated b-vectors. Matching filenames can locate sidecars, but file validation does not prove scientific equivalence.</DwiHelp></h4>
      {error&&<div className={styles.problemBox} role="alert">{error}</div>}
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
        <div>{result.association?.originals?.length?result.association.originals.length+"  original acquisition(s) assigned; scientific correspondence requires review.":"Original not associated."}</div>
        {result.association?.originals?.length>0&&<div>Combined original volume count: {result.association.original_volume_count}. Volume count {result.association.same_volume_count?"matches":"differs"}; spatial shape {result.association.same_spatial_shape?"matches":"differs"}.</div>}
        <details><summary>Validation limitations</summary><div>{result.limitations.join(" ")}</div></details>
        <ShellDistribution summary={result.shell_summary} source="Imported b-values"/>
      </div>}
      <div className={styles.dwiFormFooter}><button type="button" disabled={disabled||!files.image||!originals.length||sourceConflict} className={styles.ctaButton} onClick={()=>run(()=>api().imaging_dwi_inspect_import({...files,originals}),setResult)}>Validate files</button></div>
    </section>}
    {choice==="local"&&<section className={styles.dwiForm}>
      <h4>Correction configuration</h4>

      <div className={styles.dwiFields}>
        <label className={styles.metadataField}><span>{joint?"First DWI acquisition":"Primary DWI"}</span><select disabled={disabled} value={primary} onChange={e=>changePrimary(e.target.value)}>
          <option value="">Select acquisition</option>{selectable.map(row=><option value={row.value} key={row.value}>{name(row.value)}</option>)}
        </select></label>
        <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>Correction method<DwiHelp label="Correction method">EDDY corrects motion and eddy-current distortion. TOPUP also estimates susceptibility distortion using opposite phase encoding. Joint correction retains both DWI acquisitions without recombining matching volumes.</DwiHelp></span><select disabled={disabled||!selected} value={primary?method:""} onChange={e=>{setMethod(e.target.value);setReverse("");setConfirmJoint(false);setConfirmReverse(false);setConfirmShells(false);setResult(null);}}>
          <option value="">{primary?"Select correction method":"Select primary DWI first"}</option><option value="eddy_only" disabled={group.sources.length!==1}>EDDY only{group.sources.length!==1?" — requires 1 acquisition":""}</option><option value="topup_eddy" disabled={group.sources.length!==2}>TOPUP + EDDY (single acquisition){group.sources.length!==2?" — requires 2 acquisitions":""}</option><option value="topup_eddy_joint" disabled={group.sources.length!==2}>TOPUP + EDDY (joint acquisitions){group.sources.length!==2?" — requires 2 acquisitions":""}</option>
        </select></label>
        {usesReference&&primary&&<label className={styles.metadataField}><span>{joint?"Second DWI acquisition":"Reverse phase-encoded reference"}</span><select disabled={disabled} value={reverse} onChange={e=>{setReverse(e.target.value);setConfirmReverse(false);setConfirmJoint(false);setConfirmShells(false);setResult(null);}}>
          <option value="">Select reference</option>{references.map(ref=><option key={ref.value} value={ref.value}>{name(ref.value)} </option>)}
        </select></label>}
        
      </div>
      {(group.sources.length>2||(method&&sourceConflict))&&<div className={styles.infoStrip}>{group.sources.length>2?"The current FSL engine supports at most two acquisitions per group.":usesReference&&!reverse?"Select the second acquisition or reference.":"This method does not use all group acquisitions."} <button type="button" className={styles.secondaryButton} disabled={busy||pending} onClick={onEditGroups}>Edit groups</button></div>}
      {method==="topup_eddy"&&reverseRow?.volumes===1&&!reverseRow?.b_values?.length&&!overrides[reverse]?.bval&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmReverse} onChange={e=>{setConfirmReverse(e.target.checked);setResult(null);}}/> Confirm the selected reference is a b0 image (required if b-values are missing).</label>}
      {selected&&method&&<div className={styles.dwiForm}>
        <h4>Acquisition parameters</h4>
        {error&&<div className={styles.problemBox} role="alert">{error}</div>}
        {[primary,...(usesReference&&reverse?[reverse]:[])].map((key,i)=>{
          const row=rows.find(item=>item.value===key);
          const values=overrides[key]||{};
          return <div key={key} className={styles.dwiAcquisitionFields}>
            <h4 title={key} className={styles.dwiAcquisitionName}>{name(key)}</h4>
            <div className={styles.dwiFields}>
              <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>Phase encoding<DwiHelp label="phase encoding">The i, j and k axes refer to the NIfTI voxel axes. The minus sign reverses the direction. Use verified metadata. Do not infer the direction from AP or PA filenames alone.</DwiHelp></span>
                <select disabled={disabled} value={values.phase_encoding||""} onChange={e=>editOverride(key,"phase_encoding",e.target.value)}>
                  <option value="">Use source metadata</option>{["i","i-","j","j-","k","k-"].map(v=><option key={v}>{v}</option>)}
                </select><small className={styles.dwiSourceNote}>Source: {row?.phase_encoding||"Not available"}</small></label>
              <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>Total readout time (s)<DwiHelp label="Total readout time (s)">Use TotalReadoutTime from the acquisition metadata, in seconds, not echo time. Change it only using verified acquisition information.</DwiHelp></span><input type="number" min="0" step="any" disabled={disabled} placeholder={row?.readout_time==null?"Missing — enter value":String(row.readout_time)} value={values.readout_time??""} onChange={e=>editOverride(key,"readout_time",e.target.value)}/><small className={styles.dwiSourceNote}>Source: {row?.readout_time==null?"Not available":String(row.readout_time)+" s"}</small></label>
              {["bval","bvec"].map(kind=><div className={styles.field} key={kind}><span className={styles.dwiHelpLabel}>{kind==="bval"?"B-values":"B-vectors"} override<DwiHelp label={kind==="bval"?"B-values":"B-vectors"}>{kind==="bval"?"Use the original diffusion weighting file unless a verified replacement is needed. It must contain one value per volume.":"Use the matching gradient direction file in the image coordinate convention. Do not substitute gradients from another acquisition."}</DwiHelp></span><div className={styles.dwiFileInput}><input readOnly aria-label={kind+" override for "+name(key)} value={values[kind]?name(values[kind]):""} placeholder={row?.has_gradients?"Use source sidecar":"Select verified sidecar if needed"}/><button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>run(()=>browse(kind),value=>{if(value)editOverride(key,kind,value);},{preserveResult:true})}>Browse…</button>{values[kind]&&<button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>editOverride(key,kind,"")}>Reset</button>}</div>{values[kind]&&<small className={styles.dwiSourceNote}>Source: {row?.has_gradients?"Original gradient sidecar":"Not confirmed"}</small>}</div>)}
              <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>Baseline volume index (0-based)<DwiHelp label="Baseline volume index (0-based)">A b0 is a volume with little or no diffusion weighting. The default is the first validated b0. Index 0 is the first volume.</DwiHelp></span><input type="number" min="0" max={Math.max(0,(row?.volumes||1)-1)} step="1" disabled={disabled} placeholder="First validated b0" value={manual[i?"reverse_b0":"primary_b0"]??""} onChange={e=>editManual(i?"reverse_b0":"primary_b0",e.target.value)}/><small className={styles.dwiSourceNote}>Source b0 indices: {row?.b0_indices?.join(", ")||"none reported"}</small>{!values.bval&&manual[i?"reverse_b0":"primary_b0"]!=null&&manual[i?"reverse_b0":"primary_b0"]!==""&&row?.b0_indices?.length>0&&!row.b0_indices.includes(Number(manual[i?"reverse_b0":"primary_b0"]))&&<small role="alert" style={{color:"#a12636"}}>Select a detected b0 index or correct the B-values sidecar.</small>}</label>
            </div>
            {(joint||!previewCurrent||needsOverridePreview)&&<ShellDistribution summary={row?.shell_summary}/>}
          </div>;
        })}
        <button type="button" className={styles.secondaryButton} aria-expanded={advanced} onClick={()=>setAdvanced(v=>!v)}>{advanced?"Hide":"Show"} advanced settings</button>
        {advanced&&<div className={styles.dwiFields}>

          {usesReference&&<label className={styles.metadataField}><span className={styles.dwiHelpLabel}>TOPUP configuration<DwiHelp label="TOPUP configuration">Leave the dimension-compatible default unless your protocol specifies a different FSL configuration.</DwiHelp></span><select disabled={disabled} value={manual.topup_config||""} onChange={e=>editManual("topup_config",e.target.value)}><option value="">Use dimension-compatible default</option>{["b02b0_1.cnf","b02b0_2.cnf","b02b0_4.cnf"].map(v=><option key={v}>{v}</option>)}</select></label>}
          <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>BET fractional intensity threshold<DwiHelp label="BET fractional intensity threshold">Controls brain extraction. Leave blank to use FSL's default. A custom mask takes precedence.</DwiHelp></span><input type="number" min="0" max="1" step="0.01" disabled={disabled||!!manual.mask} value={manual.bet_threshold??""} placeholder="FSL default" onChange={e=>editManual("bet_threshold",e.target.value)}/></label>
          <div className={styles.field}><span className={styles.dwiHelpLabel}>Custom binary brain mask<DwiHelp label="Custom binary brain mask">Optional. Use a binary mask on the same spatial grid as the DWI. Otherwise CoCANoT generates a mask with BET.</DwiHelp></span><div className={styles.dwiFileInput}><input readOnly aria-label="Custom brain mask" placeholder="Generate with BET" value={manual.mask?name(manual.mask):""}/><button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>run(()=>browse("mask"),value=>{if(value)editManual("mask",value);},{preserveResult:true})}>Browse…</button>{manual.mask&&<button type="button" className={styles.secondaryButton} disabled={disabled} onClick={()=>editManual("mask","")}>Reset</button>}</div></div>
          <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>CPU threads (within current budget)<DwiHelp label="CPU threads (within current budget)">Leave blank to use the current resource budget. More threads do not necessarily improve performance and must fit the budget.</DwiHelp></span><input type="number" min="1" step="1" disabled={disabled} value={manual.threads??""} placeholder="Current processing budget" onChange={e=>editManual("threads",e.target.value)}/></label>
        </div>}
      </div>}
      {joint&&reverse&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled} checked={confirmJoint} onChange={e=>{setConfirmJoint(e.target.checked);setResult(null);}}/> Both acquisitions belong to the same imaging session and are appropriate for joint correction.</label>}
      {selected&&method&&<div className={styles.dwiShellSection}>
        {!previewCurrent&&needsOverridePreview&&<small className={styles.dwiOptional}>Replacement gradients selected. Refresh the effective distribution before confirming shells.</small>}
        <div className={styles.dwiPanelHeading}><h4>Shell review</h4><button type="button" className={styles.secondaryButton} disabled={disabled||sourceConflict||numericError} onClick={previewShells}>{previewCurrent?"Refresh b-values":"Review b-values"}</button></div>
        {previewCurrent&&<>
          <ShellDistribution summary={effectiveSummary} source="Effective b-values for EDDY"/>
          <div className={styles.dwiFields}>
            <label className={styles.metadataField}><span className={styles.dwiHelpLabel}>Shell tolerance<DwiHelp label="Shell tolerance">Controls the b-value variation EDDY accepts within a shell. Suggested tolerance uses observed b-value spread and separation. It does not establish the acquisition protocol. The native default leaves FSL in control. Use a custom tolerance only for a verified protocol. B-values are never changed.</DwiHelp></span><select disabled={disabled} value={shellMode} onChange={e=>{setShellMode(e.target.value);setConfirmShells(false);setResult(null);}}><option value="auto" disabled={effectiveSummary.recommended_range==null}>Suggested tolerance{effectiveSummary.recommended_range==null?" — unavailable":""}</option><option value="default">Native FSL default (50)</option><option value="manual">Custom tolerance</option></select></label>
            {shellMode==="manual"?<label className={styles.metadataField}><span>Tolerance (s/mm²)</span><input type="number" min="1" max="250" step="1" disabled={disabled} value={shellRange} onChange={e=>{setShellRange(e.target.value);setConfirmShells(false);setResult(null);}}/></label>:<div className={styles.metadataField}><span>Effective tolerance (s/mm²)</span><output className={styles.dwiReadOnlyValue}>{effectiveTolerance??"No safe suggestion"}</output></div>}
          </div>
          {effectiveSummary.recommended_range==null?<div className={styles.infoStrip}>Shell structure is uncertain. An imaging scientist should review the protocol before selecting a custom tolerance or FSL default.</div>:effectiveSummary.recommended_range>effectiveSummary.default_range?<div className={styles.infoStrip}>Observed b-value spread exceeds the FSL default. Confirm tolerance against the acquisition protocol.</div>:null}
          {shellBlocked&&<small role="alert" style={{color:"#a12636"}}>Choose a valid tolerance that separates baseline and weighted volumes.</small>}
        </>}
        {!previewCurrent&&!needsOverridePreview&&selected.shell_summary?.kind==="uncertain"&&<div className={styles.infoStrip}>Source b-values have uncertain shell structure. Review the exact distribution and acquisition protocol.</div>}
      </div>}
      {numericError&&<div className={styles.problemBox} role="alert">Check numeric overrides: readout time must be positive, CPU threads a positive whole number, and BET threshold between 0 and 1 (exclusive).</div>}
      {selected&&<label className={styles.checkbox}><input type="checkbox" disabled={disabled||!previewCurrent||shellBlocked} checked={confirmShells&&previewCurrent&&!shellBlocked} onChange={e=>{setConfirmShells(e.target.checked);setResult(null);}}/> I confirm the shells and tolerance against the acquisition protocol.</label>}
      {result?.status==="configuration_only"&&<div className={styles.infoStrip} role="status"><strong>Configuration validated — {result.volume_count} planned volumes</strong>{result.joint_correction&&<div className={styles.tableWrapper}><table className={styles.table}><thead><tr><th>Source acquisition</th><th>Planned output volumes</th><th>PE row</th></tr></thead><tbody>{result.source_ranges.map(source=><tr key={source.source}><td>{name(source.source)}</td><td>{source.start+1}–{source.stop}</td><td>{source.acquisition_row}</td></tr>)}</tbody></table></div>}<details><summary>Acquisition parameters</summary><pre>{result.acqparams.map(row=>row.join(" ")).join("\n")}</pre><div>{result.index.length} volume indices · shell tolerance {result.shell_range==null?"FSL default":result.shell_range+" s/mm²"}.</div><div>{result.warning}</div></details></div>}
      <div className={styles.dwiFormFooter}>{!disabled&&(!method||!selected||sourceConflict||numericError||baselineError||!previewCurrent||shellBlocked||!confirmShells||(joint&&!confirmJoint))&&<span className={styles.dwiOptional}>{!selected||!method?"Select acquisition and correction method.":sourceConflict?"Select the required acquisition roles.":numericError||baselineError?"Correct the highlighted parameters.":!previewCurrent?"Review effective b-values.":shellBlocked?"Choose a valid shell tolerance.":!confirmShells?"Confirm the shell review.":"Confirm joint correction."}</span>}<button type="button" className={styles.ctaButton} disabled={disabled||sourceConflict||numericError||baselineError||!method||!selected||!previewCurrent||shellBlocked||!confirmShells||(usesReference&&!reverse)||(joint&&!confirmJoint)} onClick={()=>run(()=>api().imaging_dwi_plan(planPayload()),setResult)}>Validate configuration</button></div>
    </section>}

    {((choice==="local"&&result?.status==="configuration_only")||(choice==="import"&&result?.status==="header_and_gradients_validated"))&&<div className={styles.dwiForm}>
      <div className={styles.dwiFormFooter}>{choice==="local"&&!scrubReady&&<span className={styles.dwiOptional}>Complete Step 3B first.</span>}<button type="button" className={styles.ctaButton} disabled={disabled||sourceConflict||numericError||baselineError||!associationConfirmed||(choice==="local"&&(!previewCurrent||shellBlocked||!confirmShells))||(choice==="local"&&!scrubReady)} onClick={()=>start(choice==="local"?"correction":"import")}>{choice==="local"?"Start preprocessing":"Import and de-identify"}</button></div>
    </div>}
    {group.jobId&&!dwiComplete&&<div className={styles.infoStrip} role="status">See Pipeline Log for processing status.</div>}
    {error&&choice!=="import"&&!(selected&&method)&&<div className={styles.problemBox} role="alert">{error}</div>}
    </div>}
    </div>
  </section>;
}

export default function DwiPreprocessing({ready,scrubReady,busy,selectionKey,choice,groups,onChoiceChange,onGroupAdd,onGroupRemove,onGroupUpdate,dwiComplete}) {
  const [expanded,setExpanded]=useState(false);
  const [rows,setRows]=useState(null);
  const [showAll,setShowAll]=useState(false);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [editing,setEditing]=useState(true);
  const generation=useRef(0);
  useEffect(()=>{generation.current++;setRows(null);setEditing(true);setError("");setLoading(false);},[selectionKey,ready]);
  async function scan(){
    const current=generation.current;setLoading(true);setError("");
    try{const data=check(await api().imaging_dwi_candidates());if(current===generation.current)setRows(data.rows);}
    catch(e){if(current===generation.current)setError(String(e?.message||e));}
    finally{if(current===generation.current)setLoading(false);}
  }
  useEffect(()=>{if(ready&&expanded&&choice!=="skip"&&!busy&&rows===null&&!loading&&!error)void scan();},[ready,expanded,choice,busy,rows,loading,error]);
  const visible=(rows||[]).filter(row=>showAll||["diffusion","baseline","possible_diffusion"].includes(row.classification)||row.manual_reference_possible||groups.some(g=>g.sources.includes(row.value)));
  const canConfirm=groups.length>0&&groups.every(g=>g.sources.length&&g.confirmed&&g.sources.every(key=>rows?.some(row=>row.value===key)))&&new Set(groups.flatMap(g=>g.sources)).size===groups.flatMap(g=>g.sources).length;
  function assign(key,id){
    groups.forEach(g=>{const next=g.id===id?[...new Set([...g.sources,key])]:g.sources.filter(v=>v!==key);if(JSON.stringify(next)!==JSON.stringify(g.sources))onGroupUpdate(g.id,{sources:next,confirmed:false,complete:false,jobId:"",choice:"",revision:(g.revision||0)+1});});
  }
  return <section className={styles.dwiWorkspace}>
    <div className={styles.dwiPanelHeading}><h3><span className={styles.processStep}>3C</span> DWI preprocessing <span className={styles.dwiOptional}>(optional)</span></h3>
    {ready?<button type="button" className={styles.secondaryButton} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?<ChevronDown size={15}/>:<ChevronRight size={15}/>} {expanded?"Hide":"Show"} DWI preprocessing</button>:<span className={styles.dwiOptional}>Available after Step 3A</span>}</div>
    <div hidden={!expanded||!ready} className={styles.dwiGroupContent}>
      <div className={styles.dwiChoices}><button type="button" disabled={busy} aria-pressed={choice==="skip"} onClick={()=>onChoiceChange("skip")}>Skip preprocessing</button><button type="button" disabled={busy} aria-pressed={choice!=="skip"} onClick={()=>onChoiceChange("local")}>Configure preprocessing</button></div>
      {choice!=="skip"&&<>
        <div className={styles.dwiPanelHeading}><h4 className={styles.dwiHelpLabel}>1. Acquisition groups<DwiHelp label="acquisition groups">Group only acquisitions from the same verified patient and imaging session. Opposite phase encoding or matching filenames alone cannot establish identity. Leave unrelated images unassigned.</DwiHelp></h4>{!editing&&<button type="button" className={styles.secondaryButton} disabled={busy} onClick={()=>setEditing(true)}>Edit groups</button>}</div>
        {editing?<div className={styles.dwiGroupContent}>
          <span className={styles.dwiOptional}>Assign acquisitions from the same patient and imaging session to a group.</span>
          <div className={styles.dwiPanelHeading}><button type="button" className={styles.secondaryButton} disabled={busy||loading} onClick={()=>onGroupAdd("")}>+ Add group</button><label className={styles.dwiShowAll}><input type="checkbox" checked={showAll} onChange={e=>setShowAll(e.target.checked)}/> Show all acquisitions</label><button type="button" className={styles.secondaryButton} disabled={busy||loading} onClick={scan}><RefreshCw size={13}/> Refresh</button></div>
          <div className={styles.tableWrapper}><table className={styles.table}><thead><tr><th>Acquisition</th><th>Volumes</th><th>Phase encoding</th><th>Readout (s)</th><th>Group</th></tr></thead><tbody>
          {visible.map(row=><tr key={row.value}><td title={row.value}>{name(row.value)}</td><td>{row.volumes??"—"}</td><td>{row.phase_encoding??"—"}</td><td>{row.readout_time??"—"}</td><td><select aria-label={"Group for "+name(row.value)} disabled={busy||loading||groups.some(g=>g.sources.includes(row.value)&&g.jobId)} value={groups.find(g=>g.sources.includes(row.value))?.id||""} onChange={e=>assign(row.value,e.target.value)}><option value="">Unassigned</option>{groups.map((g,i)=><option key={g.id} value={g.id} disabled={!!g.jobId}>Group {i+1}</option>)}</select></td></tr>)}
          {!visible.length&&<tr><td colSpan={5}>{loading?"Loading acquisitions…":"No acquisitions available"}</td></tr>}</tbody></table></div>
          {groups.map((g,i)=><div className={styles.dwiForm} key={g.id}><div className={styles.dwiPanelHeading}><strong>Group {i+1}</strong><button type="button" className={styles.secondaryButton} disabled={busy||!!g.jobId} onClick={()=>onGroupRemove(g.id)}>Remove</button></div><GroupAcquisitions sources={g.sources} rows={rows}/><label className={styles.checkbox}><input type="checkbox" disabled={busy||!g.sources.length||!!g.jobId} checked={!!g.confirmed} onChange={e=>onGroupUpdate(g.id,{confirmed:e.target.checked})}/> Same patient and imaging session confirmed</label></div>)}
          {error&&<div className={styles.problemBox}>{error}</div>}
          <div className={styles.dwiFormFooter}><button type="button" className={styles.ctaButton} disabled={busy||loading||!canConfirm} onClick={()=>setEditing(false)}>Confirm groups</button></div>
        </div>:<div className={styles.dwiGroupContent}>{groups.map((g,i)=><div key={g.id} className={styles.dwiGroupSummary}><strong>Group {i+1}</strong><GroupAcquisitions sources={g.sources} rows={rows}/></div>)}</div>}
        <div hidden={editing} className={styles.dwiGroupContent}><h4>2. Preprocessing</h4>
        {groups.filter(g=>g.confirmed).map((group)=><DwiGroup key={selectionKey+":"+group.id+":"+(group.revision||0)+":"+group.choice} rows={rows} onEditGroups={()=>setEditing(true)} scrubReady={scrubReady} busy={busy||editing} choice={group.choice} group={{...group,number:groups.indexOf(group)+1}} onDwiStarted={jobId=>onGroupUpdate(group.id,{jobId,complete:false})} onDwiInvalidated={()=>onGroupUpdate(group.id,{jobId:"",complete:false})} onChoiceChange={choice=>onGroupUpdate(group.id,{choice,jobId:"",complete:false})}/>)}
        <span className={styles.dwiOptional}>{groups.filter(g=>g.complete).length} of {groups.length} groups complete{dwiComplete?"":" · Step 3D locked"}</span></div>
      </>}
    </div>
  </section>;
}
