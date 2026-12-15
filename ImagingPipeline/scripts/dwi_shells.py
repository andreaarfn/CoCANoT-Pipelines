"""Conservative b-value clustering for a local EDDY configuration preview.

This is a heuristic, not FSL's shell detector or proof of a scanner protocol.
Never round, relabel or reorder acquired b-values. Keep EDDY's own checks.
"""
import math
import numpy as np

DEFAULT_RANGE = 50
MAX_AUTO_RANGE = 150
MAX_MANUAL_RANGE = 250
B0_MAX = 50.0


def describe_shells(values):
    values = np.asarray(values, dtype=float)
    if values.ndim != 1 or not values.size or not np.isfinite(values).all() or np.any(values < 0):
        raise ValueError("Invalid b-values for shell screening.")
    baseline = values[values <= B0_MAX]
    weighted = np.sort(values[values > B0_MAX])
    unique, counts = np.unique(values, return_counts=True)
    groups = []
    if weighted.size:
        # Adjacent differences alone do not prove one shell. A chained,
        # broad spread is flagged rather than automatically widened.
        groups = np.split(weighted, np.flatnonzero(np.diff(weighted) > DEFAULT_RANGE) + 1)
    shells = [{"min": float(g[0]), "max": float(g[-1]),
               "center": float(np.median(g)), "count": int(g.size)} for g in groups]
    span = max((g["max"] - g["min"] for g in shells), default=0)
    # FSL's comparisons can be strict at the boundary; round the
    # suggested tolerance strictly above the observed span, not the data.
    candidate = max(DEFAULT_RANGE, (math.floor(span / 10) + 1) * 10)
    max_baseline = float(np.max(baseline)) if baseline.size else 0.0
    min_weighted = float(weighted[0]) if weighted.size else None
    gaps = [right["min"] - left["max"] for left, right in zip(shells, shells[1:])]
    reason = ""
    if not shells:
        kind = "baseline_only"
    elif (candidate > MAX_AUTO_RANGE or len(shells) > 6 or
          any(gap <= candidate for gap in gaps) or
          min_weighted - max_baseline <= candidate):
        kind = "uncertain"
        reason = "The b-values do not form clearly separated compact groups at a safe automatic tolerance. Check the acquisition protocol before choosing a manual range."
    else:
        kind = "single_shell" if len(shells) == 1 else "multi_shell"
        if candidate > DEFAULT_RANGE:
            reason = f"Observed within-group spread is {span:g} s/mm². A range of {candidate} allows a small margin without rounding b-values; confirm the intended shells."
        else:
            reason = "Detected groups fit the default EDDY range. Confirm the protocol; EDDY still performs its own shell checks."
    suggested = candidate if kind in ("single_shell", "multi_shell") else None
    # Bound UI payload for acquisitions with many distinct b-values.
    distribution = [{"b": float(v), "count": int(n)} for v, n in zip(unique[:100], counts[:100])]
    return {"kind": kind, "shells": shells[:100], "shell_count": len(shells),
            "distribution": distribution, "distinct_count": int(unique.size),
            "baseline_count": int(baseline.size), "weighted_count": int(weighted.size),
            "recommended_range": suggested, "default_range": DEFAULT_RANGE,
            "max_manual_range": MAX_MANUAL_RANGE, "min_weighted": min_weighted,
            "max_baseline": max_baseline, "reason": reason}


def resolve_shell_range(summary, mode="auto", manual=None, confirmed=False):
    """Validate user intent independently in bridge and correction worker."""
    if mode == "default":
        minimum = summary["min_weighted"]
        if minimum is None or minimum - summary["max_baseline"] <= DEFAULT_RANGE:
            raise ValueError("Default shell tolerance risks combining baseline and weighted volumes.")
        return None  # Omit --b_range; use installed FSL default.
    if mode == "auto":
        selected = summary["recommended_range"]
        if selected is None:
            raise ValueError("No safe automatic shell range. Review the protocol and choose a manual tolerance, or skip correction.")
    elif mode == "manual":
        if isinstance(manual, bool) or not isinstance(manual, int) or not 1 <= manual <= MAX_MANUAL_RANGE:
            raise ValueError(f"Shell tolerance must be a whole number from 1 to {MAX_MANUAL_RANGE} s/mm².")
        selected = manual
    else:
        raise ValueError("Choose recommended or manual shell tolerance.")
    minimum = summary["min_weighted"]
    if minimum is None or minimum - summary["max_baseline"] <= selected:
        raise ValueError("This tolerance risks combining baseline and low-b diffusion-weighted volumes. Choose a smaller range.")
    if (mode == "manual" or selected != DEFAULT_RANGE) and confirmed is not True:
        raise ValueError("Confirm the intended acquisition shells before using a custom shell tolerance.")
    return selected
