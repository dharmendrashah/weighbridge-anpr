#!/usr/bin/env bash
# Cuts a release: bumps the version in package.json and src/service.ts, commits, tags vX.Y.Z.
# Pushing the tag starts .github/workflows/release.yml (image + GitHub release).
# usage: scripts/release.sh <X.Y.Z> [--push]
set -euo pipefail

version="${1:?usage: release.sh <X.Y.Z> [--push]}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || { echo "not a semver: $version" >&2; exit 1; }
cd "$(dirname "$0")/.."

[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || { echo "releases are cut from main" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "the working tree is not clean" >&2; exit 1; }
git fetch --quiet origin main --tags
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "main is not in sync with origin/main" >&2; exit 1; }
! git rev-parse -q --verify "refs/tags/v$version" >/dev/null || { echo "tag v$version exists" >&2; exit 1; }

npm version "$version" --no-git-tag-version >/dev/null
sed -i.bak "s|^export const VERSION = '.*';|export const VERSION = '$version';|" src/service.ts
rm -f src/service.ts.bak

npm run lint --silent
npm run typecheck --silent
npm test --silent

git add package.json package-lock.json src/service.ts
git commit -m "release: v$version"
git tag -a "v$version" -m "v$version"
echo "tagged v$version."

if [ "${2:-}" = --push ]; then
  git push origin main "v$version"
else
  echo "push it with: git push origin main v$version"
fi
