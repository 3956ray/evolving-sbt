"""Run the bounded v0.3 private presentation on a fresh loopback Anvil."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import secrets
import subprocess
import tempfile
import time
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "demo/v03"
CACHE = DEMO / ".local"
LOCAL_CHAIN = runpy.run_path(str(ROOT / "script/admission-gas.py"))["local_chain"]


def install_dependencies(directory):
    manifest = (directory / "package.json").read_bytes()
    lock = directory / "package-lock.json"
    stamp = directory / "node_modules/.demo-install"

    def fingerprint():
        return hashlib.sha256(manifest + lock.read_bytes()).hexdigest()

    if not (lock.is_file() and stamp.is_file() and stamp.read_text() == fingerprint()):
        subprocess.run(["npm", "install", "--package-lock=true", "--no-audit", "--no-fund"], cwd=directory, check=True)
        stamp.write_text(fingerprint())
    return lock


def prepare():
    CACHE.mkdir(exist_ok=True)
    lock = install_dependencies(DEMO).read_bytes()
    key = hashlib.sha256(lock + (DEMO / "Presentation.circom").read_bytes() + b"local-setup-1").hexdigest()
    bundle = CACHE / key
    if bundle.is_dir():
        return bundle
    tools = DEMO / "node_modules/.bin"
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        dest = Path(tmp) / "params"
        dest.mkdir()
        subprocess.run([tools / "circom2", "Presentation.circom", "-l", "node_modules",
                        "--O2", "--r1cs", "--wasm", "-o", dest], cwd=DEMO, check=True)

        def snark(*args):
            subprocess.run([tools / "snarkjs", *args], cwd=dest, check=True)

        snark("powersoftau", "new", "bn128", "11", "start.ptau")
        snark("powersoftau", "contribute", "start.ptau", "dev.ptau", "-e=" + secrets.token_hex(32))
        snark("powersoftau", "prepare", "phase2", "dev.ptau", "ready.ptau")
        snark("groth16", "setup", "Presentation.r1cs", "ready.ptau", "initial.zkey")
        snark("zkey", "contribute", "initial.zkey", "dev.zkey", "-e=" + secrets.token_hex(32))
        snark("zkey", "export", "solidityverifier", "dev.zkey", "Verifier.sol")
        for name in ("start.ptau", "dev.ptau", "ready.ptau", "initial.zkey"):
            (dest / name).unlink()
        dest.rename(bundle)
    return bundle


def main():
    start = time.monotonic()
    params = prepare()
    prepared = time.monotonic()
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    evidence = ROOT.parent / "verification-evidence" / (timestamp + "-v03-presentation")
    evidence.mkdir(parents=True)
    print("Evidence:", evidence, flush=True)
    with tempfile.TemporaryDirectory() as scratch:
        artifacts = Path(scratch) / "out"
        env = dict(os.environ, FOUNDRY_OUT=str(artifacts), FOUNDRY_CACHE_PATH=scratch + "/cache")
        subprocess.run(["forge", "build", "--skip", "test", "script"], cwd=ROOT, env=env, check=True)
        with LOCAL_CHAIN() as url:
            subprocess.run(["node", "scenario.mjs", url, str(artifacts), str(params), str(evidence)],
                           cwd=DEMO, check=True)
    result = json.loads((evidence / "result.json").read_text())
    result["preparationSeconds"] = round(prepared - start, 3)
    result["buildAndScenarioSeconds"] = round(time.monotonic() - prepared, 3)
    result["toolVersions"] = {tool: subprocess.check_output([tool, "--version"], text=True).splitlines()[0]
                              for tool in ("node", "forge", "anvil")}
    result["localChainStopped"] = True
    result["buildRemoved"] = not Path(scratch).exists()
    result["commit"] = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    result["gitStatus"] = subprocess.check_output(["git", "status", "--short"], cwd=ROOT, text=True)
    sources = [Path(__file__), DEMO / "scenario.mjs", DEMO / "fixture.mjs", DEMO / "Presentation.circom", DEMO / "package-lock.json",
               ROOT / "src/demo/LocalPresentation.sol", params / "dev.zkey"]
    result["sha256"] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sources}
    (evidence / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    print("PASS. Report and verifier-visible submissions:", evidence)


if __name__ == "__main__":
    main()
