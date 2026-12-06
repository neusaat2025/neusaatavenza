#!/usr/bin/env bash
# Rebuild the local llama_flutter_android fork from the pub cache plus our patch.
#
# The fork adds one thing: a `grammar` field on `ChatRequest`, wired through
# Pigeon and JNI to `llama_sampler_init_grammar`. llama.cpp's grammar engine is
# already compiled into the plugin's binary; 0.2.6 simply gives Dart no way to
# reach it, and without constrained decoding a small model's structured output
# is a coin toss.
#
# The working copy is 28 MB and 1,600 files, almost all of it vendored
# llama.cpp, so it is gitignored and rebuilt from here rather than committed.
# What is committed is the patch, which is five files and under seventy lines.
#
# Usage:  bash scripts/apply-llama-fork.sh
set -euo pipefail

VERSION="0.2.6"
PATCH="patches/llama_flutter_android-${VERSION}-grammar.patch"
DEST="third_party/llama_flutter_android"

# Windows and Linux/macOS put the pub cache in different places.
if [ -n "${PUB_CACHE:-}" ]; then
  CACHE="$PUB_CACHE"
elif [ -d "$HOME/AppData/Local/Pub/Cache" ]; then
  CACHE="$HOME/AppData/Local/Pub/Cache"
else
  CACHE="$HOME/.pub-cache"
fi
SRC="$CACHE/hosted/pub.dev/llama_flutter_android-${VERSION}"

if [ ! -d "$SRC" ]; then
  echo "Not in the pub cache: $SRC" >&2
  echo "Run 'flutter pub get' in apps/mobile first, without pubspec_overrides.yaml." >&2
  exit 1
fi
[ -f "$PATCH" ] || { echo "Missing patch: $PATCH" >&2; exit 1; }

echo "Copying $SRC -> $DEST"
rm -rf "$DEST"
mkdir -p "$DEST"
# .cxx is several hundred megabytes of stale NDK output; example/ and build/ are
# not needed to consume the plugin as a path dependency.
( cd "$SRC" && tar cf - --exclude='./android/.cxx' --exclude='./android/build' --exclude='./example' . ) \
  | ( cd "$DEST" && tar xf - )

# --binary because every file in this package uses CRLF. Without it GNU
# patch on Windows rejects every hunk with "different line endings", and
# the failure looks like a stale patch rather than a newline problem.
echo "Applying $PATCH"
patch -p1 --binary -d "$DEST" < "$PATCH"

cat <<'NEXT'

Done. Next:

  1. apps/mobile/pubspec_overrides.yaml must contain:

       dependency_overrides:
         llama_flutter_android:
           path: ../../third_party/llama_flutter_android

  2. cd apps/mobile && flutter pub get
  3. flutter test test/ai_grammar_wire_test.dart     # host: proves the wire
  4. flutter run -d <device>                          # device: proves the sampler

Step 4 needs a real Android device. The plugin pins abiFilters to arm64-v8a, so
the x86_64 emulator cannot load the native library without also adding x86_64
there — and an emulator would prove correctness only, never speed or heat.
NEXT
