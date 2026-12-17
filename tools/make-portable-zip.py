# Сборка портативного зипа без папки data/ (там пользовательские кампании).
import os
import sys
import zipfile

sys.stdout.reconfigure(encoding="utf-8")

src = r"E:\DnD\dist\DnD-Table-0.2.0-portable"
dst = r"E:\DnD\dist\DnD-Table-0.2.0-portable.zip"

with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d != "data"]
        for name in files:
            full = os.path.join(root, name)
            rel = os.path.relpath(full, src)
            zf.write(full, rel)

print("done")