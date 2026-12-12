#!/usr/bin/env python3
"""Drive the local admission studio in an ephemeral Chromium profile."""
import hashlib
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("PSTACK_BROWSER_PROJECT", HERE.parents[4])).resolve()


def drive(evidence):
    evidence.mkdir(parents=True, exist_ok=False)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    report = {"feature": "F09", "mode": "headless Chromium, desktop and mobile viewport, disposable local wallets",
              "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
              "gitStatus": subprocess.check_output(["git", "status", "--short"], cwd=ROOT, text=True), "passed": False}
    sources = [*sorted((ROOT / "src").rglob("*.sol")), *sorted((ROOT / "demo/v03/studio").glob("*")), ROOT / "script/admission-studio.py",
               ROOT / "demo/v03/admission-fixture.mjs", ROOT / "demo/v03/admission-witness.mjs",
               ROOT / "demo/v03/PrivateAdmission.circom", ROOT / "demo/v03/HolderBind.circom",
               ROOT / "demo/v03/package-lock.json", ROOT / "demo/v03/web/package-lock.json"]
    report["sourceSha256"] = {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
                              for p in sources if p.is_file()}
    report["driverSha256"] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in
                              [HERE / "drive.mjs", HERE / "package-lock.json", Path(__file__)]}
    report["tools"] = {tool: subprocess.check_output([tool, "--version"], text=True).splitlines()[0]
                       for tool in ("node", "anvil", "forge")}
    try:
        with tempfile.TemporaryDirectory(prefix="erc8498-studio-") as scratch:
            with (evidence / "server.log").open("w") as log:
                server = subprocess.Popen([sys.executable, "-u", "script/admission-studio.py", "--port", str(port)],
                                          cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                                          env=dict(os.environ, TMPDIR=scratch))
                try:
                    for _ in range(900):
                        if server.poll() is not None:
                            raise RuntimeError("Studio exited before it served the UI; see server.log")
                        try:
                            with urlopen(origin + "/api/config", timeout=1) as response:
                                if json.load(response)["chainId"] == 31337:
                                    break
                        except (OSError, URLError):
                            time.sleep(0.5)
                    else:
                        raise RuntimeError("Studio did not start in time")
                    with (evidence / "browser.log").open("w") as browser_log:
                        subprocess.run(["node", str(HERE / "drive.mjs"), origin, str(evidence)], cwd=ROOT,
                                       stdout=browser_log, stderr=subprocess.STDOUT, check=True, timeout=600)
                finally:
                    if server.poll() is None:
                        os.killpg(server.pid, signal.SIGINT)
                        try:
                            server.wait(10)
                        except subprocess.TimeoutExpired:
                            os.killpg(server.pid, signal.SIGKILL)
                            server.wait(5)
        report["scratchRemoved"] = not Path(scratch).exists()
        with socket.socket() as probe:
            report["serverStopped"] = probe.connect_ex(("127.0.0.1", port)) != 0
        # Re-open durable evidence after both the user-facing server and temporary browser have exited.
        actions = json.loads((evidence / "browser-actions.json").read_text())
        rows = actions["submissions"]
        assert actions["passed"] and [row["reason"] for row in rows] == ["PrivateAdmitted", "NonceUsed", "AlreadyConsumed", "StaleValidityRoot"]
        assert [int(row["receipt"]["status"], 16) for row in rows] == [1, 0, 0, 0]
        assert rows[0]["publicProof"]["signals"][5] == rows[2]["publicProof"]["signals"][5]
        proofs = actions["proving"]
        assert sum(p["pageFirst"] for p in proofs) == 3
        assert sum(not p["pageFirst"] for p in proofs) == int(os.environ.get("PSTACK_WARM_PROOFS", 0))
        assert all(p["clickToProofMs"] > 0 and p["reportedMs"] > 0 for p in proofs)
        if os.environ.get("PSTACK_REQUIRE_STAGES") == "1":
            for proof in proofs:
                stages = proof["stages"]
                assert stages["witnessMs"] > 0 and stages["proveMs"] > 0
                if not proof["pageFirst"]:
                    assert stages["wasmCacheHit"] and stages["zkeyCacheHit"]
        assert rows[0]["proveClickToReceiptMs"] >= rows[0]["clickToReceiptMs"] > 0
        assert report["scratchRemoved"] and report["serverStopped"]
        report["passed"] = True
    finally:
        with socket.socket() as probe:
            report["serverStopped"] = probe.connect_ex(("127.0.0.1", port)) != 0
        report["scratchRemoved"] = "scratch" in locals() and not Path(scratch).exists()
        report["sha256"] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(evidence.iterdir()) if p.is_file()}
        (evidence / "result.json").write_text(json.dumps(report, indent=2) + "\n")
    print("Pstack admission studio evidence verified after cleanup:", evidence)


if __name__ == "__main__":
    drive(Path(sys.argv[1]).resolve())
