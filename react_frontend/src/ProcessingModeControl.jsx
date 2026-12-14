import { useEffect, useState, useSyncExternalStore } from "react";
import { CircleHelp } from "lucide-react";
import "./ProcessingModeControl.css";

// One preference store for all mounted workflow panels. Only one save is
// in flight; repeated clicks coalesce into the latest desired preference.
let snapshot = { mode: null, budgets: null, saving: false, error: "" };
let confirmed = null;
let desired = null;
let saving = false;
const listeners = new Set();
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
const getSnapshot = () => snapshot;
function publish(next) {
  snapshot = {...snapshot, ...next};
  listeners.forEach(listener=>listener());
}
function hydrate(resources) {
  const mode = resources?.processing_mode;
  if (!snapshot.budgets && resources?.mode_budgets) publish({budgets:resources.mode_budgets});
  // Hardware polls may have started before a preference save. Once initialized,
  // never let an older resource snapshot undo a user's selection.
  if (confirmed !== null || saving || !["eco","balanced","performance"].includes(mode)) return;
  confirmed = desired = mode;
  publish({mode});
}
async function flush() {
  if (saving) return;
  saving = true;
  publish({saving:true});
  try {
    while (desired !== confirmed) {
      const next = desired;
      const result = await window.pywebview.api.set_processing_mode(next);
      if (result?.mode !== next) throw new Error("Preference was not saved.");
      confirmed = next;
      if (result.mode_budgets) publish({budgets:result.mode_budgets});
    }
    publish({mode:confirmed,error:""});
  } catch (e) {
    // Keep the last successfully acknowledged preference on a failed save.
    desired = confirmed;
    publish({mode:confirmed,error:String(e?.message || e)});
  } finally {
    saving = false;
    publish({saving:false});
  }
}
function choose(next) {
  if (next === desired) return;
  desired = next;
  publish({mode:next,error:""});
  void flush();
}
export function useProcessingBudget(resources) {
  const state = useSyncExternalStore(subscribe,getSnapshot,getSnapshot);
  const mode = state.mode || resources?.processing_mode;
  const budgets = state.budgets || resources?.mode_budgets;
  const authoritative = budgets?.[mode];
  if (Number.isInteger(authoritative) && authoritative > 0) return authoritative;
  const cores = Number(resources?.physical_cores);
  const ratio = {eco:25,balanced:50,performance:80}[mode];
  if (Number.isFinite(cores) && cores >= 1 && ratio != null) {
    return Math.max(1,Math.min(Math.max(1,cores-1),Math.floor(cores*ratio/100)));
  }
  return "—";
}
export default function ProcessingModeControl({ resources }) {
  const {mode,budgets,saving,error} = useSyncExternalStore(subscribe,getSnapshot,getSnapshot);
  const [help,setHelp] = useState(false);
  useEffect(()=>hydrate(resources),[resources]);
  return <div className="cocanot-mode">
    <div className="cocanot-mode-heading"><strong>Processing mode</strong>
      <button type="button" className="cocanot-mode-help" aria-label="About processing modes" aria-expanded={help} onClick={()=>setHelp(v=>!v)}><CircleHelp size={15}/></button>
      {saving && <small role="status">Saving…</small>}
    </div>
    <div className="cocanot-mode-options" role="group" aria-label="Processing mode">
      {["eco","balanced","performance"].map(value=><button type="button" key={value} aria-pressed={mode===value} disabled={!mode} onClick={()=>choose(value)}>{value[0].toUpperCase()+value.slice(1)}{Number.isInteger(budgets?.[value]) ? ` · ${budgets[value]}` : ""}</button>)}
    </div>
    {help && <small>Eco: 25%, Balanced: 50%, Performance: 80% of available physical cores, rounded down with at least one thread. Actual allocations depend on the operation. Numbers on the buttons are the intended thread budgets. Small CPUs may have identical budgets in different modes. Applies to new jobs after saving; memory safeguards remain unchanged.</small>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
