#!/usr/bin/env python3
"""Build Claude Usage's .pbw from this repo, without the Pebble SDK.

A plugin with no C code is a zip of appinfo.json (made from package.json's "pebble" block) plus the
plugin script and the settings page. CloudPebble simplifies the claude.ai permission in package.json,
so this script always puts the full one back (see REQUIRED below). web_sign_in is removed: the Pebble
app only allows it for Core Devices' own plugins, so this plugin takes a pasted sessionKey instead.

    python3 build-pbw.py      ->  build/claude-usage.pbw
"""
import json, os, sys, zipfile

# Always in the pbw, whatever CloudPebble left in package.json.
REQUIRED_CAPABILITIES = []
REMOVED_CAPABILITIES = ["web_sign_in"]
REQUIRED_PERMISSIONS = [{
    "name": "Internet",
    "parameters": {"domains": ["claude.ai"]},
    "reason": "To read your Claude plan usage",
    "required": True,
}]

with open("package.json", encoding="utf-8") as f:
    pkg = json.load(f)
pebble = pkg.get("pebble", {})
if not pebble.get("uuid"):
    sys.exit("package.json has no pebble.uuid")
if not isinstance(pebble.get("plugin"), dict) or not pebble["plugin"].get("script"):
    sys.exit("package.json has no pebble.plugin with a script")

info = dict(pebble)
caps = [c for c in (info.get("capabilities") or []) if c not in REMOVED_CAPABILITIES]
for cap in REQUIRED_CAPABILITIES:
    if cap not in caps:
        caps.append(cap)
        print("added capability " + cap)
info["capabilities"] = caps
# Replace a plain "Internet" (CloudPebble's form) with the claude.ai-only permission.
perms = [p for p in (info.get("usesPermissions") or [])
         if not (p == "Internet" or (isinstance(p, dict) and p.get("name") == "Internet"))]
info["usesPermissions"] = perms + REQUIRED_PERMISSIONS
display = info.get("displayName") or pkg.get("name", "")
info["manifestVersion"] = 2
info.setdefault("shortName", display)
info.setdefault("longName", display)
info.setdefault("companyName", pkg.get("author", ""))
info.setdefault("versionLabel", pkg.get("version", "1.0.0"))
info.setdefault("sdkVersion", "3")
info.setdefault("resources", {"media": []})
info.setdefault("watchapp", {"watchface": False})

files = [info["plugin"]["script"]]
if isinstance(info.get("configPage"), str) and not info["configPage"].startswith(("http://", "https://")):
    files.append(info["configPage"])
for name in files:
    if not os.path.isfile(name):
        sys.exit("package.json names " + name + " but that file is missing")

os.makedirs("build", exist_ok=True)
out = os.path.join("build", pkg.get("name", "plugin") + ".pbw")
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("appinfo.json", json.dumps(info, indent=2))
    for name in files:
        z.write(name, name)
print("built " + out + " (version " + info["versionLabel"] + ")")
