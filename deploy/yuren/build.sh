#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -n "$(git status --porcelain)" ]]; then
    echo 'Commit or isolate local changes before building the release image.' >&2
    exit 1
fi
revision=$(git rev-parse HEAD)
ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
pnpm --filter @infinite-canvas/web typecheck
pnpm --filter @infinite-canvas/web build
mkdir "$ctx/dist"
cp -R apps/web/dist/assets apps/web/dist/models apps/web/dist/icons apps/web/dist/index.html apps/web/dist/logo.svg apps/web/dist/web-init.js "$ctx/dist/"
cp deploy/yuren/{Dockerfile,nginx.conf} LICENSE "$ctx/"
[[ "$(git rev-parse HEAD)" == "$revision" && -z "$(git status --porcelain)" ]]
docker buildx build --platform linux/amd64 --load --provenance=false \
    --build-arg "REVISION=$revision" --tag "yuren/infinite-canvas:$revision" "$ctx"
echo "CANVAS_REVISION=$revision"
