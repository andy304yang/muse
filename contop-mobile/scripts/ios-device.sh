#!/usr/bin/env bash
set -euo pipefail

mobile_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
derived_data="$mobile_root/.expo/ios-device-build"
app_path="$derived_data/Build/Products/Release-iphoneos/Dodo.app"
bundle_id='com.sprix.privatecomputer'
profile_tmp=''

fail() { echo "ERROR: $*" >&2; exit 1; }
usage() {
  echo 'Usage: bash scripts/ios-device.sh build | sign TEAM_ID | install DEVICE_ID' >&2
  exit 2
}
cleanup() {
  if [[ -n "$profile_tmp" ]]; then
    rm -f "$profile_tmp/profile.plist" "$profile_tmp/signer0" \
      "$profile_tmp/signer1" "$profile_tmp/signer2"
    rmdir "$profile_tmp"
  fi
}
trap cleanup EXIT

check_app() {
  [[ -d "$app_path" ]] || fail "App not found: $app_path"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app_path/Info.plist")" == "$bundle_id" ]] || fail 'Unexpected Bundle ID'
  [[ -s "$app_path/main.jsbundle" ]] || fail 'Missing embedded JS bundle; refusing a Metro-dependent artifact'
  xcrun lipo "$app_path/Dodo" -verify_arch arm64
}

check_signature() {
  check_app
  codesign --verify --deep --strict "$app_path"
  [[ -s "$app_path/embedded.mobileprovision" ]] || fail 'Missing embedded provisioning profile'
  local signed_team
  signed_team="$(codesign -dv --verbose=4 "$app_path" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
  [[ -n "$signed_team" && "$signed_team" != 'not set' ]] || fail 'Missing signing TeamIdentifier'
  [[ -z "${1:-}" || "$signed_team" == "$1" ]] || fail 'Signing team does not match requested team'
  profile_tmp="$(mktemp -d "$mobile_root/.expo/ios-profile.XXXXXX")"
  security cms -D -i "$app_path/embedded.mobileprovision" -o "$profile_tmp/profile.plist"
  codesign -d --extract-certificates="$profile_tmp/signer" "$app_path"
  # plistlib handles binary certificate data and dates without lossy text parsing.
  /usr/bin/python3 - "$profile_tmp/profile.plist" "$profile_tmp/signer0" "$bundle_id" "$signed_team" <<'PY'
import datetime
import plistlib
import sys

profile_path, certificate_path, bundle, team = sys.argv[1:]
with open(profile_path, 'rb') as source:
    profile = plistlib.load(source)
with open(certificate_path, 'rb') as source:
    certificate = source.read()
entitlements = profile.get('Entitlements', {})
app_identifier = entitlements.get('application-identifier', '')
prefixes = profile.get('ApplicationIdentifierPrefix', [])
allowed_ids = {f'{prefix}.{bundle}' for prefix in prefixes} | {f'{prefix}.*' for prefix in prefixes}
expiry = profile.get('ExpirationDate')
checks = {
    'profile team mismatch': team in profile.get('TeamIdentifier', []),
    'profile entitlement team mismatch': entitlements.get('com.apple.developer.team-identifier') == team,
    'profile does not cover Bundle ID': app_identifier in allowed_ids,
    'profile is not an iOS development profile': entitlements.get('get-task-allow') is True and bool(profile.get('ProvisionedDevices')),
    'profile expired or missing expiration': isinstance(expiry, datetime.datetime) and expiry.replace(tzinfo=datetime.timezone.utc) > datetime.datetime.now(datetime.timezone.utc),
    'signer certificate not in profile': certificate in profile.get('DeveloperCertificates', []),
}
for message, valid in checks.items():
    if not valid:
        raise SystemExit('ERROR: ' + message)
print(f'Verified development signature/profile: {bundle}, team={team}, expires={expiry.isoformat()}Z')
PY
}

[[ $# -ge 1 ]] || usage
action="$1"
shift
case "$action" in
  build) [[ $# -eq 0 ]] || usage ;;
  sign) [[ $# -eq 1 && "$1" =~ ^[A-Z0-9]{10}$ ]] || usage ;;
  install) [[ $# -eq 1 && -n "$1" && "$1" != -* ]] || usage ;;
  *) usage ;;
esac
cd "$mobile_root"

if [[ "$action" == install ]]; then
  check_signature
  # Device eligibility is also enforced by iOS against ProvisionedDevices.
  xcrun devicectl device install app --device "$1" "$app_path"
  exit 0
fi

[[ -d ios/contopmobile.xcworkspace && -f ios/Podfile.lock ]] || fail 'Install project Pods first; see IOS_DEVELOPMENT.md'
cmp -s ios/Podfile.lock ios/Pods/Manifest.lock || fail 'Pods are out of sync; run the documented pod install command'
free_kib="$(df -Pk "$mobile_root" | awk 'END {print $4}')"
[[ "$free_kib" -gt 2097152 ]] || fail 'Less than 2 GiB free; do not start a build'
npm run typecheck:app
build_args=(-workspace ios/contopmobile.xcworkspace -scheme contopmobile
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS'
  -derivedDataPath "$derived_data" -jobs 2)

if [[ "$action" == build ]]; then
  xcodebuild "${build_args[@]}" CODE_SIGNING_ALLOWED=NO build
  check_app
  # Reusing DerivedData may retain a previous app signature/profile.
  if codesign -dv "$app_path" >/dev/null 2>&1; then
    codesign --remove-signature "$app_path"
  fi
  rm -f "$app_path/embedded.mobileprovision"
  echo "UNSIGNED Release app (not installable): $app_path"
else
  # No provisioning-update flag: use existing local identities/profiles only.
  # This helper must not create certificates, log in, or change account settings.
  xcodebuild "${build_args[@]}" DEVELOPMENT_TEAM="$1" CODE_SIGN_STYLE=Automatic \
    CODE_SIGN_IDENTITY='Apple Development' build
  check_signature "$1"
  echo "SIGNED Release app (not installed): $app_path"
fi
