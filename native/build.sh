#!/bin/sh
# Builds native/build/printinfo on Linux or macOS. Needs a C compiler and the
# CUPS headers (Arch: cups; Debian/Ubuntu: libcups2-dev).
set -e
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$here/build"
${CC:-cc} -O2 -Wall -o "$here/build/printinfo" "$here/printinfo.c" $(cups-config --cflags --libs 2>/dev/null || echo -lcups)
echo "Built $here/build/printinfo"
