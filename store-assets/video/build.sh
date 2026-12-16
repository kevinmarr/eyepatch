#!/bin/bash
# Rebuild in a fresh directory so a preview can never overwrite the approved film.
set -euo pipefail
cd "$(dirname "$0")"
project=$PWD
scale=1
case "${1:-preview}" in
  master) fps=60; scale=2 ;;
  web) fps=60 ;;
  x) fps=30 ;;
  posters|preview|verify|audio) ;;
  *) echo "Usage: $0 [posters|preview|verify|master|web|x|audio]" >&2; exit 2 ;;
esac
mkdir -p build
out=$(mktemp -d "$project/build/${1:-preview}.XXXXXXXX")
echo "Working in $out"
cp -R source/. "$out/"
cd "$out"
compile() { swiftc -O -suppress-warnings "$1.swift" -o "$2"; }
case "${1:-preview}" in
  posters)
    node render.cjs poster 1
    node render.cjs poster 2
    ;;
  preview)
    node CameraCheck.cjs
    node render.cjs
    ;;
  verify)
    node CameraCheck.cjs
    compile verify verify
    ./verify "$project/Eyepatch-Master-4K60.mp4" 60 2
    ./verify "$project/Eyepatch-Web-1080p60.mp4" 60 1
    ./verify "$project/Eyepatch-X-1080p30.mp4" 30 1
    ;;
  audio)
    node sound.cjs
    compile Extract extract
    ./extract assets/backbeat.m4a Song.f32
    python3 Arrange.py
    ;;
  master|web|x)
    node CameraCheck.cjs
    compile encode encode
    compile mux mux
    compile verify verify
    node render.cjs "$fps" "$scale"
    ./mux
    ./verify Eyepatch.mp4 "$fps" "$scale"
    ;;
esac
echo "Finished in $out"
