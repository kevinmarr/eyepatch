#!/bin/bash
# Rebuild in a fresh directory so a preview can never overwrite the approved film.
set -euo pipefail
cd "$(dirname "$0")"
project=$PWD
case "${1:-preview}" in
  master) fps=60 ;;
  x) fps=30 ;;
  preview|verify|audio) ;;
  *) echo "Usage: $0 [preview|verify|master|x|audio]" >&2; exit 2 ;;
esac
mkdir -p build
out=$(mktemp -d "$project/build/${1:-preview}.XXXXXXXX")
echo "Working in $out"
cp -R source/. "$out/"
cd "$out"
compile() { swiftc -O -suppress-warnings "$1.swift" -o "$2"; }
case "${1:-preview}" in
  preview)
    node CameraCheck.cjs
    node render.cjs
    ;;
  verify)
    node CameraCheck.cjs
    compile verify verify
    ./verify "$project/Eyepatch-Master-1080p60.mp4" 60
    ./verify "$project/Eyepatch-X-1080p30.mp4" 30
    ;;
  audio)
    node sound.cjs
    compile Extract extract
    ./extract assets/backbeat.m4a Song.f32
    python3 Arrange.py
    ;;
  master|x)
    node CameraCheck.cjs
    compile encode encode
    compile mux mux
    compile verify verify
    node render.cjs "$fps"
    ./mux
    ./verify Eyepatch.mp4 "$fps"
    ;;
esac
echo "Finished in $out"
