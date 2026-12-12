"""Serve the private three-tree admission demo on a disposable Anvil node."""
import argparse
import ipaddress
import os
from pathlib import Path
import runpy
import subprocess
import tempfile

DEMO = runpy.run_path(str(Path(__file__).with_name("demo-private-admission.py")))
INSTALL_WEB = runpy.run_path(str(Path(__file__).with_name("demo-v03.py")))["install_dependencies"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4183)
    parser.add_argument("--lan", help="also listen on this private LAN IPv4 address")
    parser.add_argument("--cert", type=Path, help="PEM TLS certificate trusted by the test phone")
    parser.add_argument("--key", type=Path, help="PEM TLS key matching the certificate")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535 or bool(args.cert) != bool(args.key):
        parser.error("Choose a TCP port and supply both TLS files together")
    if args.lan:
        ip = ipaddress.IPv4Address(args.lan)
        if not args.cert or not any(ip in ipaddress.ip_network(n) for n in ("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16")):
            parser.error("Phone mode requires a private LAN IP and trusted --cert and --key")
    root = DEMO["ROOT"]
    bind, admission = DEMO["generate_parameters"]()
    INSTALL_WEB(DEMO["DEMO"] / "web")
    with tempfile.TemporaryDirectory() as scratch:
        env = dict(os.environ, FOUNDRY_OUT=scratch + "/out", FOUNDRY_CACHE_PATH=scratch + "/cache")
        subprocess.run(["forge", "build", "--quiet", "--skip", "test", "script"], cwd=root, env=env, check=True)
        with DEMO["LOCAL_CHAIN"]() as rpc:
            subprocess.run(["node", "studio/server.mjs", rpc, env["FOUNDRY_OUT"], str(bind), str(admission),
                            str(args.port), args.lan or "", str(args.cert.resolve()) if args.cert else "",
                            str(args.key.resolve()) if args.key else ""], cwd=DEMO["DEMO"], check=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
