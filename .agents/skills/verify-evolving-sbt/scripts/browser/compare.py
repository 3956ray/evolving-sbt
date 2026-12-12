#!/usr/bin/env python3
"""Summarize paired F09 runs. Read measured browser actions and mined receipts after shutdown."""
import argparse
import hashlib
import json
import math
from pathlib import Path
from statistics import median


def load_run(folder):
    result = json.loads((folder / "result.json").read_text())
    raw = (folder / "browser-actions.json").read_bytes()
    if not (result["passed"] and result["serverStopped"] and result["scratchRemoved"]
            and hashlib.sha256(raw).hexdigest() == result["sha256"]["browser-actions.json"]):
        raise ValueError(f"Incomplete browser evidence in {folder}")
    actions = json.loads(raw)
    return result, actions


def summary(values):
    values = sorted(values)
    return {"count": len(values), "median": round(median(values), 3),
            "p95": round(values[math.ceil(0.95 * len(values)) - 1], 3)}


def summarize(folders):
    samples = {}
    profiles = []
    versions = set()
    source_builds = set()
    runtime_builds = set()
    for folder in folders:
        result, actions = load_run(folder)
        versions.add((actions["browser"], *[result["tools"][t] for t in ("forge", "anvil", "node")]))
        source_builds.add(tuple(sorted((key, value) for key, value in result["sourceSha256"].items()
                                      if key.endswith((".mjs", ".circom", ".sol", ".json", ".py", ".html")))))
        runtime_builds.add(tuple(sorted(actions.get("runtimeHashes", {}).items())))
        shape = []
        for proof in actions["proving"]:
            group = "pageFirst" if proof["pageFirst"] else "samePageRepeat"
            shape.append((group, proof["entrance"], proof["viewport"]["width"]))
            samples.setdefault(group + ".clickToProofMs", []).append(proof["clickToProofMs"])
            samples.setdefault(group + ".walletReportedMs", []).append(proof["reportedMs"])
            for stage, duration in proof.get("stages", {}).items():
                if isinstance(duration, (int, float)) and not isinstance(duration, bool):
                    samples.setdefault(group + "." + stage, []).append(duration)
        accepted = [s for s in actions["submissions"] if s["reason"] == "PrivateAdmitted"]
        if len(accepted) != 1 or int(accepted[0]["receipt"]["status"], 16) != 1:
            raise ValueError(f"Expected one mined successful redemption in {folder}")
        for name in ("clickToReceiptMs", "proveClickToReceiptMs"):
            samples.setdefault("accepted." + name, []).append(accepted[0][name])
        for name, ms in accepted[0].get("relay", {}).items():
            samples.setdefault("accepted." + name, []).append(ms)
        samples.setdefault("accepted.gasUsed", []).append(int(accepted[0]["receipt"]["gasUsed"], 16))
        profiles.append(shape)
    if len(versions) != 1:
        raise ValueError("Runs use different Chromium, Forge, Anvil or Node versions")
    if len(source_builds) != 1 or len(runtime_builds) != 1:
        raise ValueError("Runs within one comparison group differ in source or runtime bytecode")
    return sorted(profiles), versions.pop(), {key: summary(values) for key, values in samples.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", nargs="+", type=Path, required=True)
    parser.add_argument("--after", nargs="+", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    before_shape, before_versions, before = summarize(args.before)
    after_shape, after_versions, after = summarize(args.after)
    if before_shape != after_shape or before_versions != after_versions:
        raise ValueError("Use corresponding scenarios, counts, viewports and tool versions")
    differences = {}
    for key in sorted(before.keys() & after.keys()):
        if before[key]["median"] > 0:
            differences[key] = round(100 * (1 - after[key]["median"] / before[key]["median"]), 2)
    data = {"beforeEvidence": list(map(str, args.before)), "afterEvidence": list(map(str, args.after)),
            "toolVersions": dict(zip(["chromium", "forge", "anvil", "node"], before_versions)),
            "method": "Unweighted checkout median; p95 is nearest rank. Unit is milliseconds except gasUsed. Each accepted receipt comes from a fresh F09 chain. Same-page repeats generate fresh randomized proofs for the same valid challenge.",
            "before": before, "after": after, "medianReductionPercent": differences}
    rendered = json.dumps(data, indent=2) + "\n"
    if args.output:
        with args.output.open("x") as file:
            file.write(rendered)
    else:
        print(rendered, end="")


if __name__ == "__main__":
    main()
