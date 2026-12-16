"""Local EDF preprocessing. Continuous EDF only; no implicit channel removal."""
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile

VERSION = 2


def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def signature_from_digest(source_hash, plan):
    return hashlib.sha256(json.dumps({"version": VERSION, "source": source_hash,
                                     "plan": plan}, sort_keys=True).encode()).hexdigest()


def signature(path, plan):
    return signature_from_digest(digest(path), plan)


def verified_output(output, key):
    """An output is reusable only when its manifest and exact bytes agree."""
    output = Path(output)
    manifest = output.with_suffix(".preprocessing.json")
    try:
        if not output.is_file() or not manifest.is_file():
            return False
        saved = json.loads(manifest.read_text(encoding="utf-8"))
        return (isinstance(saved, dict) and saved.get("signature") == key
                and output.stat().st_size > 0
                and saved.get("output_sha256") == digest(output))
    except (OSError, ValueError, TypeError):
        return False


def canonical_plan(reader, plan):
    """Normalize execution settings, excluding disabled controls."""
    result = enforce_operations(reader, plan)
    indices, rates, target, notch, start, end = normalize_plan(reader, result)
    result.update(channels=indices, target=target, notch=notch)
    if result.get("crop"):
        result.update(start=start, end=end)
    return result


def coreg_table(path):
    import csv
    if Path(path).suffix.lower() == ".csv":
        with open(path, encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.reader(stream))
    else:
        from openpyxl import load_workbook
        book = load_workbook(path, read_only=True, data_only=True)
        try:
            rows = [[str(v) if v is not None else "" for v in row]
                    for row in book.active.values]
        finally:
            book.close()
    if not rows or not rows[0]:
        raise ValueError("The spreadsheet has no header row.")
    headers = [str(v).strip() for v in rows[0]]
    if len(set(headers)) != len(headers) or any(not v for v in headers):
        raise ValueError("Column names must be unique and nonempty.")
    if len(rows) > 10001:
        raise ValueError("Use a coregistration table with at most 10,000 rows.")
    aliases = {"channel": ["channel", "channel name", "electrode", "contact", "label"],
               "region": ["region", "brain region", "anatomical label", "anatomy"],
               "x": ["x"], "y": ["y"], "z": ["z"], "space": ["space", "coordinate space"]}
    normalized = {h.lower().replace("_", " "): h for h in headers}
    mapping = {key: next((normalized[a] for a in names if a in normalized), "")
               for key, names in aliases.items()}
    return {"headers": headers, "rows": [dict(zip(headers, row)) for row in rows[1:] if any(row)],
            "mapping": mapping}


def screen(path):
    import numpy as np
    import pyedflib
    results = []
    with pyedflib.EdfReader(str(path)) as reader:
        for i, total in enumerate(reader.getNSamples()):
            rate = reader.getSampleFrequency(i)
            n = min(int(total), max(1, int(rate * 10)), 100000)
            issues, variances = [], []
            if n <= 0:
                issues.append("No samples")
            else:
                for start in sorted({0, max(0, (int(total)-n)//2), max(0,int(total)-n)}):
                    x = np.asarray(reader.readSignal(i, start=start, n=n, digital=True))
                    if x.size != n or not np.isfinite(x).all():
                        issues.append("Missing or invalid samples")
                    if x.size:
                        variances.append(float(np.var(x.astype(float))))
                        if np.ptp(x.astype(float)) == 0:
                            issues.append("Flat sampled window")
                        if np.mean((x == reader.getDigitalMinimum(i)) | (x == reader.getDigitalMaximum(i))) > .01:
                            issues.append("Possible clipping in sampled window")
            results.append({"index": i, "issues": sorted(set(issues)), "variance": max(variances, default=0)})
    # Compare variance only within channels with matching units and sample rates
    # in a future calibrated quality model; digital variance alone is not comparable.
    return results


def enforce_operations(reader, plan):
    """Canonicalize explicit user choices; never apply hidden stale settings."""
    enabled = plan.get("enabled")
    supported = {"coreg", "anatomy", "quality", "channels", "rate", "notch", "downsample"}
    if not isinstance(enabled, list) or any(not isinstance(x, str) or x not in supported for x in enabled):
        raise ValueError("Select supported preprocessing operations explicitly.")
    selected = set(enabled)
    if "anatomy" in selected and "coreg" not in selected:
        raise ValueError("Anatomical mapping requires coregistration.")
    if "downsample" in selected and "rate" not in selected:
        raise ValueError("Downsampling requires a target sampling frequency.")
    if "downsample" in selected and plan.get("target") is None:
        raise ValueError("Select a target sampling frequency.")
    if "notch" in selected and plan.get("notch") is None:
        raise ValueError("Enter a notch frequency.")
    out = {
        "enabled": sorted(selected),
        "channels": plan.get("channels") if "channels" in selected else list(range(reader.signals_in_file)),
        "target": plan.get("target") if "downsample" in selected else None,
        "notch": plan.get("notch") if "notch" in selected else None,
        "kind": plan.get("kind", "unspecified"),
    }
    if plan.get("crop") is True:
        if "start" not in plan or "end" not in plan:
            raise ValueError("Set the crop start and end times.")
        out.update(crop=True, start=plan["start"], end=plan["end"])
    if "coreg" in selected:
        mapping = plan.get("coregistration")
        if not isinstance(mapping, dict) or not mapping.get("channel"):
            raise ValueError("Import a coregistration spreadsheet and map the channel column.")
        out["coregistration"] = mapping
    if "quality" in selected:
        if not isinstance(plan.get("quality"), list) or {x.get("index") for x in plan["quality"] if isinstance(x, dict)} != set(range(reader.signals_in_file)):
            raise ValueError("Run the channel quality check before preprocessing.")
        out["quality"] = plan["quality"]
    return out


def normalize_plan(reader, plan):
    plan = enforce_operations(reader, plan)
    indices = plan.get("channels")
    if not isinstance(indices, list) or not indices or any(type(i) is not int or i < 0 or i >= reader.signals_in_file for i in indices):
        raise ValueError("Select at least one valid channel.")
    if len(set(indices)) != len(indices):
        raise ValueError("Duplicate channel selection.")
    rates = [float(reader.getSampleFrequency(i)) for i in indices]
    if any(not math.isfinite(r) or r <= 0 or not r.is_integer() for r in rates):
        raise ValueError("Initial preprocessing supports integer sampling frequencies only.")
    target = plan.get("target")
    if target is not None:
        target = float(target)
        if not math.isfinite(target) or target <= 0 or not target.is_integer() or any(r % target for r in rates):
            raise ValueError("Target rate must be a positive integer divisor of every selected channel rate.")
        if any(target < r for r in rates) and plan.get("kind") != "resting":
            raise ValueError("Downsampling currently requires a confirmed resting-state recording.")
    notch = plan.get("notch")
    if notch is not None:
        notch = float(notch)
        if not math.isfinite(notch) or notch <= 1 or any(notch + 1 >= r/2 for r in rates):
            raise ValueError("Notch frequency must be below each selected channel's Nyquist frequency.")
    start, end = float(plan.get("start", 0)), float(plan.get("end", reader.file_duration))
    if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end > reader.file_duration or end <= start:
        raise ValueError("Invalid crop interval.")
    # Whole-second boundaries avoid implicit EDF padding or shifted channel timing.
    if not start.is_integer() or not end.is_integer():
        raise ValueError("Initial EDF preprocessing requires whole-second crop boundaries and duration.")
    for i, rate in zip(indices, rates):
        if int(end * rate) > int(reader.getNSamples()[i]):
            raise ValueError("Selected channels do not cover the requested interval.")
    return indices, [int(r) for r in rates], int(target) if target else None, notch, int(start), int(end)


def generate(source, output, plan):
    import numpy as np
    import pyedflib
    from scipy.signal import firwin, fftconvolve
    from ImagingPipeline.resource_manager import require_disk, require_memory, MIB
    source, output = Path(source), Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    key = signature(source, plan)
    manifest = output.with_suffix(".preprocessing.json")
    if verified_output(output, key):
        print("Skipped: verified identical preprocessed recording.", flush=True)
        return
    if output.exists() or manifest.exists():
        raise ValueError("Existing preprocessing output is incomplete or differs; choose a new output.")
    # EDF+D has discontinuous timing that this continuous reader cannot preserve.
    with source.open("rb") as stream:
        header = stream.read(256)
    if b"EDF+D" in header[192:236]:
        raise ValueError("Discontinuous EDF is not supported by initial preprocessing.")
    with pyedflib.EdfReader(str(source)) as reader:
        indices, rates, target, notch, start, end = normalize_plan(reader, plan)
        out_rates = [target or r for r in rates]
        require_disk(output.parent, 2 * (end-start) * sum(out_rates) + 2*MIB)
        require_memory(256*MIB + 32*sum(rates))
        filters = []
        for rate, out_rate in zip(rates, out_rates):
            kernel = np.array([1.0])
            if out_rate < rate:
                taps = 20*(rate//out_rate)+1
                if taps > 20001:
                    raise ValueError("Downsampling ratio exceeds the supported filter size.")
                kernel = firwin(taps, .8*out_rate/2, fs=rate, window=("kaiser", 8.0))
            if notch is not None:
                taps = int(math.ceil(4*rate)) | 1
                if taps > 20001:
                    raise ValueError("Notch filter exceeds the supported filter size.")
                kernel = np.convolve(kernel, firwin(taps, [notch-1, notch+1], pass_zero="bandstop", fs=rate))
            filters.append(kernel)
        signal_headers = []
        for i, rate, kernel in zip(indices, out_rates, filters):
            h = reader.getSignalHeader(i)
            h["sample_frequency"] = rate
            h.pop("sample_rate", None)
            # Preserve the original range for untouched signals; expand for FIR overshoot.
            if len(kernel) > 1:
                bound = max(abs(h["physical_min"]), abs(h["physical_max"])) * float(np.sum(np.abs(kernel)))
                h["physical_min"], h["physical_max"] = -bound, bound
            signal_headers.append(h)
        fd, temp = tempfile.mkstemp(suffix=".edf", dir=output.parent)
        os.close(fd)
        try:
            writer = pyedflib.EdfWriter(temp, len(indices), file_type=pyedflib.FILETYPE_EDFPLUS)
            try:
                writer.setDatarecordDuration(1.0)
                writer.setSignalHeaders(signal_headers)
                source_header = reader.getHeader()
                from datetime import timedelta
                source_header["startdate"] += timedelta(seconds=start)
                writer.setHeader(source_header)
                for sec in range(start, end):
                    blocks = []
                    for i, rate, out_rate, kernel in zip(indices, rates, out_rates, filters):
                        half = len(kernel)//2
                        a, b = sec*rate, (sec+1)*rate
                        left, right = max(start*rate,a-half), min(end*rate,b+half)
                        x = np.asarray(reader.readSignal(i, start=left, n=right-left), dtype=float)
                        if len(x) != right-left or not np.isfinite(x).all():
                            raise ValueError("Unreadable or invalid samples in selected interval.")
                        if half:
                            x = np.pad(x, (left-(a-half), (b+half)-right), mode="edge")
                            x = fftconvolve(x,kernel,mode="valid")
                        blocks.append(x[::rate//out_rate])
                    if writer.blockWritePhysicalSamples(np.concatenate(blocks)) < 0:
                        raise RuntimeError("EDF record write failed.")
                    if (sec-start) % 60 == 0:
                        print(f"Preprocessing: {sec-start}/{end-start} seconds", flush=True)
                for onset, length, label in zip(*reader.readAnnotations()):
                    onset, length = float(onset), max(0,float(length))
                    if start <= onset < end:
                        writer.writeAnnotation(onset-start, min(length,end-onset), str(label))
            finally:
                writer.close()
            with pyedflib.EdfReader(temp) as check:
                if check.signals_in_file != len(indices) or abs(check.file_duration-(end-start)) > 1e-6 or list(check.getSampleFrequencies()) != out_rates:
                    raise ValueError("Preprocessed EDF verification failed.")
            if signature(source, plan) != key:
                raise ValueError("Source changed during preprocessing.")
            payload = {"signature": key, "output_sha256": digest(temp), "plan": plan,
                       "source_interval_seconds": [start,end], "version": VERSION}
            os.replace(temp, output)
            tmp = manifest.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, indent=2))
            os.replace(tmp, manifest)
            print("Success: preprocessed EDF verified.", flush=True)
        finally:
            Path(temp).unlink(missing_ok=True)


if __name__ == "__main__":
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    job = json.loads(Path(sys.argv[1]).read_text())
    for row in job:
        current = signature(row["source"], row["plan"])
        if current != row.get("signature", current):
            raise ValueError("Source changed after preprocessing was configured.")
        if verified_output(row["output"], current) or (
            row.get("legacy_signature") and verified_output(row["output"], row["legacy_signature"])
        ):
            print("Skipped: verified identical preprocessed recording.", flush=True)
            continue
        generate(row["source"], row["output"], row["plan"])
