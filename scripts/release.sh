#!/usr/bin/env bash
# Stage the files to publish, then run scripts/release.sh "commit message".
# Run without arguments to publish an existing commit or retry an interrupted release.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
repo=$PWD
github=https://github.com/tuanlyphong/anime_tui.git
aur=ssh://aur@aur.archlinux.org/anime_tui.git

die() { echo "$*" >&2; exit 1; }
[[ $# -le 1 && ${1:-} != -* ]] || die "Usage: $0 [commit message for staged files]"
[[ $(git branch --show-current) == master ]] || die "Release from master."
[[ $(git rev-parse --is-shallow-repository) == false ]] || die "Full history is required for pkgver."
case $(git remote get-url --push origin) in
    "$github"|git@github.com:tuanlyphong/anime_tui.git) ;;
    *) die "Unexpected GitHub origin." ;;
esac
git diff --quiet || die "Unstaged changes. Stage the files to release first."
git diff --cached --check
if (( $# )); then
    git commit -m "$1"
else
    git diff --cached --quiet || die "Provide a commit message for staged changes."
fi
sha=$(git rev-parse HEAD)
version="r$(git rev-list --count HEAD).g$(git rev-parse --short HEAD)"

mkdir -p out
work=$(mktemp -d "$repo/out/release.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
quiet() {
    "$@" >"$work/log" 2>&1 || { tail -n 40 "$work/log" >&2; exit 1; }
}
git clone -q "$aur" "$work/aur"
cd "$work/aur"
sed -Ei "/^source=/s/\\.git(#commit=[0-9a-f]+)?/.git#commit=$sha/" PKGBUILD

# Build the exact commit locally before publishing either repository.
echo "Building anime_tui $version…"
git clone -q --mirror "$repo" anime_tui
git -C anime_tui remote set-url origin "$github"
quiet makepkg --holdver --noconfirm
makepkg --printsrcinfo > .SRCINFO
grep -Fq "source = git+$github#commit=$sha" .SRCINFO || die "AUR source pin mismatch."
grep -Fq "pkgver = $version" .SRCINFO || die "Unexpected AUR version."
[[ $(git -C src/anime_tui rev-parse HEAD) == "$sha" ]] || die "Wrong source checkout."
[[ -s $(makepkg --packagelist) ]] || die "Missing package."
echo "Testing $version…"
(cd src/anime_tui && quiet node --test --test-concurrency=1 test/*.test.js)
tail -n 8 "$work/log"
git diff --check
if ! git diff --quiet -- PKGBUILD .SRCINFO; then
    git commit -qm "Release anime_tui $version" -- PKGBUILD .SRCINFO
fi
git -C "$repo" push origin "$sha:refs/heads/master"
git push origin HEAD:refs/heads/master
echo "Published $version: GitHub $sha, AUR $(git rev-parse --short HEAD)"
