#!/usr/bin/env bash
set -euo pipefail
DEST="${1:-backend/dist/runtime/tesseract}"
EXPECTED="5.5.2"
brew install tesseract
VERSION="$(tesseract --version | head -n1 | awk '{print $2}')"
test "$VERSION" = "$EXPECTED"
rm -rf "$DEST" && mkdir -p "$DEST/bin" "$DEST/lib" "$DEST/tessdata" "$DEST/licenses"
cp "$(command -v tesseract)" "$DEST/bin/tesseract"
queue=("$(command -v tesseract)")
seen=""
while ((${#queue[@]})); do
  current="${queue[0]}"; queue=("${queue[@]:1}")
  while IFS= read -r dylib; do
    [[ "$dylib" == /opt/homebrew/* || "$dylib" == /usr/local/* ]] || continue
    [[ "$seen" == *"|$dylib|"* ]] && continue
    seen+="|$dylib|"; cp -L "$dylib" "$DEST/lib/$(basename "$dylib")"; queue+=("$dylib")
  done < <(otool -L "$current" | tail -n +2 | awk '{print $1}')
done
for binary in "$DEST/bin/tesseract" "$DEST/lib/"*.dylib; do
  while IFS= read -r old; do [[ "$old" == /opt/homebrew/* || "$old" == /usr/local/* ]] && install_name_tool -change "$old" "@loader_path/../lib/$(basename "$old")" "$binary" || true; done < <(otool -L "$binary" | tail -n +2 | awk '{print $1}')
done
for lang in eng jpn jpn_vert; do cp "$(brew --prefix tesseract)/share/tessdata/$lang.traineddata" "$DEST/tessdata/"; done
for formula in tesseract leptonica libpng jpeg-turbo libtiff webp openjpeg; do prefix="$(brew --prefix "$formula" 2>/dev/null || true)"; [[ -d "$prefix" ]] && find "$prefix" -maxdepth 2 -iname 'license*' -exec cp {} "$DEST/licenses/${formula}-LICENSE" \; || true; done
TESSDATA_PREFIX="$DEST" "$DEST/bin/tesseract" --list-langs | grep -q jpn_vert
find "$DEST" -type f -print0 | sort -z | xargs -0 shasum -a 256 > "$DEST/SHA256SUMS"
