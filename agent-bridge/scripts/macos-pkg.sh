#!/bin/sh
# Builds the macOS installer package for one Agent Bridge executable:
#
#   macos-pkg.sh <executable> <darwin-arm64|darwin-x64> <version> <out.pkg> [installer identity]
#
# The package installs for the current user only (no password): it puts
# Agent Bridge in ~/Library/Application Support/Eyepatch, where install.sh
# puts it and where Agent Bridge can update itself, then runs
# `eyepatch-agent-bridge install` to register it with every Chromium-based
# browser. With an identity ("Developer ID Installer: …") the package is
# signed; notarize and staple it afterwards. The installer shows the logo
# and conclusion text from macos-pkg/ beside this script.
set -eu

[ $# -ge 4 ] || { echo "usage: $0 <executable> <darwin-arm64|darwin-x64> <version> <out.pkg> [installer identity]" >&2; exit 1; }
exe="$1" target="$2" version="$3" out="$4" identity="${5:-}"
id="eyepatch.agent-bridge"

case "$target" in
  # An x64 build also runs on Apple silicon (Rosetta), for x64 Chrome there.
  darwin-x64) arch="x86_64,arm64" ;;
  darwin-arm64) arch="arm64" ;;
  *) echo "not a macOS target: $target" >&2; exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/root" "$work/scripts"
resources="$(cd "$(dirname "$0")/macos-pkg" && pwd)"
cp "$exe" "$work/root/eyepatch-agent-bridge"
chmod 755 "$work/root/eyepatch-agent-bridge"

cat > "$work/scripts/postinstall" <<'EOF'
#!/bin/sh
# $2 is where the payload went (~/Library/Application Support/Eyepatch).
exe="$2/eyepatch-agent-bridge"
if [ "$(id -u)" = 0 ]; then
  # Register for the person at the screen, not for root.
  exec sudo -u "$(stat -f %Su /dev/console)" -H "$exe" install
fi
exec "$exe" install
EOF
chmod 755 "$work/scripts/postinstall"

pkgbuild --quiet --root "$work/root" --scripts "$work/scripts" --identifier "$id" --version "$version" \
  --install-location "/Library/Application Support/Eyepatch" "$work/agent-bridge.pkg"

cat > "$work/distribution.xml" <<EOF
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>Eyepatch Agent Bridge</title>
  <background file="logo-light.tiff" mime-type="image/tiff" alignment="bottomleft" scaling="none"/>
  <background-darkAqua file="logo-dark.tiff" mime-type="image/tiff" alignment="bottomleft" scaling="none"/>
  <conclusion file="conclusion.html" mime-type="text/html"/>
  <options customize="never" require-scripts="false" hostArchitectures="$arch"/>
  <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
  <choices-outline>
    <line choice="$id"/>
  </choices-outline>
  <choice id="$id" visible="false" title="Eyepatch Agent Bridge">
    <pkg-ref id="$id"/>
  </choice>
  <pkg-ref id="$id" version="$version" onConclusion="none">agent-bridge.pkg</pkg-ref>
</installer-gui-script>
EOF

set -- --quiet --distribution "$work/distribution.xml" --package-path "$work" --resources "$resources"
[ -z "$identity" ] || set -- "$@" --sign "$identity" --timestamp
productbuild "$@" "$out"
