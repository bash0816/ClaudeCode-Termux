#!/usr/bin/env bash
# run-native-elf.sh - launcher for the native-elf build of claude.
#
# Inputs
#   PATCHED_BIN                (required) path to the patched executable.
#                              Must be set and executable.
#   CLAUDE_TERMUX_PACKAGE_DIR  (required) package directory. Its
#                              lib/native-elf-args.js rewrites the argv.
#   CLAUDE_TERMUX_STDIN        (optional) "inherit" keeps stdin in print mode.
#                              Any other value (or unset) redirects stdin
#                              from /dev/null when -p/--print is given.
#   MAGI_NODE                  (optional) node binary. Default: node.
#   TMPDIR                     (optional) temp directory. Default: $PREFIX/tmp.
#   LD_PRELOAD                 (optional) value saved at startup and passed to
#                              the argument rewriter. It is never exported to
#                              the executed program.
#   Positional arguments       original argv for claude.
#
# Outputs
#   Replaces this process with PATCHED_BIN via exec. The exit status is the
#   exit status of PATCHED_BIN.
#
# Exit codes
#   1  PATCHED_BIN or CLAUDE_TERMUX_PACKAGE_DIR is missing, a temp file could
#      not be created, or the argument rewriter failed.
#   Other values are the exit status of PATCHED_BIN.

set -eu

if [ -z "${PATCHED_BIN:-}" ] || [ ! -x "${PATCHED_BIN:-}" ]; then
  echo "エラー: PATCHED_BIN が未設定、または実行できません: ${PATCHED_BIN:-(未設定)}" >&2
  echo "error: PATCHED_BIN is unset or not executable: ${PATCHED_BIN:-(unset)}" >&2
  exit 1
fi

if [ -z "${CLAUDE_TERMUX_PACKAGE_DIR:-}" ]; then
  echo "エラー: CLAUDE_TERMUX_PACKAGE_DIR が未設定です" >&2
  echo "error: CLAUDE_TERMUX_PACKAGE_DIR is unset" >&2
  exit 1
fi

# Save the startup LD_PRELOAD for the argument rewriter only. It must not be
# exported, and it is removed from the environment of this process.
ORIG_LD_PRELOAD="${LD_PRELOAD:-}"
export -n ORIG_LD_PRELOAD
unset LD_PRELOAD LD_LIBRARY_PATH

export TMPDIR="${TMPDIR:-${PREFIX:-/data/data/com.termux/files/usr}/tmp}"
export SSL_CERT_DIR="${SSL_CERT_DIR:-/data/data/com.termux/files/usr/etc/tls}"
export SSL_CERT_FILE="${SSL_CERT_FILE:-/data/data/com.termux/files/usr/etc/tls/cert.pem}"
export DISABLE_AUTOUPDATER="${DISABLE_AUTOUPDATER:-1}"
export DISABLE_UPDATES="${DISABLE_UPDATES:-1}"
export USE_BUILTIN_RIPGREP="${USE_BUILTIN_RIPGREP:-0}"
export ENABLE_TOOL_SEARCH="${ENABLE_TOOL_SEARCH:-false}"
export CLAUDE_CODE_DISABLE_AGENT_VIEW="${CLAUDE_CODE_DISABLE_AGENT_VIEW:-1}"
export ENABLE_CLAUDEAI_MCP_SERVERS="${ENABLE_CLAUDEAI_MCP_SERVERS:-0}"
export DISABLE_INSTALLATION_CHECKS="${DISABLE_INSTALLATION_CHECKS:-true}"

NODE="${MAGI_NODE:-node}"

# Detect -p/--print in the original argv, stopping at "--".
_print=0
for _a in "$@"; do
  case "$_a" in
    -p|--print) _print=1; break ;;
    --) break ;;
  esac
done

_stdin_devnull=0
if [ "$_print" = "1" ] && [ "${CLAUDE_TERMUX_STDIN:-}" != "inherit" ]; then
  export CLAUDE_CODE_SIMPLE="${CLAUDE_CODE_SIMPLE:-0}"
  _stdin_devnull=1
fi

# Rewrite the argv. The helper writes NUL-delimited arguments to stdout.
if ! _tmp="$(mktemp "$TMPDIR/run-native-elf.XXXXXX")"; then
  echo "エラー: 一時ファイルを作成できません: $TMPDIR" >&2
  echo "error: cannot create a temporary file in: $TMPDIR" >&2
  exit 1
fi

_rc=0
ORIG_LD_PRELOAD="$ORIG_LD_PRELOAD" "$NODE" "$CLAUDE_TERMUX_PACKAGE_DIR/lib/native-elf-args.js" "$@" > "$_tmp" || _rc=$?
if [ "$_rc" -eq 0 ]; then
  mapfile -d '' -t ARGS < "$_tmp" || _rc=$?
fi
rm -f -- "$_tmp"

if [ "$_rc" -ne 0 ]; then
  echo "エラー: 引数の書き換えに失敗しました (exit $_rc)" >&2
  echo "error: argument rewrite failed (exit $_rc)" >&2
  exit 1
fi

if [ "$_stdin_devnull" = "1" ]; then
  exec "$PATCHED_BIN" "${ARGS[@]}" </dev/null
else
  exec "$PATCHED_BIN" "${ARGS[@]}"
fi
