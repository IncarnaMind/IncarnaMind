#!/bin/bash
set -eo pipefail

builder=(npx electron-builder --mac --arm64 --publish never)
if [[ -z "$CSC_LINK" ]]; then
  if [[ -n "$CSC_KEY_PASSWORD$APPLE_ID$APPLE_APP_SPECIFIC_PASSWORD$APPLE_TEAM_ID" ||
        -n "$APPLE_API_KEY_P8$APPLE_API_KEY_ID$APPLE_API_ISSUER" ]]; then
    echo "::error::Mac signing secrets are present but CSC_LINK is missing. See docs/releasing.md."
    exit 1
  fi
  echo "::warning::No Mac signing secrets. The ad-hoc build cannot update itself."
  # electron-builder treats an empty CSC_LINK as a path to the checkout.
  unset CSC_LINK CSC_KEY_PASSWORD
  export CSC_IDENTITY_AUTO_DISCOVERY=false
  exec "${builder[@]}" -c.mac.identity=- -c.mac.notarize=false
fi

if [[ -n "$APPLE_API_KEY_P8" && -n "$APPLE_API_KEY_ID" && -n "$APPLE_API_ISSUER" ]]; then
  unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
  key_dir=$(mktemp -d)
  export APPLE_API_KEY="$key_dir/AuthKey.p8"
  trap 'rm -f "$APPLE_API_KEY"; rmdir "$key_dir"' EXIT
  printf '%s\n' "$APPLE_API_KEY_P8" > "$APPLE_API_KEY"
  unset APPLE_API_KEY_P8
  auth=(--key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
elif [[ -n "$APPLE_ID" && -n "$APPLE_APP_SPECIFIC_PASSWORD" && -n "$APPLE_TEAM_ID" ]]; then
  unset APPLE_API_KEY_P8 APPLE_API_KEY_ID APPLE_API_ISSUER
  auth=(--apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID")
else
  echo "::error::Mac signing requires a complete set of notarization credentials. See docs/releasing.md."
  exit 1
fi

# electron-builder notarizes the app before making the ZIP, but the disk image needs its own ticket.
"${builder[@]}" -c.forceCodeSigning=true -c.dmg.sign=true
app=dist/mac-arm64/IncarnaMind.app
developer_id='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
codesign --verify --deep --strict -R="$developer_id" "$app"
xcrun stapler validate "$app"
spctl --assess --type execute "$app"

for image in dist/*.dmg; do
  codesign --verify --strict -R="$developer_id" "$image"
  xcrun notarytool submit "$image" "${auth[@]}" --wait --output-format json |
    jq -e 'if .status == "Accepted" then .status else error("Notarization \(.id) returned \(.status)") end'
  xcrun stapler staple "$image"
  xcrun stapler validate "$image"
  spctl --assess --type open --context context:primary-signature "$image"
done
