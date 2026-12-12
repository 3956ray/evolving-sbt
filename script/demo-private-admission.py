"""Drive the v0.3 private dual-entrance consumer on a new local Anvil node."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import secrets
import socket
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "demo/v03"
CACHE = DEMO / ".local"
TOOLS = DEMO / "node_modules/.bin"
LOCAL_CHAIN = runpy.run_path(str(ROOT / "script/admission-gas.py"))["local_chain"]


def checksum(file):
    with file.open("rb") as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
        return digest.hexdigest()


def generate_parameters():
    """Cache a development-only ceremony; publish completed artifacts atomically."""
    CACHE.mkdir(exist_ok=True)
    with (CACHE / "admission-setup.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        lockfile = DEMO / "package-lock.json"
        fingerprint = hashlib.sha256((DEMO / "package.json").read_bytes() + lockfile.read_bytes()).hexdigest()
        stamp = DEMO / "node_modules/.demo-install"
        if not stamp.is_file() or stamp.read_text() != fingerprint:
            subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=DEMO, check=True)
            stamp.write_text(fingerprint)
        ceremony = CACHE / "dev-ceremony-15"
        ceremony.mkdir(exist_ok=True)
        ready = ceremony / "ready.ptau"
        cli = TOOLS / "snarkjs"

        def snark(folder, *args):
            subprocess.run([cli, *args], cwd=folder, check=True)

        if not ready.is_file():
            with tempfile.TemporaryDirectory(dir=ceremony) as folder:
                snark(folder, "powersoftau", "new", "bn128", "15", "start.ptau")
                snark(folder, "powersoftau", "contribute", "start.ptau", "entropy.ptau", "-e=" + secrets.token_hex(48))
                snark(folder, "powersoftau", "prepare", "phase2", "entropy.ptau", "ready.ptau")
                (Path(folder) / "ready.ptau").replace(ready)
        identity = fingerprint + checksum(ready)
        bundles = []
        for name in ("HolderBind", "PrivateAdmission"):
            key = hashlib.sha256((identity + name + checksum(DEMO / (name + ".circom")) + "--O2-v1").encode()).hexdigest()
            bundle = CACHE / key
            if not bundle.is_dir():
                with tempfile.TemporaryDirectory(dir=CACHE) as scratch:
                    dest = Path(scratch) / "bundle"
                    dest.mkdir()
                    subprocess.run([TOOLS / "circom2", name + ".circom", "-l", "node_modules", "--O2",
                                    "--r1cs", "--wasm", "-o", dest], cwd=DEMO, check=True)
                    snark(dest, "groth16", "setup", name + ".r1cs", ready, "initial.zkey")
                    snark(dest, "zkey", "contribute", "initial.zkey", "dev.zkey", "-e=" + secrets.token_hex(48))
                    snark(dest, "zkey", "export", "solidityverifier", "dev.zkey", "Verifier.sol")
                    (dest / "initial.zkey").unlink()
                    dest.rename(bundle)
            bundles.append(bundle)
        return bundles


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, help="new directory to retain public receipts and manifest")
    parser.add_argument("--native-verifier", type=Path, help="Optional locally built gnark admission verifier")
    args = parser.parse_args()
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    evidence = (args.evidence or ROOT.parent / "verification-evidence" / (timestamp + "-private-admission")).resolve()
    evidence.mkdir(parents=True, exist_ok=False)
    print("Evidence:", evidence, flush=True)
    start = time.monotonic()
    report = {"passed": False}
    url = None
    scratch = None
    try:
        bind, admission = generate_parameters()
        with (evidence / "circuit-vectors.log").open("w") as vector_log:
            subprocess.run(["node", "circuit-vectors.mjs", str(admission)], cwd=DEMO, stdout=vector_log,
                           stderr=subprocess.STDOUT, check=True)
        report["setupSeconds"] = round(time.monotonic() - start, 3)
        report["parameters"] = {name: checksum(bundle / "dev.zkey") for name, bundle in
                                (("HolderBind", bind), ("PrivateAdmission", admission))}
        with tempfile.TemporaryDirectory() as scratch:
            artifacts = Path(scratch) / "out"
            env = dict(os.environ, FOUNDRY_OUT=str(artifacts), FOUNDRY_CACHE_PATH=scratch + "/cache")
            subprocess.run(["forge", "build", "--skip", "test", "script"], env=env, cwd=ROOT, check=True)
            with LOCAL_CHAIN(steps_tracing=True) as url:
                command = ["node", "admission-scenario.mjs", url, str(artifacts),
                           str(bind), str(admission), str(evidence)]
                with (evidence / "actions.log").open("w") as log, subprocess.Popen(
                    command, cwd=DEMO, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
                ) as driver:
                    for line in driver.stdout:
                        log.write(line)
                        print(line, end="", flush=True)
                    if driver.wait():
                        raise RuntimeError("Admission scenario failed; see " + str(log.name))
                subprocess.run(["node", "benchmark-receipts.mjs", url, str(artifacts), str(evidence)],
                               cwd=DEMO, check=True)
                subprocess.run(["node", "profile-verifier.mjs", url, str(admission), str(evidence),
                                *([str(args.native_verifier.resolve())] if args.native_verifier else [])],
                               cwd=DEMO, check=True)
        report.update(json.loads((evidence / "scenario.json").read_text()))
        report["passed"] = True
    finally:
        report["localChainStopped"] = False
        if url:
            with socket.socket() as probe:
                probe.settimeout(1)
                report["localChainStopped"] = probe.connect_ex(("127.0.0.1", urlsplit(url).port)) != 0
        report["scratchRemoved"] = scratch is not None and not Path(scratch).exists()
        report["elapsedSeconds"] = round(time.monotonic() - start, 3)
        report["commit"] = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        report["gitStatus"] = subprocess.check_output(["git", "status", "--short"], cwd=ROOT, text=True)
        report["submodules"] = subprocess.check_output(["git", "submodule", "status"], cwd=ROOT, text=True).splitlines()
        report["tools"] = {tool: subprocess.check_output([tool, "--version"], text=True).splitlines()[0]
                           for tool in ("node", "forge", "anvil")}
        sources = sorted((ROOT / "src").rglob("*.sol")) + [Path(__file__), ROOT / "script/admission-gas.py",
            DEMO / "admission-scenario.mjs", DEMO / "admission-wallet.mjs", DEMO / "PrivateAdmission.circom",
            DEMO / "admission-fixture.mjs", DEMO / "admission-witness.mjs", DEMO / "benchmark-receipts.mjs",
            DEMO / "redemption-profile.mjs", DEMO / "profile-verifier.mjs", DEMO / "admission-verifier.mjs",
            DEMO / "HolderBind.circom", DEMO / "circuit-vectors.mjs", DEMO / "circuit-vector-fixture.mjs",
            DEMO / "package-lock.json", DEMO / "native-verifier/main.go", DEMO / "native-verifier/go.mod",
            DEMO / "native-verifier/go.sum"]
        report["sourceSha256"] = {str(p.relative_to(ROOT)): checksum(p) for p in sources if p.is_file()}
        report["evidenceSha256"] = {p.name: checksum(p) for p in sorted(evidence.iterdir()) if p.is_file()}
        report["passed"] &= report["localChainStopped"] and report["scratchRemoved"]
        (evidence / "result.json").write_text(json.dumps(report, indent=2) + "\n")
    if not report["passed"]:
        raise RuntimeError("Acceptance or cleanup did not complete")
    print("PASS: private admission; public receipts and post-cleanup results:", evidence)


if __name__ == "__main__":
    main()
