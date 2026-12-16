"""Read-only EDF inspection for Step 1. Never preload an entire recording."""
from pathlib import Path
import math

MAX_WINDOW_SECONDS = 60
MAX_SAMPLES = 1_000_000
MAX_POINTS = 1600


def inspect_recording(path):
    import pyedflib
    path = Path(path)
    reader = pyedflib.EdfReader(str(path))
    try:
        return {
            "duration_seconds": float(reader.file_duration),
            "size_bytes": path.stat().st_size,
            "channels": [
                {"index": i, "label": str(label),
                 "sampling_frequency": float(reader.getSampleFrequency(i)),
                 "unit": str(reader.getPhysicalDimension(i)),
                 "samples": int(count)}
                for i, (label, count) in enumerate(zip(reader.getSignalLabels(), reader.getNSamples()))
            ],
        }
    finally:
        reader.close()


def preview_recording(path, channel_index=0, start_seconds=0, window_seconds=10):
    import numpy as np
    import pyedflib
    start_seconds, window_seconds = float(start_seconds), float(window_seconds)
    if not math.isfinite(start_seconds) or not math.isfinite(window_seconds) or window_seconds <= 0:
        raise ValueError("Choose a valid preview interval.")
    reader = pyedflib.EdfReader(str(path))
    try:
        index = int(channel_index)
        if index < 0 or index >= reader.signals_in_file:
            raise ValueError("Select an available channel.")
        rate = float(reader.getSampleFrequency(index))
        total = int(reader.getNSamples()[index])
        if not math.isfinite(rate) or rate <= 0 or total <= 0:
            raise ValueError("This channel has no readable samples.")
        start = min(total - 1, max(0, int(min(max(0, start_seconds), total / rate) * rate)))
        count = min(total - start, MAX_SAMPLES,
                    max(1, int(min(window_seconds, MAX_WINDOW_SECONDS) * rate)))
        values = np.asarray(reader.readSignal(index, start=start, n=count), dtype=float)
        if not values.size:
            raise ValueError("No samples in the selected interval.")
        # Keep both extrema in each display bin instead of hiding short spikes.
        stride = max(1, math.ceil(values.size / (MAX_POINTS // 2)))
        points = []
        for offset in range(0, values.size, stride):
            chunk = values[offset:offset + stride]
            finite = np.flatnonzero(np.isfinite(chunk))
            if not finite.size:
                continue
            lo = int(finite[np.argmin(chunk[finite])])
            hi = int(finite[np.argmax(chunk[finite])])
            for j in sorted({lo, hi}):
                points.append([(start + offset + j) / rate, float(chunk[j])])
        return {"points": points, "start_seconds": start / rate,
                "end_seconds": (start + values.size) / rate,
                "unit": str(reader.getPhysicalDimension(index))}
    finally:
        reader.close()
