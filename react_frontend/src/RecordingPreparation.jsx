import { useEffect, useState } from "react";
import styles from "./ElectrophysiologyDashboard.module.css";

const bridge = () => window.pywebview?.api;
const empty = {};
const field = { display: "grid", gap: 5, minWidth: 130 };
const controls = { display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end" };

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

  return <section style={{ border: "1px solid #cbd5e1", borderRadius: 10, padding: 16, marginTop: 16, display: "grid", gap: 12 }}>
    <strong>Recording information and preview</strong>
    <label style={field}>Recording
      <select value={path || ""} onChange={e => setSelected(e.target.value)}>
        {[...new Map(records.map(r => [r.edf_path, r])).values()].map(r =>
          <option key={r.edf_path} value={r.edf_path}>{r.file_name} ({r.source_name})</option>)}
      </select>
    </label>
    {busy && <span role="status">Reading EDF header…</span>}
    {error && <p role="alert">{error}</p>}
    {info?.path === path && <>
      <div style={controls}>
        <span>Duration: {duration.toFixed(2)} s</span>
        <span>Channels: {channels.length}</span>
        <span>Sampling frequencies: {[...new Set(channels.map(c => c.sampling_frequency))].sort((a,b)=>a-b).join(", ")} Hz</span>
        <span>Size: {(info.size_bytes / 1e9).toFixed(2)} GB</span>
      </div>
      <label style={field}>Recording type
        <select disabled={disabled} value={plan.kind || "unspecified"} onChange={e => update({ kind: e.target.value })}>
          <option value="unspecified">Not specified</option><option value="resting">Resting-state</option><option value="stimulated">Stimulated</option>
        </select>
      </label>
      {plan.kind === "stimulated" && <p role="status">Stimulation artifacts may need removal before downsampling.</p>}
      <div style={controls}>
        <label style={field}>Channel
          <select value={channel} onChange={e => setChannel(Number(e.target.value))}>
            {channels.map(c => <option key={c.index} value={c.index}>{c.label} ({c.sampling_frequency} Hz, {c.unit || "unit unspecified"})</option>)}
          </select>
        </label>
        <label style={field}>Preview window
          <select value={windowSize} onChange={e => { setWindowSize(Number(e.target.value)); setStart(s => Math.min(s, Math.max(0,duration-Number(e.target.value)))); }}>
            {[2,5,10,30,60].map(n => <option key={n} value={n}>{n} seconds</option>)}
          </select>
        </label>
        <button className={styles.secondary} onClick={() => setStart(s => Math.max(0,s-windowSize))} disabled={start <= 0}>Previous</button>
        <button className={styles.secondary} onClick={() => setStart(s => Math.min(maxStart,s+windowSize))} disabled={start >= maxStart}>Next</button>
      </div>
      {previewBusy && <span role="status">Reading signal window…</span>}
      {previewError && <p role="alert">{previewError}</p>}
      {signal && points.length > 0 && <svg viewBox="0 0 760 205" width="100%" role="img" aria-label="Selected channel waveform">
        <rect x="65" y="15" width="675" height="150" fill="none" stroke="#94a3b8"/>
        <text x="60" y="25" textAnchor="end" fontSize="10" fill="currentColor">{high.toPrecision(4)}</text>
        <text x="60" y="165" textAnchor="end" fontSize="10" fill="currentColor">{low.toPrecision(4)}</text>
        <polyline points={graph} fill="none" stroke="#3478ae" strokeWidth="1"/>
        <text x="65" y="185" fontSize="11" fill="currentColor">{signal.start_seconds.toFixed(3)} s</text>
        <text x="740" y="185" textAnchor="end" fontSize="11" fill="currentColor">{signal.end_seconds.toFixed(3)} s</text>
        <text x="400" y="200" textAnchor="middle" fontSize="11" fill="currentColor">Time (seconds) · {signal.unit || "unit unspecified"}</text>
      </svg>}
      <label style={field}>Position: {Math.min(start,maxStart).toFixed(2)} s
        <input type="range" min={0} max={maxStart || 0} step={0.1} value={Math.min(start,maxStart)} onChange={e => setStart(Number(e.target.value))}/>
      </label>
      <label><input type="checkbox" disabled={disabled} checked={Boolean(plan.trim)} onChange={e => update({ trim:e.target.checked, start:trimStart, end:trimEnd })}/> Plan a temporal trim</label>
      {plan.trim && <>
        <div style={controls}>
          <label style={field}>Retain from (seconds)<input disabled={disabled} type="number" min="0" step="any" value={trimStart} onChange={e => update({start:e.target.value})}/></label>
          <label style={field}>Retain until (seconds)<input disabled={disabled} type="number" min="0" max={duration} step="any" value={trimEnd} onChange={e => update({end:e.target.value})}/></label>
        </div>
        <p role="status">{valid ? "Retained duration: " + (Number(trimEnd)-Number(trimStart)).toFixed(3) + " s." : "Choose a valid interval within the recording."} Planning only. Original recording remains unchanged. Processing with a trim plan is blocked until derived-recording generation is available.</p>
      </>}
    </>}
    {record && !record.include && <small>This recording is currently excluded from processing.</small>}
  </section>;
}
