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
APP_VERSION="1.0.0"
APP_BUILD="1"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dmg)
      BUILD_DMG=1
      shift
      ;;
    --version)
      if [[ $# -lt 2 ]]; then
        echo "Missing value for --version" >&2
        exit 1
      fi
      APP_VERSION="$2"
      shift 2
      ;;
    --build)
      if [[ $# -lt 2 ]]; then
        echo "Missing value for --build" >&2
        exit 1
      fi
      APP_BUILD="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: macos/scripts/package.sh [--dmg] [--version <semver>] [--build <number>]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! "$APP_VERSION" =~ ^[0-9]+(\.[0-9]+){1,2}(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid --version: $APP_VERSION" >&2
  exit 1
fi

if [[ ! "$APP_BUILD" =~ ^[0-9]+(\.[0-9]+)*$ ]]; then
  echo "Invalid --build: $APP_BUILD" >&2
  exit 1
fi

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

echo "Generating Apple-grid AppIcon.icns..."
ICONSET_DIR="$TMP_DIR/AppIcon.iconset"
MASTER_ICON="$TMP_DIR/AppIcon-1024.png"
mkdir -p "$ICONSET_DIR"

swift - "$ICON_SOURCE" "$MASTER_ICON" <<'SWIFT'
import AppKit
import Foundation

let args = CommandLine.arguments
let srcURL = URL(fileURLWithPath: args[1])
let outURL = URL(fileURLWithPath: args[2])

guard let srcImage = NSImage(contentsOf: srcURL),
      let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: 1024,
        pixelsHigh: 1024,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
      ),
      let ctx = NSGraphicsContext(bitmapImageRep: rep)
else {
  fputs("Failed to initialize icon canvas.\n", stderr)
  exit(1)
}

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = ctx
let cg = ctx.cgContext
cg.clear(CGRect(x: 0, y: 0, width: 1024, height: 1024))

// Apple macOS icon grid: 824x824 artwork centered on 1024x1024 canvas with ambient shadow.
let iconRect = CGRect(x: 100, y: 100, width: 824, height: 824)
let squircle = CGPath(roundedRect: iconRect, cornerWidth: 185, cornerHeight: 185, transform: nil)

cg.saveGState()
cg.setShadow(
  offset: CGSize(width: 0, height: -12),
  blur: 22,
  color: CGColor(red: 0, green: 0, blue: 0, alpha: 0.28)
)
cg.addPath(squircle)
cg.setFillColor(CGColor(red: 0.01, green: 0.52, blue: 0.78, alpha: 1))
cg.fillPath()
cg.restoreGState()

cg.saveGState()
cg.addPath(squircle)
cg.clip()
srcImage.draw(in: iconRect, from: .zero, operation: .sourceOver, fraction: 1.0)
cg.restoreGState()

// Subtle 1.5 px inner rim highlight for crisp separation on dark/light Dock surfaces.
cg.saveGState()
cg.addPath(squircle)
cg.clip()
cg.addPath(squircle)
cg.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.22))
cg.setLineWidth(3)
cg.strokePath()
cg.restoreGState()

NSGraphicsContext.restoreGraphicsState()

guard let png = rep.representation(using: .png, properties: [:]) else {
  fputs("Failed to encode PNG.\n", stderr)
  exit(1)
}
try png.write(to: outURL)
SWIFT

for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$MASTER_ICON" --out "$ICONSET_DIR/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$MASTER_ICON" --out "$ICONSET_DIR/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET_DIR" -o "$RESOURCES_DIR/AppIcon.icns"

cat >"$CONTENTS_DIR/Info.plist" <<PLIST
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
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${APP_BUILD}</string>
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
plutil -lint "$CONTENTS_DIR/Info.plist" >/dev/null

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
