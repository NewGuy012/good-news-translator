#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MACOS_DIR="$ROOT_DIR/macos"
OUT_DIR="$ROOT_DIR/dist/macos"
APP_NAME="Good News Translator"
APP_BUNDLE="$OUT_DIR/${APP_NAME}.app"
CONTENTS_DIR="$APP_BUNDLE/Contents"
MACOS_BIN_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"
EXECUTABLE_NAME="GoodNewsTranslatorMenuBar"
ICON_SOURCE="$ROOT_DIR/public/icon-512.png"
DMG_PATH="$OUT_DIR/GoodNewsTranslator.dmg"
BUILD_DMG=0

for arg in "$@"; do
  case "$arg" in
    --dmg) BUILD_DMG=1 ;;
    -h|--help)
      echo "Usage: macos/scripts/package.sh [--dmg]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Building ${APP_NAME} (release)..."
swift build -c release --package-path "$MACOS_DIR"
BIN_PATH="$(swift build -c release --package-path "$MACOS_DIR" --show-bin-path)/${EXECUTABLE_NAME}"

if [[ ! -x "$BIN_PATH" ]]; then
  echo "Expected built binary at $BIN_PATH" >&2
  exit 1
fi

rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS_BIN_DIR" "$RESOURCES_DIR"
cp "$BIN_PATH" "$MACOS_BIN_DIR/${EXECUTABLE_NAME}"
chmod +x "$MACOS_BIN_DIR/${EXECUTABLE_NAME}"

echo "Generating AppIcon.icns..."
ICONSET_DIR="$TMP_DIR/AppIcon.iconset"
mkdir -p "$ICONSET_DIR"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$ICON_SOURCE" --out "$ICONSET_DIR/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$ICON_SOURCE" --out "$ICONSET_DIR/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET_DIR" -o "$RESOURCES_DIR/AppIcon.icns"

cat >"$CONTENTS_DIR/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Good News Translator</string>
  <key>CFBundleDisplayName</key>
  <string>Good News Translator</string>
  <key>CFBundleIdentifier</key>
  <string>dev.goodnewstranslator.menubar</string>
  <key>CFBundleExecutable</key>
  <string>GoodNewsTranslatorMenuBar</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

echo "Ad-hoc signing app bundle..."
codesign --force --deep --sign - "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"
echo "Built: $APP_BUNDLE"

if [[ "$BUILD_DMG" -eq 1 ]]; then
  echo "Creating DMG..."
  DMG_STAGE="$TMP_DIR/dmg"
  mkdir -p "$DMG_STAGE"
  cp -R "$APP_BUNDLE" "$DMG_STAGE/"
  ln -s /Applications "$DMG_STAGE/Applications"
  rm -f "$DMG_PATH"
  hdiutil create \
    -volname "$APP_NAME" \
    -srcfolder "$DMG_STAGE" \
    -ov \
    -format UDZO \
    "$DMG_PATH" >/dev/null
  echo "Built: $DMG_PATH"
fi
