#!/usr/bin/env node
'use strict';

/*
 * native-elf-args.js - argument rewriter for the native ELF launcher.
 *
 * Usage:
 *   ORIG_LD_PRELOAD=<original LD_PRELOAD> node native-elf-args.js [ARGS...]
 *
 *   Input:  ARGS is the claude argument list, passed as command-line arguments.
 *           ORIG_LD_PRELOAD is read from the environment. When it is empty or
 *           unset, ARGS are returned unchanged.
 *   Output: stdout. Every rewritten argument is written followed by one NUL byte.
 *           Read it in bash with:
 *             mapfile -d '' -t NEW_ARGV < <(ORIG_LD_PRELOAD="$orig" node native-elf-args.js "$@")
 *   Exit:   0 on success. Warnings go to stderr and the affected arguments pass
 *           through unchanged. 1 on an unexpected exception (message on stderr,
 *           no stdout).
 *
 * Rewriting rules:
 *   - Scanning stops at the first "--", which is never rewritten.
 *   - Only the exact long/short names in VALUE_OPTIONS (no "=") consume the next
 *     argument as their value. Such a value is never treated as --settings.
 *     Options not in VALUE_OPTIONS (including variadic and optional-value ones)
 *     do not consume the next argument here.
 *   - With no user --settings, "--settings <JSON>" is prepended to the argument
 *     list. The JSON is {"env":{"LD_PRELOAD":<ORIG_LD_PRELOAD>}}.
 *   - With user --settings (as "--settings VALUE" or "--settings=VALUE"), only the
 *     LAST one is replaced, in place. Its content gets env.LD_PRELOAD merged in.
 *     Earlier ones are left as they are. A value starting with "{" or "[" is
 *     inline JSON. Any other value is a file path, which is read. The merged
 *     result is always passed as a JSON string argument, and no file is written.
 *   - An existing env.LD_PRELOAD in the user's JSON is never overwritten.
 *   - Invalid JSON, an unreadable file, a non-object top level or a non-object
 *     env: the argument is left unchanged and a warning is written to stderr.
 *
 * Maintenance:
 *   VALUE_OPTIONS is a fixed table taken from `claude --help` of claude 2.1.335.
 *   Update it when a newer claude release adds a value-taking option.
 */

const fs = require('fs');

const VALUE_OPTIONS = new Set([
  '--agent',
  '--agents',
  '--append-system-prompt',
  '--append-system-prompt-file',
  '--autocompact',
  '--debug-file',
  '--effort',
  '--environment',
  '--fallback-model',
  '--input-format',
  '--json-schema',
  '--max-budget-usd',
  '--model',
  '--name',
  '-n',
  '--output-format',
  '--permission-mode',
  '--permission-prompts',
  '--plugin-dir',
  '--plugin-url',
  '--remote-control-session-name-prefix',
  '--session-id',
  '--setting-sources',
  '--system-prompt',
  '--system-prompt-file',
  '--system-prompt-snapshot',
]);

const SETTINGS = '--settings';
const SETTINGS_EQ = '--settings=';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Same rule as the shim's argument loop: -p or --print, stopping at "--".
// This is independent of the --settings scan. It is exported for the launcher
// body and does not affect the rewritten output.
function isPrintMode(argv) {
  for (const arg of argv) {
    if (arg === '-p' || arg === '--print') return true;
    if (arg === '--') break;
  }
  return false;
}

// Returns [{ index, valueIndex }]. valueIndex is null for the "--settings=VALUE" form.
function findSettings(argv) {
  const found = [];
  let prevIsValueOption = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (prevIsValueOption) {
      prevIsValueOption = false;
      continue;
    }
    if (arg === SETTINGS) {
      if (i + 1 < argv.length && argv[i + 1] !== '--') {
        found.push({ index: i, valueIndex: i + 1 });
        i++;
      }
      continue;
    }
    if (arg.startsWith(SETTINGS_EQ)) {
      found.push({ index: i, valueIndex: null });
      continue;
    }
    if (VALUE_OPTIONS.has(arg)) prevIsValueOption = true;
  }
  return found;
}

// Returns the merged JSON string, or null when the value must pass through unchanged.
function mergeLdPreload(value, orig, warn) {
  let text;
  if (/^\s*[{[]/.test(value)) {
    text = value;
  } else {
    try {
      text = fs.readFileSync(value, 'utf8');
    } catch (err) {
      warn(`cannot read --settings file "${value}" (${err.code || err.message}); passing through unchanged`);
      return null;
    }
  }

  let obj;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    warn(`invalid JSON in --settings (${err.message}); passing through unchanged`);
    return null;
  }
  if (!isPlainObject(obj)) {
    warn('--settings is not a JSON object; passing through unchanged');
    return null;
  }

  if (obj.env === undefined) {
    obj.env = {};
  } else if (!isPlainObject(obj.env)) {
    warn('--settings "env" is not an object; passing through unchanged');
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(obj.env, 'LD_PRELOAD')) return null;

  obj.env.LD_PRELOAD = orig;
  return JSON.stringify(obj);
}

// Returns the rewritten argument array. Does not mutate argv.
function rewriteArgs(argv, orig, warn = () => {}) {
  if (!orig) return argv.slice();

  const found = findSettings(argv);
  if (found.length === 0) {
    return [SETTINGS, JSON.stringify({ env: { LD_PRELOAD: orig } }), ...argv];
  }

  const last = found[found.length - 1];
  const value =
    last.valueIndex === null ? argv[last.index].slice(SETTINGS_EQ.length) : argv[last.valueIndex];
  const merged = mergeLdPreload(value, orig, warn);

  const out = argv.slice();
  if (merged === null) return out;
  if (last.valueIndex === null) {
    out[last.index] = SETTINGS_EQ + merged;
  } else {
    out[last.valueIndex] = merged;
  }
  return out;
}

function main() {
  const warn = (message) => process.stderr.write(`native-elf-args: warning: ${message}\n`);
  const out = rewriteArgs(process.argv.slice(2), process.env.ORIG_LD_PRELOAD || '', warn);
  process.stdout.write(Buffer.from(out.map((arg) => arg + '\0').join(''), 'utf8'));
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`native-elf-args: error: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  }
}

module.exports = { rewriteArgs, isPrintMode, VALUE_OPTIONS };
