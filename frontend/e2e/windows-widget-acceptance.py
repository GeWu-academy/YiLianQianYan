"""Run Release HWND or IExplorerBrowser QA without activating the private Win32 desktop."""
import argparse
import json
from pathlib import Path
import runpy
import shutil
import sys
import tempfile

here = Path(__file__).resolve().parent
run = runpy.run_path(str(here / "desktop-workbench-isolated.py"))["run_on_private_desktop"]
parser = argparse.ArgumentParser()
commands = parser.add_subparsers(required=True, dest="mode")
release = commands.add_parser("release")
release.add_argument("exe", type=Path)
release.add_argument("evidence", type=Path)
release.add_argument("--no-shell", action="store_true", help="verify the management window fallback")
folder = commands.add_parser("folder")
folder.add_argument("probe", type=Path, help="desktop-folder-position.cpp compiled against the Windows SDK")
folder.add_argument("evidence", type=Path)
args = parser.parse_args()
if args.mode == "release":
    node = shutil.which("node")
    if not node:
        parser.error("Node is required")
    sys.exit(run([node, str(here / "desktop-widget-release.mjs"),
                  str(args.exe.resolve(strict=True)), str(args.evidence.resolve()), *(["--no-shell"] if args.no_shell else [])]))

with tempfile.TemporaryDirectory(prefix="yilian-folder-view-") as fixture:
    for label in "AB":
        (Path(fixture) / f"fixture-{label}.url").write_bytes(b"[InternetShortcut]\r\nURL=about:blank\r\n")
    # The private launcher forwards its child's stdout after it has exited.
    import contextlib
    import io
    captured = io.StringIO()
    with contextlib.redirect_stdout(captured):
        result = run([str(args.probe.resolve(strict=True)), fixture])
    print(captured.getvalue(), end="")
    if result:
        sys.exit(result)
    data = json.loads(next(line for line in captured.getvalue().splitlines() if line.startswith("{")))
assert data["status"] == "PASS" and not Path(fixture).exists()
data["temporaryFolderRemoved"] = True
args.evidence.parent.mkdir(parents=True, exist_ok=True)
args.evidence.write_text(json.dumps(data, indent=2) + "\n", encoding="utf8")
