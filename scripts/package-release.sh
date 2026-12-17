#!/usr/bin/env bash
# Assembles the files that go on a GitHub release into <outdir>: the installer with the version
# baked in, the CLI, the compose files, the unit, the example config and SHA256SUMS.
# usage: scripts/package-release.sh <version> <outdir>
set -euo pipefail

version="${1:?usage: package-release.sh <version> <outdir>}"
out="${2:?usage: package-release.sh <version> <outdir>}"
root="$(cd "$(dirname "$0")/.." && pwd)"

rm -rf "$out"
mkdir -p "$out"
cp "$root"/deploy/{wb-controller,docker-compose.yml,docker-compose.audio.yml,docker-compose.camera.yml,wb-controller.service,wb-controller-update.service,wb-controller-update.timer} "$out/"
cp "$root/config.example.json" "$out/"
sed "s|^BAKED_VERSION=.*|BAKED_VERSION=\"${version#v}\"|" "$root/deploy/install.sh" >"$out/install.sh"
chmod 0755 "$out/install.sh" "$out/wb-controller"
(cd "$out" && sha256sum -- * >SHA256SUMS)
echo "packaged ${version#v} in $out"
