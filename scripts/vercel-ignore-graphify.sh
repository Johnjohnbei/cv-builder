#!/bin/sh
# Vercel ignoreCommand : code 0 = sauter le build, 1 = construire.
# Saute un commit dont tous les fichiers sont sous graphify-out/ (graphe regenere).
# Sans parent (premier commit, clone trop court) ou diff vide : on construit.
git rev-parse --verify -q HEAD^ >/dev/null || exit 1
files=$(git diff --name-only HEAD^ HEAD) || exit 1
[ -n "$files" ] || exit 1
echo "$files" | grep -qv "^graphify-out/" && exit 1
exit 0
