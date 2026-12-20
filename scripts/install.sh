#!/usr/bin/env bash
# AirPilot macOS / Linux one-line installer.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.sh | bash
# Options via env:
#   AIRPILOT_VERSION=latest | v0.1.0
#   AIRPILOT_GH_MIRROR=https://gh-proxy.com   (optional China mainland mirror)
#   AIRPILOT_DRY_RUN=1                        (preview actions without modifying system)
set -euo pipefail

REPO="${AIRPILOT_REPO:-li-xiu-qi/AirPilot}"
VERSION="${AIRPILOT_VERSION:-latest}"
MIRROR="${AIRPILOT_GH_MIRROR:-}"
DRY_RUN="${AIRPILOT_DRY_RUN:-0}"
SKIP_SETUP="${AIRPILOT_SKIP_SETUP:-0}"

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --china-mirror) MIRROR="${MIRROR:-https://gh-proxy.com}" ;;
    --skip-setup) SKIP_SETUP=1 ;;
  esac
done

resolve_url() {
  local url="$1"
  if [ -n "$MIRROR" ]; then
    echo "${MIRROR%/}/$url"
  else
    echo "$url"
  fi
}

OS="$(uname -s)"
case "$OS" in
  Darwin) ASSET_GLOB="mac-arm64.dmg" ;;
  Linux)  ASSET_GLOB="linux-x86_64.AppImage" ;;
  *) echo "Unsupported OS: $OS (use scripts/install.ps1 on Windows)" >&2; exit 1 ;;
esac

API_URL="https://api.github.com/repos/$REPO/releases/latest"
if [ "$VERSION" != "latest" ]; then
  API_URL="https://api.github.com/repos/$REPO/releases/tags/$VERSION"
fi

echo "[AirPilot] OS: $OS | Repo: $REPO | Version: $VERSION"
[ -n "$MIRROR" ] && echo "[AirPilot] Mirror: $MIRROR"

if [ "$DRY_RUN" = "1" ]; then
  SAMPLE_TAG="${VERSION}"
  [ "$SAMPLE_TAG" = "latest" ] && SAMPLE_TAG="v0.1.0"
  VER_NUM="${SAMPLE_TAG#v}"
  RAW_URL="https://github.com/$REPO/releases/download/$SAMPLE_TAG/AirPilot-$VER_NUM-$ASSET_GLOB"
  echo "[DryRun] Would query   : $API_URL"
  echo "[DryRun] Would download: $(resolve_url "$RAW_URL")"
  if [ "$OS" = "Darwin" ]; then
    echo "[DryRun] Would mount DMG and copy AirPilot.app to /Applications/"
  else
    echo "[DryRun] Would install executable AppImage to \$HOME/.local/bin/airpilot"
  fi
  echo "[DryRun] Done (no changes made)."
  exit 0
fi

CURL_ARGS=(-fsSL -H "User-Agent: AirPilot-Installer")
[ -n "${GITHUB_TOKEN:-}" ] && CURL_ARGS+=(-H "Authorization: Bearer $GITHUB_TOKEN")

JSON="$(curl "${CURL_ARGS[@]}" "$API_URL")"
TAG="$(printf '%s' "$JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
VER_NUM="${TAG#v}"
ASSET_NAME="AirPilot-$VER_NUM-$ASSET_GLOB"
RAW_ASSET_URL="https://github.com/$REPO/releases/download/$TAG/$ASSET_NAME"
RAW_SUM_URL="https://github.com/$REPO/releases/download/$TAG/SHA256SUMS"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "[AirPilot] Downloading $ASSET_NAME ..."
curl "${CURL_ARGS[@]}" -o "$TMP_DIR/$ASSET_NAME" "$(resolve_url "$RAW_ASSET_URL")"

if curl "${CURL_ARGS[@]}" -o "$TMP_DIR/SHA256SUMS" "$(resolve_url "$RAW_SUM_URL")" 2>/dev/null; then
  EXPECTED="$(grep -F "$ASSET_NAME" "$TMP_DIR/SHA256SUMS" | awk '{print $1}' | head -n 1 || true)"
  if [ -n "$EXPECTED" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      ACTUAL="$(sha256sum "$TMP_DIR/$ASSET_NAME" | awk '{print $1}')"
    else
      ACTUAL="$(shasum -a 256 "$TMP_DIR/$ASSET_NAME" | awk '{print $1}')"
    fi
    if [ "$ACTUAL" != "$EXPECTED" ]; then
      echo "[AirPilot] SHA-256 mismatch! expected=$EXPECTED actual=$ACTUAL" >&2
      exit 1
    fi
    echo "[AirPilot] SHA-256 verified OK."
  fi
fi

if [ "$OS" = "Darwin" ]; then
  MNT="$TMP_DIR/mnt"
  mkdir -p "$MNT"
  hdiutil attach "$TMP_DIR/$ASSET_NAME" -nobrowse -quiet -mountpoint "$MNT"
  rm -rf /Applications/AirPilot.app
  cp -R "$MNT/AirPilot.app" /Applications/
  hdiutil detach "$MNT" -quiet || true
  echo "[AirPilot] Installed to /Applications/AirPilot.app"
else
  mkdir -p "$HOME/.local/bin"
  cp "$TMP_DIR/$ASSET_NAME" "$HOME/.local/bin/airpilot"
  chmod +x "$HOME/.local/bin/airpilot"
  echo "[AirPilot] Installed to $HOME/.local/bin/airpilot"
fi

echo "[AirPilot] Done! Next: configure your Vision & Voice models in Settings -> Models, or run local llama.cpp (export HF_ENDPOINT=https://hf-mirror.com in China mainland)."
if [ "$SKIP_SETUP" != "1" ] && [ -t 0 ]; then
  printf "\n[AirPilot] Tip: export DEEPSEEK_API_KEY (or AIRPILOT_VISION_API_KEY / AIRPILOT_REALTIME_API_KEY) in your shell profile so AirPilot reads keys from env without storing plaintext in settings.json.\n"
fi
