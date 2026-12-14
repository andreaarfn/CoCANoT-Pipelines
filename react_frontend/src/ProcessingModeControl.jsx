import { useEffect, useState } from "react";
import { CircleHelp } from "lucide-react";
import "./ProcessingModeControl.css";

export default function ProcessingModeControl({ resources }) {
  const [mode, setMode] = useState(null);
  const [pending, setPending] = useState(false);
  const [help, setHelp] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!pending && resources?.processing_mode) setMode(resources.processing_mode);
  }, [resources?.processing_mode, pending]);
  async function choose(next) {
    if (pending || next === mode) return;
    setPending(true);
    setError("");
    try {
      const result = await window.pywebview.api.set_processing_mode(next);
      if (result?.mode !== next) throw new Error("Preference was not saved.");
      setMode(next);
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setPending(false);
    }
  }
  return <div className="cocanot-mode">
    <div className="cocanot-mode-heading"><strong>Processing mode</strong>
      <button type="button" className="cocanot-mode-help" aria-label="About processing modes" aria-expanded={help} onClick={()=>setHelp(v=>!v)}><CircleHelp size={15}/></button>
    </div>
    <div className="cocanot-mode-options" role="group" aria-label="Processing mode">
      {["eco","balanced","performance"].map(value=><button type="button" key={value} aria-pressed={mode===value} disabled={pending || !mode} onClick={()=>choose(value)}>{value[0].toUpperCase()+value.slice(1)}</button>)}
    </div>
    {help && <small>Eco: 25%, Balanced: 50%, Performance: 80% of available physical cores, rounded down with at least one thread. Actual allocations depend on the operation. Applies to new jobs; memory safeguards remain unchanged.</small>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
