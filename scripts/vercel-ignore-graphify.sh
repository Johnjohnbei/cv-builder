#!/bin/sh
# Vercel ignoreCommand : code 0 = sauter le build, 1 = construire.
# Saute un build si tous les fichiers changes depuis le dernier deploiement reussi
# (VERCEL_GIT_PREVIOUS_SHA, sinon le parent) sont sous graphify-out/.
# Base absente (premier commit, clone trop court) ou diff vide : on construit.
base=${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}
git rev-parse --verify -q "$base^{commit}" >/dev/null || exit 1
files=$(git diff --name-only "$base" HEAD) || exit 1
[ -n "$files" ] || exit 1
echo "$files" | grep -qv "^graphify-out/" && exit 1
exit 0
