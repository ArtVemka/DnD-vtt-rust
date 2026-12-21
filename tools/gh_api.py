# helper: GitHub API через сохранённые креды git. usage: python gh_api.py GET /repos/... [body.json]
import json, subprocess, sys, urllib.request
sys.stdout.reconfigure(encoding="utf-8")

def token():
    out = subprocess.run(["git", "credential", "fill"],
                         input=b"protocol=https\nhost=github.com\n",
                         capture_output=True).stdout.decode()
    for line in out.splitlines():
        if line.startswith("password="):
            return line[len("password="):]
    raise SystemExit("no token in git credential store")

def main():
    method, path = sys.argv[1], sys.argv[2].lstrip("/")
    data = None
    if len(sys.argv) > 3:
        with open(sys.argv[3], "rb") as f:
            data = f.read()
    req = urllib.request.Request("https://api.github.com/" + path, data=data, method=method,
                                 headers={"Authorization": "Bearer " + token(),
                                          "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(req) as r:
            print(r.status, r.read().decode())
    except urllib.error.HTTPError as e:
        print(e.code, e.read().decode()[:2000])

if __name__ == "__main__":
    main()