"""Create isolated profiles with the historical executables and reopen copies with the new backend."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import Request, urlopen


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def database(root):
    files = list((root / "data").glob("profiles/*/app.db"))
    assert len(files) == 1, files
    return files[0]


def start(root, binary, verify):
    assert Path(tempfile.gettempdir()).resolve() in root.resolve().parents
    for name in ["data", "workspace", "local", "roaming", "webview"]:
        (root / name).mkdir(parents=True, exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith("YILIAN_") and not any(a in k.lower() for a in ("token", "secret", "password", "api_key"))}
    token = secrets.token_hex(32)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env.update(YILIAN_HOST=f"127.0.0.1:{port}", YILIAN_CONTROL_SESSION_TOKEN=token,
               YILIAN_DATA_DIR=str(root / "data"), YILIAN_WORKSPACE=str(root / "workspace"),
               LOCALAPPDATA=str(root / "local"), APPDATA=str(root / "roaming"), WEBVIEW2_USER_DATA_FOLDER=str(root / "webview"))
    def api(path):
        req = Request(f"http://127.0.0.1:{port}" + path, headers={"X-Yilian-Control-Session": token})
        with urlopen(req, timeout=3) as response:
            return json.load(response)
    with (root / "startup.log").open("wb") as log:
        child = subprocess.Popen([binary], cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(160):
                try:
                    health = api("/api/health")
                    if health["status"] == health["database"] == "healthy":
                        break
                except OSError:
                    pass
                if child.poll() is not None:
                    raise RuntimeError(f"Startup exited at {root}")
                time.sleep(.25)
            else:
                raise RuntimeError(f"Backend failed to become healthy at {root}")
            if verify:
                snapshot = api("/api/desktop/workbench")
                assert snapshot["layout"]["pages"][0]["name"] == "历史桌面"
        finally:
            child.terminate()
            child.wait(timeout=20)


def seed(root, binary, kind):
    start(root, binary, False)
    with sqlite3.connect(database(root)) as db:
        migrations = dict(db.execute("SELECT version,name FROM schema_migrations"))
        layout = json.loads(db.execute("SELECT layout_json FROM desktop_layout_revisions ORDER BY revision DESC LIMIT 1").fetchone()[0])
        layout["pages"][0]["name"] = "历史桌面"
        if kind == "v23":
            assert migrations[1152] == "1152_desktop_organizer" and migrations[1153] == "1153_desktop_folder_target_kinds"
            db.execute("INSERT INTO desktop_virtual_folders(id,title) VALUES('qa-folder','历史收纳格')")
            db.execute("INSERT INTO desktop_virtual_references(folder_id,id,title,path,file_identity,position,target_kind) VALUES('qa-folder','item','项目清单','fixture.txt','fixture',0,'local')")
            layout["version"] = 2
            layout["pages"][0]["cards"].append(dict(id="fixture-folder", kind="folder", resource_id="qa-folder", x=0, y=8, w=2, h=2))
        else:
            assert migrations[1112] == "1112_onboarding_permission_metadata"
            db.execute("""UPDATE local_onboarding SET permission_metadata='{"screen":{"source":"legacy_migration","revision":1}}'""")
        db.execute("INSERT INTO desktop_layout_revisions SELECT max(revision)+1,unixepoch()*1000,'fixture',? FROM desktop_layout_revisions",(json.dumps(layout,ensure_ascii=False),))
        db.execute("UPDATE schema_migrations SET digest=? WHERE version=1110",("cb962978ce60693ef59cc9ac30f40bed66532842c6e9bf12199338a388ff0997",))
        db.execute("UPDATE schema_migrations SET digest=? WHERE version=1111",("38541dbed857f77b43e2cb9e0957331cd877392113e218a6fd328797899c361f",))
    return {"previous_binary":str(binary),"sha256":digest(binary)}


def verify(root, binary, kind):
    old_file = database(root)
    before = digest(old_file)
    target = Path(tempfile.mkdtemp(prefix=f"yilian-upgrade-{kind}-"))
    shutil.copytree(root / "data",target / "data")
    start(target,binary,True)
    with sqlite3.connect(old_file) as old, sqlite3.connect(database(target)) as new:
        prior = old.execute("SELECT version,name,digest FROM schema_migrations").fetchall()
        current = set(new.execute("SELECT version,name,digest FROM schema_migrations"))
        assert set(prior).issubset(current)
        assert old.execute("SELECT * FROM desktop_layout_revisions").fetchall()==new.execute("SELECT * FROM desktop_layout_revisions").fetchall()
        statement = "SELECT * FROM desktop_virtual_references" if kind=="v23" else "SELECT permission_metadata FROM local_onboarding"
        assert old.execute(statement).fetchall()==new.execute(statement).fetchall()
        assert new.execute("PRAGMA integrity_check").fetchone()==("ok",)
        assert new.execute("PRAGMA foreign_key_check").fetchall()==[]
    assert before == digest(old_file)
    return {"upgraded_copy":str(target),"preserved_migrations":len(prior),"layout_read_via_api":True,"integrity":"ok","original_unchanged":True}


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--seed",nargs=2,type=Path,metavar=("V23","REV24"))
    parser.add_argument("--verify",type=Path,metavar="BACKEND")
    parser.add_argument("--fixtures",required=True,type=Path)
    args=parser.parse_args()
    root=args.fixtures.resolve()
    assert Path(tempfile.gettempdir()).resolve() in root.parents
    if args.seed:
        root.mkdir(parents=True,exist_ok=False)
    results={}
    for i,kind in enumerate(["v23","rev24"]):
        if args.seed:
            results[kind]=seed(root / kind,args.seed[i].resolve(strict=True),kind)
        if args.verify:
            results[kind]=verify(root / kind,args.verify.resolve(strict=True),kind)
    out=root / ("verified.json" if args.verify else "seeds.json")
    out.write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding="utf-8")
    print(out,flush=True)
