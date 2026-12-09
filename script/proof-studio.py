"""Start the local reviewer and wallet web interface with a disposable Anvil chain."""
import argparse
import os
from pathlib import Path
import runpy
import subprocess
import tempfile

demo = runpy.run_path(str(Path(__file__).with_name("demo-v03.py")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4173)
    parser.add_argument("--lan", metavar="PRIVATE_IP", help="Also serve wallet links at this LAN IPv4 address")
    args = parser.parse_args()
    if not 0 < args.port <= 65535:
        parser.error("Invalid port")
    root = demo["ROOT"]
    web = demo["DEMO"] / "web"
    params = demo["prepare"]()
    demo["install_dependencies"](web)
    with tempfile.TemporaryDirectory() as scratch:
        env = dict(os.environ, FOUNDRY_OUT=scratch + "/out", FOUNDRY_CACHE_PATH=scratch + "/cache")
        subprocess.run(["forge", "build", "--quiet", "--skip", "test", "script"], cwd=root, env=env, check=True)
        with demo["LOCAL_CHAIN"]() as rpc:
            subprocess.run(["node", "server.mjs", rpc, env["FOUNDRY_OUT"], str(params), str(args.port), args.lan or ""],
                           cwd=web, check=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
