'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { rewriteArgs, isPrintMode } = require('./native-elf-args.js');

const CLI = path.join(__dirname, 'native-elf-args.js');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'native-elf-args-test-'));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const ORIG = '/orig.so';
const MERGED = '{"env":{"LD_PRELOAD":"/orig.so"}}';
const PREPEND = ['--settings', MERGED];

function rewrite(argv, orig = ORIG) {
  const warnings = [];
  const out = rewriteArgs(argv, orig, (message) => warnings.push(message));
  return { out, warnings };
}

function newDir(name) {
  return fs.mkdtempSync(path.join(ROOT, `${name}-`));
}

function writeFile(dir, name, content) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  fs.chmodSync(file, 0o644);
  return file;
}

// Names, modes and contents of every entry in dir. Used to prove that no file
// was created, removed, or changed.
function snapshot(dir) {
  return fs
    .readdirSync(dir)
    .sort()
    .map((name) => {
      const file = path.join(dir, name);
      return {
        name,
        mode: fs.statSync(file).mode & 0o777,
        content: fs.readFileSync(file, 'utf8'),
      };
    });
}

function runCli(args, { orig = ORIG, cwd } = {}) {
  const env = { ...process.env };
  delete env.ORIG_LD_PRELOAD;
  if (orig !== null) env.ORIG_LD_PRELOAD = orig;
  const result = spawnSync(process.execPath, [CLI, ...args], { env, cwd, encoding: 'utf8' });
  const argv = result.stdout.split('\0').slice(0, -1);
  return { status: result.status, stderr: result.stderr, argv };
}

test('no --settings: prepends --settings with LD_PRELOAD', () => {
  const { out, warnings } = rewrite(['-p', 'hi']);
  assert.deepEqual(out, [...PREPEND, '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('empty ORIG with --settings: arguments unchanged', () => {
  const argv = ['--settings', '{"model":"x"}', '-p', 'hi'];
  const { out, warnings } = rewrite(argv, '');
  assert.deepEqual(out, argv);
  assert.deepEqual(warnings, []);
});

test('empty ORIG without --settings: arguments unchanged', () => {
  const argv = ['-p', 'hi'];
  const { out, warnings } = rewrite(argv, '');
  assert.deepEqual(out, argv);
  assert.deepEqual(warnings, []);
});

test('CASE 2: inline JSON value gets env.LD_PRELOAD merged in', () => {
  const { out, warnings } = rewrite(['--settings', '{"model":"x"}', '-p', 'hi']);
  assert.deepEqual(out, ['--settings', '{"model":"x","env":{"LD_PRELOAD":"/orig.so"}}', '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('CASE 3: file path value is read and merged, file is not modified', () => {
  const dir = newDir('case3');
  const file = writeFile(dir, 's_ok.json', '{"model":"x"}');
  const before = snapshot(dir);

  const { out, warnings } = rewrite(['--settings', file, '-p', 'hi']);

  assert.deepEqual(out, ['--settings', '{"model":"x","env":{"LD_PRELOAD":"/orig.so"}}', '-p', 'hi']);
  assert.deepEqual(warnings, []);
  assert.deepEqual(snapshot(dir), before);
});

test('CASE 3b: file path with --settings=VALUE is read, file is not modified', () => {
  const dir = newDir('case3b');
  const file = writeFile(dir, 's_eq.json', '{"model":"x"}');
  const before = snapshot(dir);

  const { out, warnings } = rewrite([`--settings=${file}`, '-p', 'hi']);

  assert.deepEqual(out, [
    '--settings={"model":"x","env":{"LD_PRELOAD":"/orig.so"}}',
    '-p',
    'hi',
  ]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(snapshot(dir), before);
});

test('CASE 5: --settings=VALUE inline JSON is merged in place', () => {
  const { out, warnings } = rewrite(['--settings={"model":"x"}', '-p', 'hi']);
  assert.deepEqual(out, ['--settings={"model":"x","env":{"LD_PRELOAD":"/orig.so"}}', '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('CASE 4: --settings as the value of --model is not rewritten', () => {
  const { out, warnings } = rewrite(['--model', '--settings', '-p', 'hi']);
  assert.deepEqual(out, [...PREPEND, '--model', '--settings', '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('CASE 6: scanning stops at --, prepends instead of rewriting after it', () => {
  const { out, warnings } = rewrite(['-p', '--', '--settings', '{"a":1}']);
  assert.deepEqual(out, [...PREPEND, '-p', '--', '--settings', '{"a":1}']);
  assert.deepEqual(warnings, []);
});

test('CASE 7: only the --settings before -- is rewritten', () => {
  const { out, warnings } = rewrite(['--settings', '{"a":1}', '--', '--settings', '{"b":2}']);
  assert.deepEqual(out, [
    '--settings',
    '{"a":1,"env":{"LD_PRELOAD":"/orig.so"}}',
    '--',
    '--settings',
    '{"b":2}',
  ]);
  assert.deepEqual(warnings, []);
});

test('CASE 9: invalid inline JSON passes through with a warning', () => {
  const argv = ['--settings', '{bad', '-p', 'hi'];
  const { out, warnings } = rewrite(argv);
  assert.deepEqual(out, argv);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^invalid JSON in --settings \(.+\); passing through unchanged$/);
});

test('CASE 9b: invalid JSON in file passes through, file is not modified', () => {
  const dir = newDir('case9b');
  const file = writeFile(dir, 's_bad.json', '{bad');
  const before = snapshot(dir);

  const argv = ['--settings', file, '-p', 'hi'];
  const { out, warnings } = rewrite(argv);

  assert.deepEqual(out, argv);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^invalid JSON in --settings \(.+\); passing through unchanged$/);
  assert.deepEqual(snapshot(dir), before);
});

test('CASE 10a: existing env.LD_PRELOAD in file is kept, file is not modified', () => {
  const dir = newDir('case10a');
  const file = writeFile(dir, 's_keep.json', '{"env":{"LD_PRELOAD":"/keep.so"}}');
  const before = snapshot(dir);

  const argv = ['--settings', file, '-p', 'hi'];
  const { out, warnings } = rewrite(argv);

  assert.deepEqual(out, argv);
  assert.deepEqual(warnings, []);
  assert.deepEqual(snapshot(dir), before);
});

test('CASE 10b: existing env.LD_PRELOAD in inline JSON is kept', () => {
  const argv = ['--settings', '{"env":{"LD_PRELOAD":"/keep.so"}}', '-p', 'hi'];
  const { out, warnings } = rewrite(argv);
  assert.deepEqual(out, argv);
  assert.deepEqual(warnings, []);
});

test('CASE 11: with several --settings, only the last one is rewritten', () => {
  const { out, warnings } = rewrite(['--settings', '{"a":1}', '--settings', '{"b":2}', '-p', 'hi']);
  assert.deepEqual(out, [
    '--settings',
    '{"a":1}',
    '--settings',
    '{"b":2,"env":{"LD_PRELOAD":"/orig.so"}}',
    '-p',
    'hi',
  ]);
  assert.deepEqual(warnings, []);
});

test('CASE 12: unreadable file passes through with a warning', () => {
  const argv = ['--settings', '/nonexistent/x.json'];
  const { out, warnings } = rewrite(argv);
  assert.deepEqual(out, argv);
  assert.deepEqual(warnings, [
    'cannot read --settings file "/nonexistent/x.json" (ENOENT); passing through unchanged',
  ]);
});

test('CASE 13: non-object env passes through with a warning', () => {
  const argv = ['--settings', '{"env":"x"}'];
  const { out, warnings } = rewrite(argv);
  assert.deepEqual(out, argv);
  assert.deepEqual(warnings, ['--settings "env" is not an object; passing through unchanged']);
});

test('CASE 14: top-level array passes through with a warning', () => {
  const argv = ['--settings', '[[1]]'];
  const { out, warnings } = rewrite(argv);
  assert.deepEqual(out, argv);
  assert.deepEqual(warnings, ['--settings is not a JSON object; passing through unchanged']);
});

test('CASE 15: unknown option --foo does not consume the next argument', () => {
  const { out, warnings } = rewrite(['--foo', '--settings', '{"a":1}', '-p', 'hi']);
  assert.deepEqual(out, ['--foo', '--settings', '{"a":1,"env":{"LD_PRELOAD":"/orig.so"}}', '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('CASE 16: variadic --add-dir does not consume --settings', () => {
  const { out, warnings } = rewrite(['--add-dir', '--settings', '{"a":1}', '-p', 'hi']);
  assert.deepEqual(out, ['--add-dir', '--settings', '{"a":1,"env":{"LD_PRELOAD":"/orig.so"}}', '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('CASE 17: --settings as the value of --append-system-prompt is not rewritten', () => {
  const { out, warnings } = rewrite(['--append-system-prompt', '--settings', '{"a":1}', '-p', 'hi']);
  assert.deepEqual(out, [...PREPEND, '--append-system-prompt', '--settings', '{"a":1}', '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('CASE 18: trailing --settings with no value is not a match, so prepend', () => {
  const { out, warnings } = rewrite(['-p', 'hi', '--settings']);
  assert.deepEqual(out, [...PREPEND, '-p', 'hi', '--settings']);
  assert.deepEqual(warnings, []);
});

test('CASE 19: --settings followed by -- is not a match, so prepend', () => {
  const { out, warnings } = rewrite(['--settings', '--', '--settings', '{"b":2}', '-p', 'hi']);
  assert.deepEqual(out, [...PREPEND, '--settings', '--', '--settings', '{"b":2}', '-p', 'hi']);
  assert.deepEqual(warnings, []);
});

test('rewriteArgs does not mutate its input array', () => {
  const argv = ['--settings', '{"a":1}', '-p', 'hi'];
  const copy = argv.slice();
  rewrite(argv);
  assert.deepEqual(argv, copy);
});

test('isPrintMode: -p and --print before -- are print mode', () => {
  assert.equal(isPrintMode(['-p']), true);
  assert.equal(isPrintMode(['--print']), true);
  assert.equal(isPrintMode(['hi', '-p']), true);
});

test('isPrintMode: -p after -- or absent is not print mode', () => {
  assert.equal(isPrintMode(['--', '-p']), false);
  assert.equal(isPrintMode(['hi']), false);
  assert.equal(isPrintMode([]), false);
});

test('CLI: prepends --settings and writes NUL-terminated arguments, exit 0', () => {
  const { status, stderr, argv } = runCli(['-p', 'hi']);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.deepEqual(argv, [...PREPEND, '-p', 'hi']);
});

test('CLI: empty ORIG_LD_PRELOAD returns arguments unchanged', () => {
  const { status, argv } = runCli(['--settings', '{"a":1}', '-p', 'hi'], { orig: '' });
  assert.equal(status, 0);
  assert.deepEqual(argv, ['--settings', '{"a":1}', '-p', 'hi']);
});

test('CLI: invalid JSON writes a prefixed warning to stderr and passes through', () => {
  const { status, stderr, argv } = runCli(['--settings', '{bad', '-p', 'hi']);
  assert.equal(status, 0);
  assert.match(
    stderr,
    /^native-elf-args: warning: invalid JSON in --settings \(.+\); passing through unchanged\n$/,
  );
  assert.deepEqual(argv, ['--settings', '{bad', '-p', 'hi']);
});

test('CLI: unreadable file writes a prefixed warning to stderr and passes through', () => {
  const { status, stderr, argv } = runCli(['--settings', '/nonexistent/x.json']);
  assert.equal(status, 0);
  assert.equal(
    stderr,
    'native-elf-args: warning: cannot read --settings file "/nonexistent/x.json" (ENOENT); passing through unchanged\n',
  );
  assert.deepEqual(argv, ['--settings', '/nonexistent/x.json']);
});

test('CLI: file path is read relative to cwd, no file is created, input is not modified', () => {
  const dir = newDir('cli-file');
  writeFile(dir, 's_ok.json', '{"model":"x"}');
  const before = snapshot(dir);

  const { status, stderr, argv } = runCli(['--settings', 's_ok.json', '-p', 'hi'], { cwd: dir });

  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.deepEqual(argv, ['--settings', '{"model":"x","env":{"LD_PRELOAD":"/orig.so"}}', '-p', 'hi']);
  assert.deepEqual(snapshot(dir), before);
});
