"""Launch a synthetic, read-only Qt-shaped Win32 target on a private desktop only."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
import time

here=Path(__file__).resolve().parent
private=runpy.run_path(str(here/"desktop-workbench-isolated.py"))["run_on_private_desktop"]
parser=argparse.ArgumentParser()
parser.add_argument("app",type=Path)
parser.add_argument("output",type=Path)
args=parser.parse_args()
app=args.app.resolve(strict=True)
assert app.name=="yilian-native-browser-fixture.exe"
args.output.mkdir(parents=True,exist_ok=True)
evidence=Path(tempfile.mkdtemp(prefix="review-",dir=args.output.resolve()))
with tempfile.TemporaryDirectory(prefix="yilian-private-chat-") as folder:
    root=Path(folder)
    for sub in ("local","roaming","webview","profile/workspace","profile/data"):
        (root/sub).mkdir(parents=True)
    target=root/"Weixin.exe"
    csc=Path(os.environ["SystemRoot"])/"Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    source=here/"software-wechat-target.cs"
    subprocess.run([str(csc),"/nologo","/platform:x64","/target:exe","/out:"+str(target),str(source)],
                   check=True,creationflags=subprocess.CREATE_NO_WINDOW)
    digest=lambda file:hashlib.sha256(file.read_bytes()).hexdigest()
    os.environ.update(TEMP=folder,TMP=folder,LOCALAPPDATA=str(root/"local"),APPDATA=str(root/"roaming"),
                     WEBVIEW2_USER_DATA_FOLDER=str(root/"webview"),OPENAI_API_KEY="",
                     YILIAN_PRIVATE_CHAT_ROOT=folder,YILIAN_PRIVATE_CHAT_APP=str(app),
                     YILIAN_PRIVATE_CHAT_EVIDENCE=str(evidence),YILIAN_PRIVATE_CHAT_FIXTURE_SHA256=digest(target))
    print("Evidence:",evidence,flush=True)
    code=private([shutil.which("node"),str(here/"software-wechat-gateway.mjs")])
    time.sleep(1)
(evidence/"cleanup.json").write_text(json.dumps(dict(exit_code=code,temporaryProfileRemoved=not root.exists(),
    fixtureSourceSha256=digest(source),fixtureAppSha256=digest(app)),indent=2),encoding="utf8")
sys.exit(code)
