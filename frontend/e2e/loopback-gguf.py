"""Exercise a Windows build on a private desktop with a local llama.cpp server.
Pass a GGUF and an existing llama-server executable. No downloads or provider keys.
"""
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from runpy import run_path


def main():
    app, out, model, server = [Path(s).resolve(strict=True) for s in sys.argv[1:5]]
    flags = sys.argv[5:]
    assert model.suffix == ".gguf" and server.name == "llama-server.exe"
    assert flags and set(flags).issubset({"--workflow-local", "--workflow-audit", "--route-probe", "--reduce-repetition", "--annotation-context", "--note-replay", "--local-annotations"})
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    here = Path(__file__).resolve().parent
    launch = run_path(str(here/"desktop-workbench-isolated.py"))["run_on_private_desktop"]
    with (out/"llama.log").open("wb") as log:
        proc = subprocess.Popen([server, "-m", model, "-a", model.stem, "--host", "127.0.0.1",
                                 "--port", str(port), "-c", "16384", "-np", "1", "-t", "5",
                                 "-ngl", "0", "--jinja", "--no-ui", "--no-slots",
                                 *(["--repeat-penalty", "1.12"] if "--workflow-audit" in flags else []),
                                 *(["--dry-multiplier", "0.8", "--dry-penalty-last-n", "512"]
                                   if "--reduce-repetition" in flags else [])],
                                stdout=log, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            health = f"http://127.0.0.1:{port}/health"
            check = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for _ in range(300):
                if proc.poll() is not None:
                    raise RuntimeError("Local model stopped. See llama.log.")
                try:
                    with check.open(health, timeout=1) as response:
                        if response.status == 200:
                            break
                except OSError:
                    time.sleep(.15)
            else:
                raise TimeoutError("Local model did not start")
            os.environ["YILIAN_EVAL_MODEL_PORT"] = str(port)
            return launch([shutil.which("node"), str(here/"desktop-widget-release.mjs"),
                           str(app), str(out), *flags])
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=10)


if __name__ == "__main__":
    sys.exit(main())
