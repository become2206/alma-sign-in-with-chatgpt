"""Package a compiled Alma plugin with an isolated CommonJS module path."""
import json
from pathlib import Path
import shutil

root = Path(__file__).resolve().parent
build = root / "build"
target = root / "releasev2"
runtime = target / "runtime-v2"
manifest = json.loads((build / "manifest.json").read_text(encoding="utf-8"))
manifest["main"] = "runtime-v2/main.js"
files = ["main.js"] + [
    f"lib/{name}.js"
    for name in ("auth", "loopback", "prefix", "request", "streaming", "transport")
]
for filename in files:
    if not (build / filename).is_file():
        raise SystemExit(f"Missing {filename}. Run npm run build first.")
target.mkdir()
(runtime / "lib").mkdir(parents=True)
for filename in files:
    shutil.copyfile(build / filename, runtime / filename)
(target / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
