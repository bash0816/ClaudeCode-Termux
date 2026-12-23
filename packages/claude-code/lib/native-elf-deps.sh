#!/bin/sh
# Checks the dependencies of the native-elf launcher.
#
# Prints nothing and exits 0 when every dependency is present. Otherwise it
# lists the missing items on stderr, prints one pkg install line, and exits 1.
# Nothing is installed automatically.
#
# Environment:
#   PREFIX     Termux prefix (default /data/data/com.termux/files/usr)
#   MAGI_NODE  node command to check (default node)
#   MAGI_ENV   when unset or empty, termux-open-url is required;
#              when set, a missing termux-open-url only prints a warning

PREFIX_DIR="${PREFIX:-/data/data/com.termux/files/usr}"
NODE_CMD="${MAGI_NODE:-node}"
LOADER="${PREFIX_DIR}/glibc/lib/ld-linux-aarch64.so.1"

missing_items=""
pkgs=""
loader_missing=0

has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

add_pkg() {
  case " ${pkgs} " in
    *" $1 "*) ;;
    *) pkgs="${pkgs:+${pkgs} }$1" ;;
  esac
}

# $1: name shown in the list, $2: Termux package that provides it
add_missing() {
  missing_items="${missing_items}  - $1
"
  add_pkg "$2"
}

# Returns 0 when $1 is an aarch64 ELF file: bytes 0-3 are 7f 45 4c 46 and
# e_machine (bytes 18-19, little-endian) is b7 00 (EM_AARCH64).
# Falls back to an existence check (the caller has already checked that) when
# od or head is unavailable.
is_aarch64_elf() {
  if ! has_cmd od || ! has_cmd head; then
    return 0
  fi
  hdr="$(head -c 20 "$1" 2>/dev/null | od -An -tx1 2>/dev/null)"
  set -- $hdr
  [ "$1" = 7f ] && [ "$2" = 45 ] && [ "$3" = 4c ] && [ "$4" = 46 ] \
    && [ "${19:-}" = b7 ] && [ "${20:-}" = 00 ]
}

if [ -f "$LOADER" ] && is_aarch64_elf "$LOADER"; then
  :
else
  loader_missing=1
  add_missing "glibc loader (${LOADER})" glibc
fi

if ! has_cmd rg; then
  add_missing rg ripgrep
fi

if ! has_cmd bash; then
  add_missing bash bash
fi

if ! has_cmd "$NODE_CMD"; then
  add_missing "$NODE_CMD" nodejs
fi

if [ -z "${MAGI_ENV:-}" ]; then
  if ! has_cmd termux-open-url; then
    add_missing termux-open-url termux-tools
  fi
elif ! has_cmd termux-open-url; then
  echo "[claude-code] termux-open-url not found; URL opening unavailable" >&2
fi

if [ -z "$missing_items" ]; then
  exit 0
fi

if [ "$loader_missing" = 1 ]; then
  install_line="pkg install glibc-repo && pkg install ${pkgs}"
else
  install_line="pkg install ${pkgs}"
fi

{
  echo "[native-elf] 依存パッケージが不足しています / Missing dependencies:"
  printf '%s' "$missing_items"
  echo "次のコマンドで導入してください / Install with:"
  echo "  ${install_line}"
} >&2
exit 1
