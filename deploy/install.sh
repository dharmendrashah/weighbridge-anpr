#!/usr/bin/env bash
# Installs, updates or repairs the weighbridge hardware controller on an edge device
# (Linux with systemd). One command, safe to run again:
#
#   curl -fsSL https://github.com/dharmendrashah/weighbridge-anpr/releases/latest/download/install.sh | sudo bash
#
# Optional environment (pass after sudo, e.g. `sudo WB_CONFIG=/tmp/config.json bash`):
#   WB_VERSION               install this version instead of the one this script belongs to
#   WB_CONFIG                a ready config.json to install on a first install (the service then starts)
#   WB_FORCE=--force         update even while a vehicle cycle is running
#   WB_AUTO_UPDATE=0         do not turn on the auto-update (wb-controller auto-update on|off)
#   WB_SKIP_DOCKER_INSTALL=1 fail instead of installing Docker when it is missing
#   GHCR_USER, GHCR_TOKEN    registry login, only if the image is private
#   WB_REPO, WB_IMAGE, WB_HOME   other repository, image or install directory
#   WB_SOURCE_DIR, WB_SKIP_PULL  tests: take release files from a directory, use the local image
set -euo pipefail

BAKED_VERSION="__VERSION__"
TMP=""
UNIT_DIR=/etc/systemd/system
CLI_PATH=/usr/local/bin/wb-controller

say() { echo "==> $*"; }
die() { echo "install.sh: $*" >&2; exit 1; }

main() {
  local repo="${WB_REPO:-dharmendrashah/weighbridge-anpr}"
  local home="${WB_HOME:-/opt/wb-controller}"
  local image="${WB_IMAGE:-}" version="${WB_VERSION:-$BAKED_VERSION}" fresh=1

  [ "$(id -u)" -eq 0 ] || die "run as root: curl -fsSL <url> | sudo bash"
  [ "$(uname -s)" = Linux ] || die "Linux only"
  command -v systemctl >/dev/null || die "systemd is required"
  command -v curl >/dev/null || die "curl is required"
  case "$(uname -m)" in x86_64 | amd64 | aarch64 | arm64) ;; *) die "unsupported CPU $(uname -m): the image is amd64 and arm64" ;; esac

  if [ -f "$home/.env" ]; then
    fresh=""
    [ -n "${WB_REPO:-}" ] || repo="$(sed -n 's/^WB_REPO=//p' "$home/.env" | tail -n1)"
    [ -n "$image" ] || image="$(sed -n 's/^WB_IMAGE=//p' "$home/.env" | tail -n1)"
  fi
  if [ -z "$image" ]; then
    local owner="${repo%%/*}"
    image="ghcr.io/$(echo "$owner" | tr '[:upper:]' '[:lower:]')/wb-hardware-controller"
  fi

  if [ "$version" = "__VERSION__" ]; then
    local url
    url="$(curl -fsSIL -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest")" || die "cannot reach GitHub"
    case "$url" in */releases/tag/*) version="$(basename "$url")" ;; *) die "no release found in $repo" ;; esac
  fi
  version="${version#v}"

  install_docker
  if [ -n "${GHCR_TOKEN:-}" ]; then
    echo "$GHCR_TOKEN" | docker login ghcr.io -u "${GHCR_USER:?set GHCR_USER with GHCR_TOKEN}" --password-stdin
  fi

  if [ -n "$fresh" ]; then say "controller $version, fresh install"; else say "controller $version, update"; fi
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  local tmp="$TMP"
  fetch_assets "$repo" "$version" "$tmp"

  if [ -z "${WB_SKIP_PULL:-}" ]; then
    say "pulling $image:$version"
    docker pull "$image:$version" </dev/null || die "cannot pull $image:$version. If the image is private, set GHCR_USER and GHCR_TOKEN"
  else
    docker image inspect "$image:$version" >/dev/null 2>&1 || die "image $image:$version is not present"
  fi

  local first_update_timer=""
  [ -f "$UNIT_DIR/wb-controller-update.timer" ] || first_update_timer=1
  install_files "$home" "$tmp"
  if [ -n "$fresh" ]; then
    printf 'WB_REPO=%s\nWB_IMAGE=%s\nWB_VERSION=%s\nWB_PREVIOUS=\nWB_HTTP_PORT=8000\n' \
      "$repo" "$image" "$version" >"$home/.env"
  fi
  install_config "$home" "$tmp"

  systemctl daemon-reload
  systemctl try-restart wb-controller-update.timer || true
  systemctl enable wb-controller >/dev/null
  if [ -n "$first_update_timer" ] && [ "${WB_AUTO_UPDATE:-1}" != 0 ]; then
    systemctl enable --now wb-controller-update.timer >/dev/null
  fi

  if [ -z "$fresh" ]; then
    say "switching the running controller to $version"
    "$CLI_PATH" _switch "$version" "${WB_FORCE:-}"
  elif [ -n "${WB_CONFIG:-}" ]; then
    say "starting"
    "$CLI_PATH" start
  else
    cat <<MSG

Installed, not started yet: config.json still has the example values.
  1. wb-controller config      (set the ADAM, LED, kiosk addresses and the passwords)
  2. wb-controller start

MSG
  fi

  cat <<MSG
Done. It starts by itself when the host boots.
  wb-controller status | logs -f | tui | update | rollback | config | restart | auto-update | uninstall
New releases are installed by itself when no vehicle cycle is running (wb-controller auto-update off to stop that).
MSG
  if [ -n "$fresh" ] && [ -z "${WB_CONFIG:-}" ]; then
    echo "ANPR bearer token (auth.anprToken): $(sed -n 's/.*"anprToken": *"\([^"]*\)".*/\1/p' "$home/config/config.json")"
  fi
}

install_docker() {
  if ! command -v docker >/dev/null; then
    [ -z "${WB_SKIP_DOCKER_INSTALL:-}" ] || die "docker is not installed"
    say "installing Docker (get.docker.com)"
    curl -fsSL https://get.docker.com | sh
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  docker compose version >/dev/null 2>&1 || die "the docker compose plugin is missing: install docker-compose-plugin and run this again"
}

fetch_assets() {
  local repo="$1" version="$2" tmp="$3" name
  local base="https://github.com/$repo/releases/download/v$version"
  local names=(wb-controller docker-compose.yml docker-compose.audio.yml docker-compose.camera.yml wb-controller.service wb-controller-update.service wb-controller-update.timer config.example.json)
  if [ -n "${WB_SOURCE_DIR:-}" ]; then
    for name in "${names[@]}"; do cp "$WB_SOURCE_DIR/$name" "$tmp/$name"; done
    return 0
  fi
  say "downloading release files"
  for name in "${names[@]}" SHA256SUMS; do
    curl -fsSL --retry 3 -o "$tmp/$name" "$base/$name" </dev/null || die "cannot download $base/$name"
  done
  (cd "$tmp" && sha256sum --check --ignore-missing --quiet SHA256SUMS) || die "checksum mismatch"
}

install_files() {
  local home="$1" tmp="$2"
  mkdir -p "$home/config"
  install -m 0644 "$tmp/docker-compose.yml" "$tmp/docker-compose.audio.yml" "$tmp/docker-compose.camera.yml" "$home/"
  install -m 0644 "$tmp/wb-controller.service" "$tmp/wb-controller-update.service" "$tmp/wb-controller-update.timer" "$UNIT_DIR/"
  # New file, then rename: an update runs from the old copy of this script.
  sed "s|^WB_HOME_DEFAULT=.*|WB_HOME_DEFAULT=$home|" "$tmp/wb-controller" >"$CLI_PATH.new"
  chmod 0755 "$CLI_PATH.new"
  mv -f "$CLI_PATH.new" "$CLI_PATH"
  install -m 0644 "$tmp/config.example.json" "$home/config/config.example.json"
}

install_config() {
  local home="$1" tmp="$2" file="$1/config/config.json" token
  if [ ! -f "$file" ]; then
    if [ -n "${WB_CONFIG:-}" ]; then
      cp "$WB_CONFIG" "$file"
    else
      token="$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
      sed "s|\"anprToken\": \"change-me\"|\"anprToken\": \"$token\"|" "$tmp/config.example.json" >"$file"
    fi
  fi
  chown 1000:1000 "$file"
  chmod 600 "$file"
}

main "$@"
