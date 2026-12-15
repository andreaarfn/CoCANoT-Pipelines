import styles from "./ImagingDashboard.module.css";
export function ImagingStageProgress({progress,state="running"}) {
  if(state!=="running"&&state!=="complete")return null;
  const complete=state==="complete";
  const known=complete||Number.isFinite(progress?.done)&&Number.isFinite(progress?.total)&&progress.total>0;
  const percent=complete?100:known?Math.min(99,Math.floor(100*progress.done/progress.total)):null;
  const elapsed=progress?.elapsed_seconds;
  return <div className={styles.stageProgress}><div className={styles.stageProgressText}><span>{complete?"Complete":progress?.phase|| (known?`${progress.done} of ${progress.total} ${progress.unit} checked`:"Processing")}</span><span>{known?`${percent}%`:elapsed!=null?`${Math.floor(elapsed/60)}m ${elapsed%60}s`:""}</span></div><div className={styles.stageProgressTrack} role="progressbar" aria-label="Processing progress" aria-valuenow={known?percent:undefined} aria-valuemin={0} aria-valuemax={100}><div className={known?styles.stageProgressFill:styles.stageProgressUnknown} style={known?{width:`${percent}%`}:undefined}/></div></div>;
}
