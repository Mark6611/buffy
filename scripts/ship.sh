#!/usr/bin/env bash
# Ship Buffy to TestFlight — the ONE pipeline, every gate checked.
#
#   scripts/ship.sh [build-number] [--dry-run]
#
# No build number → current CURRENT_PROJECT_VERSION + 1.
# --dry-run runs everything up to and including the entitlement check, then RESTORES
# the project.pbxproj (a dry run leaves NO source change and consumes no build number).
#
# On SUCCESS the pbxproj version bump is auto-committed and pushed — the pipeline is
# end-to-end. On FAILURE the project file is put back as it was found, so a rerun computes
# the same number.
# Commit everything BEFORE running this: it refuses to upload with uncommitted work, so
# every build on TestFlight matches a commit. (A dry run only warns.)
#
# Why each unusual step exists (learned the hard way — see CLAUDE.md):
#  * gates are never piped: `test | tail` reads tail's exit code and once shipped a
#    build whose E2E suite was failing
#  * the archive must be SIGNED (manual profiles): automatic signing can't archive
#    headlessly here, and an unsigned archive silently strips every entitlement
#  * entitlements are verified INSIDE the signed binary before upload
#  * an uploaded build is INVISIBLE on the phone until assigned to the tester group
set -euo pipefail
cd "$(dirname "$0")/.."

PBXPROJ=ios/App/App.xcodeproj/project.pbxproj

DRY_RUN=0
BUILD_NUM=""
for arg in "$@"; do
	case "$arg" in
		--dry-run) DRY_RUN=1 ;;
		*) BUILD_NUM="$arg" ;;
	esac
done

# The build is made from the working tree but only commits reach GitHub, so uncommitted
# work would ship a build nobody can look up. Two kinds count: any change to a tracked
# file, and any new file that is not a note (*.md at the top level, which no build reads).
# $@: paths to leave out.
uncommitted() {
	git status --porcelain --untracked-files=no -- . "$@"
	git ls-files --others --exclude-standard -- . ':(exclude,glob)*.md' | sed 's/^/?? /'
}
DIRTY=$(uncommitted)
if [ -n "$DIRTY" ]; then
	echo "Uncommitted work in $(pwd):"
	echo "$DIRTY"
	if [ "$DRY_RUN" = "1" ]; then
		echo "── dry run: going on anyway. A real run stops here."
	else
		echo "FATAL: commit it first (or stash it). Nothing was built."
		exit 1
	fi
fi
SHIP_HEAD=$(git rev-parse HEAD)

# The bump below edits the project file. Any early exit (a failed check, a dry run) puts
# back the copy taken HERE, not git's: `git checkout` also threw away a version number
# changed by hand and not committed yet. Cleared once the build is uploaded, after which
# the bump is committed instead.
PBXPROJ_BEFORE=$(mktemp -t buffy-pbxproj)
cp "$PBXPROJ" "$PBXPROJ_BEFORE"
RESTORE_PBXPROJ=1
cleanup() {
	[ "$RESTORE_PBXPROJ" = "0" ] || cp "$PBXPROJ_BEFORE" "$PBXPROJ"
	rm -f "$PBXPROJ_BEFORE"
}
trap cleanup EXIT

ASC_KEY_ID="DUPV266J6S"
ASC_ISSUER="b0021702-5324-4cc1-9ddd-66a5a1535fe6"
ASC_KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8"
APP_ID="6785999682"
GROUP_ID="6e20b93c-fccb-46bd-be23-aaed076ea271"
ARCHIVE=/tmp/buffy-archive/Buffy.xcarchive
EXPORT=/tmp/buffy-export

[ -f "$ASC_KEY_PATH" ] || { echo "FATAL: ASC key missing at $ASC_KEY_PATH"; exit 1; }

echo "══ Gate 1/3: unit tests"
npm test
echo "══ Gate 2/3: svelte-check"
npm run check
echo "══ Gate 3/3: E2E in Chromium and in Safari's engine (against a fresh PRODUCTION build, never a stale dev server)"
# CI=1 makes Playwright build+preview a fresh server (reuseExistingServer:false) instead
# of validating whatever dev server happened to be left listening on :4173.
CI=1 npm run test:e2e

echo "══ ASC preflight (catches upload blockers BEFORE the archive is spent)"
# Read-only ASC + keychain checks. Exit 1 = upload blocker (dup build number,
# missing/expired signing cert, missing ASC key) → set -e hard-fails the pipeline.
# Review-slot / submission findings print as warnings only — they don't block
# TestFlight. Pass --strict manually before an App Store submission run.
node scripts/asc-preflight.mjs ${BUILD_NUM:+"$BUILD_NUM"}

echo "══ Version bump"
# The authoritative highest build number is on App Store Connect — the local
# pbxproj can lag behind it (e.g. a build shipped by an older path never committed
# its bump), and current+1 off a stale local number produces a DUPLICATE-version
# upload rejection. So the next number is max(local, ASC-latest) + 1 unless an
# explicit number was requested.
ASC_MAX=$(python3 - <<'PY' 2>/dev/null || echo 0
import jwt, time, json, urllib.request, os
KEY_ID, ISSUER = "DUPV266J6S", "b0021702-5324-4cc1-9ddd-66a5a1535fe6"
KEY = open(f"{os.path.expanduser('~')}/.appstoreconnect/private_keys/AuthKey_{KEY_ID}.p8").read()
now = int(time.time())
tok = jwt.encode({"iss": ISSUER, "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"}, KEY, algorithm="ES256", headers={"kid": KEY_ID, "typ": "JWT"})
req = urllib.request.Request("https://api.appstoreconnect.apple.com/v1/builds?filter[app]=6785999682&sort=-uploadedDate&limit=50")
req.add_header("Authorization", "Bearer " + tok)
d = json.load(urllib.request.urlopen(req))
nums = [int(b["attributes"]["version"]) for b in d.get("data", []) if str(b["attributes"]["version"]).isdigit()]
print(max(nums) if nums else 0)
PY
)
echo "   highest build on App Store Connect: ${ASC_MAX:-unknown}"
BUILD_NUM=$(ruby -e '
require "xcodeproj"
proj = Xcodeproj::Project.open("ios/App/App.xcodeproj")
app = proj.targets.find { |t| t.name == "App" }
current = app.build_configurations.first.build_settings["CURRENT_PROJECT_VERSION"].to_i
asc_max = ARGV[1].to_i
n = ARGV[0].to_s.empty? ? [current, asc_max].max + 1 : ARGV[0].to_i
proj.targets.each do |t|
  next unless ["App", "RestWidget"].include?(t.name)
  t.build_configurations.each { |c| c.build_settings["CURRENT_PROJECT_VERSION"] = n.to_s }
end
proj.save
puts n' "$BUILD_NUM" "$ASC_MAX")
# read the real marketing version rather than printing a hardcoded one — it said
# "1.0" for every ship since 1.0, which misreports what is actually going out
MARKETING=$(grep -m1 -E 'MARKETING_VERSION = ' "$PBXPROJ" | sed 's/.*= *//;s/;.*//')
echo "   building $MARKETING ($BUILD_NUM)"

echo "══ Web bundle + native sync"
npm run ios:sync > /tmp/ship-iossync.log 2>&1

echo "══ Built-CSS floor (iOS 15: no media range syntax, paired backdrop-filter, guarded color-mix)"
# Gates the bundle that is about to be archived, not the source: the minifier is what
# rewrote (max-width) into range syntax iOS < 16.4 cannot parse, silently disabling
# the input focus-zoom guard there. Exit 1 → set -e stops before the archive.
node scripts/verify-bundle-css.mjs

echo "══ iPhone Duo layout (both displays, the fold, measured safe-area insets)"
# Same built bundle. Catches a column that floats on the unfolded Duo, buttons or
# content inside the status-column inset, and a lost data-foldable. Exit 1 → stop.
node scripts/verify-duo-layout.mjs > /tmp/ship-duo-layout.log 2>&1 || { tail -30 /tmp/ship-duo-layout.log; exit 1; }

echo "══ Accessibility (same built bundle: tap sizes, text sizes, contrast, bottom-bar spacing, VoiceOver labels)"
for gate in hit-targets dynamic-type contrast a11y-phase1 a11y-semantics; do
	node "scripts/verify-$gate.mjs" > "/tmp/ship-$gate.log" 2>&1 || { echo "FATAL: verify-$gate failed"; tail -30 "/tmp/ship-$gate.log"; exit 1; }
	echo "   $gate OK"
done

# The checks above take a while: make sure what is archived is still that commit.
if [ "$DRY_RUN" = "0" ]; then
	DIRTY=$(uncommitted ":(exclude)$PBXPROJ")
	if [ -n "$DIRTY" ] || [ "$(git rev-parse HEAD)" != "$SHIP_HEAD" ]; then
		echo "FATAL: the working tree changed while the checks ran — start again."
		echo "$DIRTY"
		exit 1
	fi
fi

echo "══ Signed archive"
rm -rf "$(dirname "$ARCHIVE")" "$EXPORT"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
	-destination 'generic/platform=iOS' -archivePath "$ARCHIVE" archive \
	> /tmp/ship-archive.log 2>&1 || { tail -30 /tmp/ship-archive.log; exit 1; }

echo "══ Export"
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$EXPORT" \
	-exportOptionsPlist ios/ExportOptions.plist \
	> /tmp/ship-export.log 2>&1 || { tail -30 /tmp/ship-export.log; exit 1; }

echo "══ Entitlement verification (the build-5 lesson)"
rm -rf /tmp/ship-ipa && mkdir /tmp/ship-ipa
unzip -q "$EXPORT/App.ipa" -d /tmp/ship-ipa
ENT=$(codesign -d --entitlements :- /tmp/ship-ipa/Payload/App.app 2>/dev/null | tr '<' '\n<')
for needle in icloud-container-identifiers application-groups developer.healthkit; do
	echo "$ENT" | grep -q "$needle" || { echo "FATAL: entitlement '$needle' missing from signed binary — DO NOT ship"; exit 1; }
done
VERS=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" /tmp/ship-ipa/Payload/App.app/Info.plist)
[ "$VERS" = "$BUILD_NUM" ] || { echo "FATAL: IPA says build $VERS, expected $BUILD_NUM"; exit 1; }
echo "   entitlements + version OK"

if [ "$DRY_RUN" = "1" ]; then
	echo "── dry run: stopping before upload. IPA at $EXPORT/App.ipa (build $BUILD_NUM). Restoring pbxproj (no bump kept)."
	exit 0  # the EXIT trap restores project.pbxproj — a dry run mutates nothing
fi

echo "══ Upload"
xcrun altool --upload-app -f "$EXPORT/App.ipa" --type ios \
	--apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER" > /tmp/ship-upload.log 2>&1 \
	|| { tail -10 /tmp/ship-upload.log; exit 1; }
grep -q "UPLOAD SUCCEEDED" /tmp/ship-upload.log || { tail -10 /tmp/ship-upload.log; exit 1; }

echo "══ Waiting for Apple processing, then assigning to the tester group"
python3 - "$BUILD_NUM" <<'PYEOF'
import jwt, time, json, sys, urllib.request, urllib.error
BUILD = sys.argv[1]
KEY_ID, ISSUER = "DUPV266J6S", "b0021702-5324-4cc1-9ddd-66a5a1535fe6"
KEY = open(f"{__import__('os').path.expanduser('~')}/.appstoreconnect/private_keys/AuthKey_{KEY_ID}.p8").read()
APP, GROUP = "6785999682", "6e20b93c-fccb-46bd-be23-aaed076ea271"
def api(method, path, body=None):
    now = int(time.time())
    tok = jwt.encode({"iss": ISSUER, "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"},
                     KEY, algorithm="ES256", headers={"kid": KEY_ID, "typ": "JWT"})
    req = urllib.request.Request("https://api.appstoreconnect.apple.com" + path,
                                 data=json.dumps(body).encode() if body else None, method=method)
    req.add_header("Authorization", "Bearer " + tok); req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read().decode()
            return r.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")
deadline = time.time() + 30 * 60
build_id = None
while time.time() < deadline:
    # sort newest-first and take the freshest matching build — never assume the API
    # returns them ordered, and never bind to a stale prior upload of this version
    st, b = api("GET", f"/v1/builds?filter[app]={APP}&filter[version]={BUILD}&sort=-uploadedDate&limit=1")
    recs = b.get("data", [])
    if recs and recs[0]["attributes"]["processingState"] == "VALID":
        build_id = recs[0]["id"]; break
    print("   waiting…", recs[0]["attributes"]["processingState"] if recs else "not visible yet", flush=True)
    time.sleep(60)
if not build_id:
    raise SystemExit("build never reached VALID in 30 min — check App Store Connect")
# A build that has JUST turned VALID can answer the assignment with a 404 for a while
# (build 27: 404 at once, 204 on a retry minutes later; build 28: 404 for over 4 min,
# 204 a few minutes after) — retry for up to 10 minutes before failing.
for attempt in range(20):
    st, _ = api("POST", f"/v1/betaGroups/{GROUP}/relationships/builds", {"data": [{"type": "builds", "id": build_id}]})
    if st in (200, 204):
        break
    print(f"   group assignment HTTP {st} — retrying in 30 s", flush=True)
    time.sleep(30)
assert st in (200, 204), f"group assignment failed: HTTP {st}"
st, d = api("GET", f"/v1/builds/{build_id}/buildBetaDetail")
state = d["data"]["attributes"]["internalBuildState"]
assert state == "IN_BETA_TESTING", f"unexpected state {state}"
print(f"   ✓ build {BUILD} is IN_BETA_TESTING — TestFlight will notify the phone")
PYEOF

# Build is safely uploaded + assigned — the bump is now real, not to be restored.
RESTORE_PBXPROJ=0
echo "══ Committing the version bump"
git add "$PBXPROJ"
# Push HEAD, not the local `main` ref. Run from a worktree or any other branch,
# `git push origin main` pushes a ref that does not contain this commit, exits 0,
# and moves nothing — build 21 printed "committed + pushed" while GitHub had none
# of its four commits. So push HEAD, then confirm GitHub actually has it instead of
# trusting the exit code. (A non-fast-forward push fails safely into the WARN.)
if git commit -q -m "Build $BUILD_NUM" && git push -q origin HEAD:main \
	&& git fetch -q origin && [ "$(git rev-parse origin/main)" = "$(git rev-parse HEAD)" ]; then
	echo "   committed + pushed the build $BUILD_NUM bump (origin/main = $(git rev-parse --short HEAD))"
else
	echo "   WARN: the bump is committed locally but is NOT on origin/main — run: git push origin HEAD:main"
fi

echo "══ DONE: $MARKETING ($BUILD_NUM) shipped, assigned, and the bump is committed."
