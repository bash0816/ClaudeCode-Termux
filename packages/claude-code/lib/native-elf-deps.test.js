#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'native-elf-deps.sh');

// Resolve the tools needed by the tests before PATH is replaced.
function findExecutable(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch (_) {
      // try the next directory
    }
  }
  throw new Error(`required tool not found on PATH: ${name}`);
}

const SH = findExecutable('sh');
const HEAD = findExecutable('head');
const OD = findExecutable('od');

const TOOLS = ['rg', 'bash', 'node', 'termux-open-url'];

function writeExecutable(file) {
  fs.writeFileSync(file, `#!${SH}\nexit 0\n`);
  fs.chmodSync(file, 0o755);
}

function elfHeader(machine, magic = [0x7f, 0x45, 0x4c, 0x46]) {
  const buf = Buffer.alloc(64);
  Buffer.from(magic).copy(buf, 0);
  buf[18] = machine;
  buf[19] = 0;
  return buf;
}

// Builds a PREFIX and a PATH directory. Only the tools listed in `tools` are
// created, plus real head and od (symlinked) unless `withOd` is false.
function setup(t, { tools = TOOLS, loader = 'aarch64', withOd = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-elf-deps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const bin = path.join(root, 'bin');
  const prefix = path.join(root, 'prefix');
  fs.mkdirSync(bin);
  for (const name of tools) {
    writeExecutable(path.join(bin, name));
  }
  if (withOd) {
    fs.symlinkSync(HEAD, path.join(bin, 'head'));
    fs.symlinkSync(OD, path.join(bin, 'od'));
  }

  if (loader !== 'missing') {
    const libDir = path.join(prefix, 'glibc', 'lib');
    fs.mkdirSync(libDir, { recursive: true });
    const loaderFile = path.join(libDir, 'ld-linux-aarch64.so.1');
    if (loader === 'aarch64') {
      fs.writeFileSync(loaderFile, elfHeader(0xb7));
    } else if (loader === 'x86_64') {
      fs.writeFileSync(loaderFile, elfHeader(0x3e));
    } else if (loader === 'bad-magic') {
      fs.writeFileSync(loaderFile, elfHeader(0xb7, [0x00, 0x45, 0x4c, 0x46]));
    } else if (loader === 'text') {
      fs.writeFileSync(loaderFile, 'not an elf file\n');
    }
  }

  return { bin, prefix };
}

function runScript(ctx, extraEnv = {}) {
  return spawnSync(SH, [SCRIPT], {
    env: { PATH: ctx.bin, PREFIX: ctx.prefix, ...extraEnv },
    encoding: 'utf8',
  });
}

function installLines(stderr) {
  return stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('pkg install'));
}

test('all dependencies present: exit 0 with no output', (t) => {
  const ctx = setup(t);
  const result = runScript(ctx);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('one missing tool: its name and a pkg install line are shown', (t) => {
  const ctx = setup(t, { tools: ['bash', 'node', 'termux-open-url'] });
  const result = runScript(ctx);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\brg\b/);
  assert.deepEqual(installLines(result.stderr), ['pkg install ripgrep']);
});

test('several missing tools: all are listed with one pkg install line', (t) => {
  const ctx = setup(t, { tools: ['termux-open-url'] });
  const result = runScript(ctx);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\brg\b/);
  assert.match(result.stderr, /\bbash\b/);
  assert.match(result.stderr, /\bnode\b/);
  assert.deepEqual(installLines(result.stderr), ['pkg install ripgrep bash nodejs']);
});

test('loader that is not aarch64 counts as missing', (t) => {
  const ctx = setup(t, { loader: 'x86_64' });
  const result = runScript(ctx);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /glibc loader/);
  assert.deepEqual(installLines(result.stderr), ['pkg install glibc-repo && pkg install glibc']);
});

test('loader with a bad ELF magic or a non-ELF file counts as missing', (t) => {
  for (const loader of ['bad-magic', 'text']) {
    const ctx = setup(t, { loader });
    const result = runScript(ctx);
    assert.equal(result.status, 1, loader);
    assert.match(result.stderr, /glibc loader/, loader);
  }
});

test('missing loader puts glibc-repo first and lists other packages on the same line', (t) => {
  const ctx = setup(t, { loader: 'missing', tools: ['bash', 'node', 'termux-open-url'] });
  const result = runScript(ctx);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /glibc loader/);
  assert.deepEqual(installLines(result.stderr), [
    'pkg install glibc-repo && pkg install glibc ripgrep',
  ]);
});

test('MAGI_ENV unset: termux-open-url is required', (t) => {
  const ctx = setup(t, { tools: ['rg', 'bash', 'node'] });
  const result = runScript(ctx);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /termux-open-url/);
  assert.deepEqual(installLines(result.stderr), ['pkg install termux-tools']);
});

test('MAGI_ENV empty: termux-open-url is still required', (t) => {
  const ctx = setup(t, { tools: ['rg', 'bash', 'node'] });
  const result = runScript(ctx, { MAGI_ENV: '' });
  assert.equal(result.status, 1);
  assert.deepEqual(installLines(result.stderr), ['pkg install termux-tools']);
});

test('MAGI_ENV set: missing termux-open-url only prints the warning and exits 0', (t) => {
  const ctx = setup(t, { tools: ['rg', 'bash', 'node'] });
  const result = runScript(ctx, { MAGI_ENV: '1' });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    '[claude-code] termux-open-url not found; URL opening unavailable\n',
  );
});

test('MAGI_NODE selects the node command that is checked', (t) => {
  const ctx = setup(t, { tools: ['rg', 'bash', 'termux-open-url', 'mynode'] });
  const result = runScript(ctx, { MAGI_NODE: 'mynode' });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
});

test('without od, the loader is checked by existence only', (t) => {
  const ctx = setup(t, { loader: 'text', withOd: false });
  const result = runScript(ctx);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
});
