"""Package only reviewed Swift sources. The smoke build has no provisioning or Keychain access."""
from pathlib import Path
from subprocess import run
from tempfile import mkdtemp, TemporaryDirectory
import os
import plistlib
import re
import shutil
import sys

identifier = "com.jaehc90.omo.vault"
build = Path(sys.argv[1])
mode = sys.argv[2]
if mode == "signed":
    team = os.getenv("VAULT_TEAM", "")
    identity = os.getenv("VAULT_IDENTITY", "")
    profile = Path(os.getenv("VAULT_PROFILE", ""))
    if not (re.fullmatch("[A-Z0-9]{10}", team)
            and re.fullmatch("[a-fA-F0-9]{40}", identity) and profile.is_file()):
        sys.exit("Supply VAULT_TEAM, VAULT_IDENTITY (certificate fingerprint) and VAULT_PROFILE.")
elif mode == "smoke":
    team, identity = "TESTTEAM01", "-"
else:
    sys.exit("Unsupported build mode")

build.mkdir(exist_ok=True, parents=True)
stage = Path(mkdtemp(dir=build, prefix=mode + "-"))
contents = stage / "OmO Vault.app" / "Contents"
binary = contents / "MacOS" / "OmOVault"
binary.parent.mkdir(parents=True)
team_file = stage / "Team.swift"
team_file.write_text(f'let signingTeam = "{team}"\n')
sources = [p for folder in ("../shared", "Platform", "App") for p in sorted(Path(folder).glob("*.swift"))]
run(["xcrun", "swiftc", "-swift-version", "6", "-parse-as-library", "-warnings-as-errors",
     "-module-cache-path", build / "swift-cache", *sources, team_file, "-o", binary], check=True)

info = {
    "CFBundleIdentifier": identifier,
    "CFBundleExecutable": binary.name,
    "CFBundleName": "OmO Vault",
    "CFBundlePackageType": "APPL",
    "CFBundleVersion": "1",
    "CFBundleShortVersionString": "0.1",
    "NSPrincipalClass": "NSApplication",
    "NSHighResolutionCapable": True,
}
(contents / "Info.plist").write_bytes(plistlib.dumps(info))
sign = ["/usr/bin/codesign", "--force", "--options", "runtime", "--sign", identity]
if mode == "signed":
    app = team + "." + identifier
    entitlements = stage / "Vault.entitlements"
    entitlements.write_bytes(plistlib.dumps({
        "com.apple.application-identifier": app,
        "com.apple.developer.team-identifier": team,
        "com.apple.security.app-sandbox": True,
        "keychain-access-groups": [app],
    }))
    shutil.copyfile(profile, contents / "embedded.provisionprofile")
    sign += ["--entitlements", entitlements]

run(sign + [contents.parent], check=True)
verify = ["/usr/bin/codesign", "--verify", "--strict", contents.parent]
run(verify, check=True)
if mode == "smoke":
    with TemporaryDirectory() as home:
        for args in ([], ["--read"], ["--approve"]):
            result = run([binary, *args], timeout=15, capture_output=True,
                         env={"HOME": home, "OMO_HOME": home, "PATH": "/usr/bin:/bin"})
            if (result.returncode != 77 or result.stdout
                    or b"OmO Vault refused launch" not in result.stderr):
                sys.exit("Untrusted broker did not fail closed")
        if list(Path(home).rglob("*.vault")):
            sys.exit("Unexpected vault file")
    print("PASS ad hoc signature refused, untrusted arguments refused, no vault created")
    resource = contents / "Info.plist"
    original = resource.read_bytes()
    try:
        resource.write_bytes(original.replace(b"OmO Vault", b"Imposter"))
        if run(verify, capture_output=True).returncode == 0:
            sys.exit("Modified bundle still verified")
    finally:
        resource.write_bytes(original)
    run(verify, check=True)
    print("PASS modified bundle fails signature verification")
else:
    print("Signed candidate for manual validation:", contents.parent)
