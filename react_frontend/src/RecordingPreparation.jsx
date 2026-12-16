import { useEffect, useState } from "react";
import { Activity, AlertTriangle, ChevronLeft, ChevronRight, Info, Scissors } from "lucide-react";
import styles from "./ElectrophysiologyDashboard.module.css";

const bridge = () => window.pywebview?.api;
const empty = {};

export default function RecordingPreparation({ records, plans, onPlansChange, disabled }) {
  const [selected, setSelected] = useState("");
  const path = records.some(r => r.edf_path === selected) ? selected : records[0]?.edf_path;
  const record = records.find(r => r.edf_path === path);
  const plan = plans[path] || empty;
  const [info, setInfo] = useState(null);
  const [signal, setSignal] = useState(null);
  const [channel, setChannel] = useState(0);
  const [start, setStart] = useState(0);
  const [windowSize, setWindowSize] = useState(10);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setInfo(null); setSignal(null); setChannel(0); setStart(0); setError("");
    if (!path) return;
    setBusy(true);
    Promise.resolve().then(() => bridge().ephys_inspect_source(path)).then(result => {
      if (active) setInfo({ ...result, path });
    }).catch(err => {
      if (active) setError(err?.message || String(err));
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [path]);

  const duration = info?.path === path ? info.duration_seconds : 0;
  const channels = info?.path === path ? info.channels : [];
  const maxStart = Math.max(0, duration - windowSize);

  useEffect(() => {
    let active = true;
    setSignal(null); setPreviewError("");
    if (!path || info?.path !== path || !info.channels.length) return;
    setPreviewBusy(true);
    const timer = setTimeout(() => {
      Promise.resolve().then(() => bridge().ephys_preview_source(path, channel, Math.min(start, maxStart), windowSize))
        .then(result => { if (active) setSignal(result); })
        .catch(err => { if (active) setPreviewError(err?.message || String(err)); })
        .finally(() => { if (active) setPreviewBusy(false); });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [path, info, channel, start, maxStart, windowSize]);

  function update(patch) {
    onPlansChange(old => ({ ...old, [path]: { ...old[path], ...patch } }));
  }
  const trimStart = plan.start ?? "0";
  const trimEnd = plan.end ?? String(duration);
  const valid = trimStart !== "" && trimEnd !== "" && Number.isFinite(Number(trimStart)) &&
    Number.isFinite(Number(trimEnd)) && Number(trimStart) >= 0 && Number(trimEnd) > Number(trimStart) && Number(trimEnd) <= duration;
  const points = signal?.points || [];
  let low = Infinity, high = -Infinity;
  for (const [, value] of points) { low = Math.min(low, value); high = Math.max(high, value); }
  const range = high - low || 1;
  const graph = points.map(([time, value]) => {
    const x = 65 + 675 * (time - signal.start_seconds) / Math.max(1e-9, signal.end_seconds - signal.start_seconds);
    const y = high === low ? 90 : 15 + 150 * (high - value) / range;
    return x + "," + y;
  }).join(" ");

  return (
    <section className={`${styles.card} ${styles.recordingPreparation}`}>
      <div>
        <h2 className={styles.recordingHeading}><Activity size={19} /> Recording information and preview</h2>
      </div>
      <div className={styles.recordingSelectionGroup}>
      <label className={styles.recordingField}>Recording
        <select value={path || ""} onChange={e => setSelected(e.target.value)}>
          {[...new Map(records.map(r => [r.edf_path, r])).values()].map(r =>
            <option key={r.edf_path} value={r.edf_path}>{r.file_name} ({r.source_name})</option>)}
        </select>
      </label>
      {record && !record.include && <div className={styles.recordingNotice}><Info size={16}/> This recording is excluded from processing.</div>}
      {busy && <div className={styles.recordingNotice} role="status">Reading EDF header…</div>}
      {error && <div className={styles.errorBox} role="alert">{error}</div>}
      </div>
      {info?.path === path && <>
        <div className={styles.recordingSummary}>
          <div><span>Duration</span><strong>{duration.toFixed(2)} s</strong></div>
          <div><span>Channels</span><strong>{channels.length}</strong></div>
          <div><span>Sampling frequencies</span><strong>{[...new Set(channels.map(c => c.sampling_frequency))].sort((a,b)=>a-b).join(", ")} Hz</strong></div>
          <div><span>File size</span><strong>{(info.size_bytes / 1e9).toFixed(2)} GB</strong></div>
        </div>
        <div className={styles.recordingSelectionGroup}>
        <label className={styles.recordingField}>Recording type
          <select disabled={disabled} value={plan.kind || "unspecified"} onChange={e => update({ kind: e.target.value })}>
            <option value="unspecified">Not specified</option>
            <option value="resting">Resting-state</option>
            <option value="stimulated">Stimulated</option>
          </select>
        </label>
        {plan.kind === "stimulated" && <div className={`${styles.recordingNotice} ${styles.recordingNoticeWarning}`} role="status"><AlertTriangle size={16}/> Stimulation artifacts may need removal before downsampling.</div>}
        </div>
        <div className={styles.recordingSubsection}>
          <h3>EDF signal preview</h3>
          <div className={styles.recordingFieldGrid}>
            <label className={styles.recordingField}>Channel
              <select value={channel} onChange={e => setChannel(Number(e.target.value))}>
                {channels.map(c => <option key={c.index} value={c.index}>{c.label} ({c.sampling_frequency} Hz, {c.unit || "unit unspecified"})</option>)}
              </select>
            </label>
            <label className={styles.recordingField}>Time window
              <select value={windowSize} onChange={e => { setWindowSize(Number(e.target.value)); setStart(s => Math.min(s, Math.max(0,duration-Number(e.target.value)))); }}>
                {[2,5,10,30,60].map(n => <option key={n} value={n}>{n} seconds</option>)}
              </select>
            </label>
          </div>
          <div className={styles.recordingNav}>
            <button type="button" className={styles.secondary} onClick={() => setStart(s => Math.max(0,s-windowSize))} disabled={start <= 0}><ChevronLeft size={15}/> Previous</button>
            <button type="button" className={styles.secondary} onClick={() => setStart(s => Math.min(maxStart,s+windowSize))} disabled={start >= maxStart}>Next <ChevronRight size={15}/></button>
          </div>
          <div className={styles.recordingPlot} aria-busy={previewBusy}>
            {previewBusy && <p className={styles.recordingMessage} role="status">Loading recording signals…</p>}
            {previewError && <div className={styles.errorBox} role="alert">{previewError}</div>}
            {!previewBusy && !previewError && !points.length && <p className={styles.recordingMessage}>No signal samples available in this window.</p>}
            {signal && points.length > 0 && <svg viewBox="0 0 760 205" role="img" aria-label="Selected channel waveform">
              <rect x="65" y="15" width="675" height="150" rx="4" className={styles.recordingPlotFrame}/>
              {[0,1,2,3,4].map(i => <line key={i} x1="65" x2="740" y1={15+i*37.5} y2={15+i*37.5} className={styles.recordingPlotGrid}/>)}
              <text x="60" y="25" textAnchor="end" fontSize="10" fill="currentColor">{high.toPrecision(4)}</text>
              <text x="60" y="165" textAnchor="end" fontSize="10" fill="currentColor">{low.toPrecision(4)}</text>
              <polyline points={graph} className={styles.recordingTrace}/>
              <text x="65" y="185" fontSize="11" fill="currentColor">{signal.start_seconds.toFixed(3)} s</text>
              <text x="740" y="185" textAnchor="end" fontSize="11" fill="currentColor">{signal.end_seconds.toFixed(3)} s</text>
              <text x="400" y="200" textAnchor="middle" fontSize="11" fill="currentColor">Time (seconds) · {signal.unit || "unit unspecified"}</text>
            </svg>}
          </div>
          <div className={`${styles.ephysPreviewWindowSlider} ${styles.recordingSlider}`}>
            <label htmlFor="ephys-step1-start-slider">Viewing window start: {Math.min(start,maxStart).toFixed(2)} sec</label>
            <input id="ephys-step1-start-slider" type="range" min={0} max={maxStart || 0} step={0.1} value={Math.min(start,maxStart)} onChange={e => setStart(Number(e.target.value))}/>
            <div className={styles.ephysPreviewSliderLabels}><span>0 sec</span><span>{maxStart.toFixed(1)} sec</span></div>
          </div>
        </div>
        <div className={styles.recordingSubsection}>
          <div className={styles.recordingNav}>
            <button type="button" className={styles.secondary} disabled={disabled || Boolean(plan.trim)} onClick={() => update({ trim:true, start:trimStart, end:trimEnd })}><Scissors size={15}/> Crop Recording</button>
            {plan.trim && <button type="button" className={styles.secondary} disabled={disabled} onClick={() => update({ trim:false, start:"0", end:String(duration) })}>Clear crop</button>}
          </div>
          {plan.trim && <div className={styles.recordingTrimPanel}>
            <div className={styles.recordingFieldGrid}>
              <label className={styles.recordingField}>Start time (seconds)<input disabled={disabled} type="number" min="0" step="any" value={trimStart} onChange={e => update({start:e.target.value})}/></label>
              <label className={styles.recordingField}>End time (seconds)<input disabled={disabled} type="number" min="0" max={duration} step="any" value={trimEnd} onChange={e => update({end:e.target.value})}/></label>
            </div>
            {valid ? <div className={styles.recordingRetainedDuration} role="status"><span>Retained duration</span><strong>{(Number(trimEnd)-Number(trimStart)).toFixed(3)} s</strong></div> : <div className={styles.errorBox} role="alert">Choose a valid interval within the recording.</div>}
            <div className={`${styles.recordingNotice} ${styles.recordingNoticeWarning}`}><AlertTriangle size={16}/> The original file will not be affected. Trimming is not yet available during processing.</div>
          </div>}
        </div>
      </>}
    </section>
  );
}
