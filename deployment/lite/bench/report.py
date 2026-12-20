"""Summarises docker stats samples written by bench.sh: mean and peak
memory per container for each phase, and the stack total."""

import re
import sys
from collections import defaultdict

UNITS = {"B": 1 / 1048576, "KiB": 1 / 1024, "MiB": 1, "GiB": 1024}


def to_mb(text: str) -> float:
    match = re.match(r"([\d.]+)\s*([KMG]?i?B)", text.strip())
    return float(match.group(1)) * UNITS[match.group(2)] if match else 0.0


samples: dict[tuple[str, str], list[float]] = defaultdict(list)
totals: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
limits: dict[str, float] = {}
for line in open(sys.argv[1]):
    parts = line.rstrip("\n").split("\t")
    if len(parts) != 3:
        continue
    phase, name, usage = parts
    used, _, limit = usage.partition("/")
    name = re.sub(r"^lite-bench-\w+-", "", name)
    samples[(phase, name)].append(to_mb(used))
    limits[name] = to_mb(limit)

names = sorted({name for _, name in samples})
phases = ["idle", "load", "after"]
print(f"\n{'container':<14}{'limit':>8}" + "".join(f"{p + ' mean':>12}{p + ' peak':>12}" for p in phases))
stack = {p: [0.0, 0.0] for p in phases}
for name in names:
    row = f"{name:<14}{limits.get(name, 0):>7.0f}M"
    for phase in phases:
        values = samples.get((phase, name), [])
        mean = sum(values) / len(values) if values else 0
        peak = max(values) if values else 0
        stack[phase][0] += mean
        stack[phase][1] += peak
        row += f"{mean:>11.0f}M{peak:>11.0f}M"
    print(row)
print(f"{'total':<14}{sum(limits.get(n, 0) for n in names):>7.0f}M" + "".join(f"{stack[p][0]:>11.0f}M{stack[p][1]:>11.0f}M" for p in phases))
print("(peak total is the sum of each container's own peak)")
