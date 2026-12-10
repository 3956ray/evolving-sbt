"""Compare matched local presentations from V03_BENCHMARK=1 result.json files."""
import argparse
import json
from pathlib import Path
from statistics import median


def load_runs(paths):
    runs = [json.loads(path.read_text()) for path in paths]
    for run in runs:
        if not run.get("verifyCallMs") or not run["localChainStopped"] or not run["buildRemoved"]:
            raise ValueError("Expected a completed V03_BENCHMARK=1 run")
    return runs


def medians(runs, label):
    rows = [next(row for row in run["measurements"] if row["label"] == label) for run in runs]
    # Each run has the same number of warmed eth_call samples. Give each run equal weight.
    return {
        "proveMs": median(row["proveMs"] for row in rows),
        "verifyCallMs": median(median(run["verifyCallMs"][label]) for run in runs),
        "receiptMs": median(row["receiptMs"] for row in rows),
        "transactionGas": median(int(row["transactionGas"]) for row in rows),
    }


def compare(before, after):
    runs = before + after
    labels = [row["label"] for row in before[0]["measurements"]]
    for run in runs:
        if [row["label"] for row in run["measurements"]] != labels:
            raise ValueError("Scenario labels and order must match")
        if run["toolVersions"] != before[0]["toolVersions"] or run["profile"] != before[0]["profile"]:
            raise ValueError("Compare runs with the same tools and qualification profile")

    stats = {}
    for label in labels:
        old = medians(before, label)
        new = medians(after, label)
        stats[label] = {
            key: {"before": old[key], "after": new[key], "reductionPercent": round(100 * (1 - new[key] / old[key]), 2)}
            for key in old
        }
    setup = {}
    for name, group in (("before", before), ("after", after)):
        setup[name] = {
            key: median(int(run["setupGas"][key]) for run in group) for key in ("gate", "verifier")
        }
        setup[name]["twoBindings"] = median(sum(map(int, run["setupGas"]["bindings"])) for run in group)
    return {"runsPerVersion": len(before), "scenarios": stats, "setupGas": setup}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, nargs="+", required=True)
    parser.add_argument("--after", type=Path, nargs="+", required=True)
    args = parser.parse_args()
    if len(args.before) != len(args.after):
        parser.error("Use equal numbers of runs on both versions")
    print(json.dumps(compare(load_runs(args.before), load_runs(args.after)), indent=2))
