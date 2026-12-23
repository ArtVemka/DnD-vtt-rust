# заменяет asset DnD-Table-portable.zip в релизе v0.2.0 на локальный zip. usage: python gh_upload_zip.py <path.zip>
import json, subprocess, sys, urllib.request

sys.stdout.reconfigure(encoding="utf-8")

def token():
    import os
    tok = os.environ.get("GH_TOKEN")
    if tok:
        return tok
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
            tok, _ = winreg.QueryValueEx(k, "GH_TOKEN")
        if tok:
            return tok
    except OSError:
        pass
    out = subprocess.run(["git", "credential", "fill"],
                         input=b"protocol=https\nhost=github.com\n",
                         capture_output=True).stdout.decode()
    for line in out.splitlines():
        if line.startswith("password="):
            return line[len("password="):]
    raise SystemExit("no token")

def req(method, url, data=None, ctype=None, tok=None):
    import time
    for i in range(6):
        h = {"Authorization": "***" + tok, "Accept": "application/vnd.github+json"}
        if ctype:
            h["Content-Type"] = ctype
        r = urllib.request.Request(url, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            if e.code == 401 and i < 5:
                time.sleep(2)
                tok = token()
                continue
            return e.code, body

tok = token()
TAG = sys.argv[2] if len(sys.argv) > 2 else "v0.2.0"
REL = "https://api.github.com/repos/ArtVemka/DnD-vtt-rust/releases"
_, body = req("GET", REL, tok=tok)
rels = [r for r in json.loads(body) if r["tag_name"] == TAG]
if not rels:
    st, body = req("POST", REL, tok=tok,
                   data=json.dumps({"tag_name": TAG, "name": "DnD Table " + TAG.lstrip("v")}).encode(),
                   ctype="application/json")
    print("created release:", st)
    if st not in (200, 201):
        raise SystemExit(1)
    rel = json.loads(body)
else:
    rel = rels[0]
old = [a for a in rel["assets"] if a["name"] == "DnD-Table-portable.zip"]
if old:
    st, b = req("DELETE", old[0]["url"], tok=tok)
    print("deleted old asset:", st, b.decode()[:200])
    if st not in (200, 204):
        raise SystemExit(1)
with open(sys.argv[1], "rb") as f:
    blob = f.read()
url = rel["upload_url"].split("{?")[0] + "?name=DnD-Table-portable.zip"
st, body = req("POST", url, data=blob, ctype="application/zip", tok=tok)
a = json.loads(body)
print("uploaded:", st, a["name"], a["size"])