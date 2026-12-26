#!/usr/bin/env bash
set -euo pipefail

# Verified 1-line macOS Apple Silicon installer for Orbis Desktop:
#   curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash

REPO="Gariqz/Orbis"
BUNDLE_ID="com.t3tools.t3code.tauri"
TARGET_APP="/Applications/Orbis.app"
STAGING_APP="/Applications/Orbis.app.new"
BACKUP_APP="/Applications/Orbis.app.prev.$$"

log() {
  printf '==> %s\n' "$1"
}

fail() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

OS="$(uname -s)"
if [[ "$OS" != "Darwin" ]]; then
  fail "This installer only supports macOS (detected OS: ${OS}). See https://github.com/${REPO}/releases/latest for other platforms."
fi

ARCH="$(uname -m)"
if [[ "$ARCH" == "x86_64" ]]; then
  fail "Intel Macs (x86_64) are not supported by the prebuilt Orbis Apple Silicon DMG. Orbis currently ships prebuilt macOS installers for Apple Silicon (arm64) only."
fi
if [[ "$ARCH" != "arm64" ]]; then
  fail "Unsupported macOS architecture: ${ARCH} (expected arm64)."
fi

for cmd in curl shasum hdiutil ditto xattr osascript open awk sed mktemp; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    fail "Required macOS tool '${cmd}' was not found."
  fi
done

if [[ ! -x /usr/libexec/PlistBuddy ]]; then
  fail "Required macOS tool '/usr/libexec/PlistBuddy' was not found."
fi

if [[ -n "${ORBIS_VERSION:-}" ]]; then
  VER="${ORBIS_VERSION#v}"
  log "Using requested Orbis version: v${VER}"
else
  log "Checking latest Orbis release from GitHub..."
  LATEST_JSON="$(curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/${REPO}/releases/latest")" \
    || fail "Could not query GitHub Releases for ${REPO}."
  TAG_NAME="$(printf '%s' "$LATEST_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [[ -z "$TAG_NAME" ]]; then
    fail "Could not determine latest release tag from GitHub API response. Set ORBIS_VERSION=x.y.z to specify a version."
  fi
  VER="${TAG_NAME#v}"
  log "Latest release: v${VER}"
fi

TAG="v${VER}"
DMG_NAME="Orbis-Rust-${VER}-arm64.dmg"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
DMG_URL="${BASE_URL}/${DMG_NAME}"
SUMS_URL="${BASE_URL}/SHA256SUMS.txt"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orbis-install.XXXXXX")"
MOUNT_POINT=""
DEV_ENTRY=""

cleanup() {
  if [[ -n "${DEV_ENTRY:-}" ]]; then
    /usr/bin/hdiutil detach "$DEV_ENTRY" -quiet >/dev/null 2>&1 \
      || /usr/bin/hdiutil detach -force "$DEV_ENTRY" -quiet >/dev/null 2>&1 \
      || true
  fi
  if [[ -e "$STAGING_APP" ]]; then
    rm -rf "$STAGING_APP" >/dev/null 2>&1 || true
  fi
  if [[ -n "${TMP_DIR:-}" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

SUMS_PATH="${TMP_DIR}/SHA256SUMS.txt"
DMG_PATH="${TMP_DIR}/${DMG_NAME}"
ATTACH_PLIST="${TMP_DIR}/attach.plist"

log "Downloading SHA256SUMS.txt..."
curl -fsSL "$SUMS_URL" -o "$SUMS_PATH" || fail "Failed to download ${SUMS_URL}."

EXPECTED_SHA="$(
  awk -v target="$DMG_NAME" '
    {
      gsub(/\r$/, "", $0)
      if ($1 ~ /^[0-9A-Fa-f]{64}$/ && NF >= 2) {
        fname = $2
        sub(/^\*/, "", fname)
        sub(/^.*\//, "", fname)
        if (fname == target) {
          print tolower($1)
          exit
        }
      }
      if ($1 == "SHA256" && $3 == "=") {
        fname = $2
        sub(/^\(/, "", fname)
        sub(/\)$/, "", fname)
        sub(/^.*\//, "", fname)
        if (fname == target && $4 ~ /^[0-9A-Fa-f]{64}$/) {
          print tolower($4)
          exit
        }
      }
    }
  ' "$SUMS_PATH"
)"

if [[ ! "$EXPECTED_SHA" =~ ^[0-9a-f]{64}$ ]]; then
  fail "Could not find a valid SHA-256 entry for ${DMG_NAME} in SHA256SUMS.txt."
fi

log "Downloading ${DMG_NAME}..."
if [[ -t 1 ]]; then
  curl -fL --progress-bar "$DMG_URL" -o "$DMG_PATH" || fail "Failed to download ${DMG_URL}."
else
  curl -fsSL "$DMG_URL" -o "$DMG_PATH" || fail "Failed to download ${DMG_URL}."
fi

log "Verifying SHA-256 checksum..."
ACTUAL_SHA="$(shasum -a 256 "$DMG_PATH" | awk '{print tolower($1)}')"
if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
  fail "SHA-256 checksum mismatch for ${DMG_NAME}! Expected ${EXPECTED_SHA}, got ${ACTUAL_SHA}."
fi
log "Checksum verified."

if pgrep -x "Orbis" >/dev/null 2>&1 || pgrep -x "t3-code-tauri" >/dev/null 2>&1; then
  log "Closing running Orbis instance..."
  osascript -e "tell application id \"${BUNDLE_ID}\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 25); do
    if ! pgrep -x "Orbis" >/dev/null 2>&1 && ! pgrep -x "t3-code-tauri" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
  done
fi

DB_PATH="${HOME}/.t3/userdata/statev2.sqlite"
if [[ -f "$DB_PATH" ]]; then
  TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
  DB_BACKUP="${DB_PATH}.bak.${TIMESTAMP}"
  log "Backing up state database to ${DB_BACKUP}..."
  ESCAPED_DB_BACKUP="${DB_BACKUP//\\/\\\\}"
  ESCAPED_DB_BACKUP="${ESCAPED_DB_BACKUP//\"/\\\"}"
  if ! command -v sqlite3 >/dev/null 2>&1 || ! sqlite3 "$DB_PATH" ".backup \"${ESCAPED_DB_BACKUP}\"" >/dev/null 2>&1; then
    cp -p "$DB_PATH" "$DB_BACKUP"
  fi
  (ls -1t "${DB_PATH}".bak.20* 2>/dev/null || true) | tail -n +3 | while IFS= read -r old_backup; do
    [[ -n "$old_backup" ]] && rm -f "$old_backup"
  done
fi

log "Mounting ${DMG_NAME}..."
hdiutil attach -nobrowse -readonly -plist "$DMG_PATH" > "$ATTACH_PLIST" \
  || fail "Failed to mount ${DMG_NAME}."

i=0
while /usr/libexec/PlistBuddy -c "Print :system-entities:${i}" "$ATTACH_PLIST" >/dev/null 2>&1; do
  mp="$(/usr/libexec/PlistBuddy -c "Print :system-entities:${i}:mount-point" "$ATTACH_PLIST" 2>/dev/null || true)"
  de="$(/usr/libexec/PlistBuddy -c "Print :system-entities:${i}:dev-entry" "$ATTACH_PLIST" 2>/dev/null || true)"
  if [[ -n "$mp" && -n "$de" ]]; then
    MOUNT_POINT="$mp"
    DEV_ENTRY="$de"
    break
  fi
  i=$((i + 1))
done

if [[ -z "$MOUNT_POINT" || -z "$DEV_ENTRY" ]]; then
  fail "Failed to parse mount-point and dev-entry from hdiutil attach output."
fi

SOURCE_APP="${MOUNT_POINT}/Orbis.app"
if [[ ! -d "$SOURCE_APP" ]]; then
  fail "Expected Orbis.app inside mounted DMG at ${SOURCE_APP}."
fi

if [[ ! -w /Applications ]]; then
  fail "/Applications is not writable by the current user. Re-run with appropriate permissions."
fi

log "Installing Orbis.app to /Applications..."
rm -rf "$STAGING_APP"
ditto "$SOURCE_APP" "$STAGING_APP" || fail "Failed to copy Orbis.app to ${STAGING_APP}."

if [[ -e "$TARGET_APP" ]]; then
  rm -rf "$BACKUP_APP"
  mv "$TARGET_APP" "$BACKUP_APP" || fail "Failed to move existing ${TARGET_APP} aside."
  if ! mv "$STAGING_APP" "$TARGET_APP"; then
    mv "$BACKUP_APP" "$TARGET_APP" >/dev/null 2>&1 || true
    fail "Failed to move staged ${STAGING_APP} into ${TARGET_APP}; previous version restored."
  fi
  rm -rf "$BACKUP_APP"
else
  mv "$STAGING_APP" "$TARGET_APP" || fail "Failed to move staged ${STAGING_APP} into ${TARGET_APP}."
fi

log "Clearing macOS quarantine attributes..."
xattr -cr "$TARGET_APP"

log "Detaching disk image..."
hdiutil detach "$DEV_ENTRY" -quiet >/dev/null 2>&1 \
  || hdiutil detach -force "$DEV_ENTRY" -quiet >/dev/null 2>&1 \
  || true
DEV_ENTRY=""

log "Launching Orbis..."
open "$TARGET_APP"
log "Orbis v${VER} installed successfully!"
