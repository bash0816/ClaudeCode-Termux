'use strict';

// Runs lib/prepare-native.js as a child process with stub `npm` and `curl` on PATH.
// No network: every URL here is either a stub input or rejected before any fetch.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const LIB_SRC = __dirname;
const PKG_SRC = path.resolve(__dirname, '..');
const VERSION = '0.0.0-test';
const NATIVE_SPEC = 'stub-native@0.0.0-test';
const HTTPS_URL = 'https://registry.invalid/stub-native-0.0.0-test.tgz';

const START_MARKER = Buffer.from('function(exports, require, module, __filename, __dirname) {// Claude Code is a Beta product');
const END_MARKER = Buffer.from('/$bunfs/root/image-processor.js');
const PREFIX = Buffer.alloc(16, 0x41);
const PAYLOAD = Buffer.from('payload');
const BIN = Buffer.concat([PREFIX, START_MARKER, PAYLOAD, END_MARKER]);
const ENTRY_JS_OFFSET = PREFIX.length;
const ENTRY_END_OFFSET = PREFIX.length + START_MARKER.length + PAYLOAD.length;

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-native-it-'));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const STAGE = path.join(ROOT, 'stage');
fs.mkdirSync(path.join(STAGE, 'package'), { recursive: true });
fs.writeFileSync(path.join(STAGE, 'package', 'claude'), BIN);
fs.writeFileSync(path.join(STAGE, 'package', 'package.json'), JSON.stringify({ name: 'stub-native', version: VERSION }));
const GOOD_TGZ = path.join(ROOT, 'good.tgz');
const tarResult = cp.spawnSync('tar', ['-czf', GOOD_TGZ, '-C', STAGE, 'package'], { encoding: 'utf8' });
assert.equal(tarResult.status, 0, tarResult.stderr);
const GOOD_BYTES = fs.readFileSync(GOOD_TGZ);
const GOOD = {
  sha256: crypto.createHash('sha256').update(GOOD_BYTES).digest('hex'),
  integrity: `sha512-${crypto.createHash('sha512').update(GOOD_BYTES).digest('base64')}`,
  size: GOOD_BYTES.length,
};
const HASHED = { tarball_sha256: GOOD.sha256, tarball_integrity: GOOD.integrity, tarball_size: GOOD.size };

const NPM_STUB = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'npm', args }) + '\\n');
if (args[0] === 'view') {
  process.stdout.write(JSON.stringify(process.env.STUB_TARBALL_URL) + '\\n');
  process.exit(0);
}
if (args[0] === 'pack') {
  const dest = args[args.indexOf('--pack-destination') + 1];
  const filename = 'stub-native-pack.tgz';
  fs.copyFileSync(process.env.STUB_GOOD_TGZ, path.join(dest, filename));
  process.stdout.write(JSON.stringify([{ filename }]) + '\\n');
  process.exit(0);
}
process.exit(2);
`;

const CURL_STUB = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'curl', args }) + '\\n');
const dest = args[args.indexOf('--output') + 1];
const mode = process.env.STUB_CURL_MODE;
if (mode === 'curl6') {
  process.exit(6);
}
if (mode === 'badfile') {
  fs.writeFileSync(dest, 'not a tarball');
} else {
  fs.copyFileSync(process.env.STUB_GOOD_TGZ, dest);
}
if (args.includes('--write-out')) {
  process.stdout.write('200');
}
process.exit(0);
`;

let caseNo = 0;

function writeStub(file, source) {
  fs.writeFileSync(file, source, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function makeCase({ curlMode = 'ok', tarballUrl = HTTPS_URL } = {}) {
  caseNo += 1;
  const base = path.join(ROOT, `case-${caseNo}`);
  const c = {
    pkg: path.join(base, 'pkg'),
    stubBin: path.join(base, 'bin'),
    home: path.join(base, 'home'),
    tmp: path.join(base, 'tmp'),
    cache: path.join(base, 'cache'),
    log: path.join(base, 'stub.log'),
    curlMode,
    tarballUrl,
  };
  for (const dir of [c.stubBin, c.home, c.tmp, c.cache, path.join(c.pkg, 'lib')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  for (const file of fs.readdirSync(LIB_SRC)) {
    if (file.endsWith('.js') && !file.endsWith('.test.js')) {
      fs.copyFileSync(path.join(LIB_SRC, file), path.join(c.pkg, 'lib', file));
    }
  }
  fs.copyFileSync(path.join(PKG_SRC, 'package.json'), path.join(c.pkg, 'package.json'));
  writeStub(path.join(c.stubBin, 'npm'), NPM_STUB);
  writeStub(path.join(c.stubBin, 'curl'), CURL_STUB);
  fs.writeFileSync(c.log, '');
  c.sourceBin = path.join(c.cache, 'versions', VERSION, 'app', 'node_modules', '@anthropic-ai', 'claude-code-linux-arm64', 'claude');
  return c;
}

function writeConfig(c, entry) {
  const dir = path.join(c.pkg, 'config');
  fs.mkdirSync(dir, { recursive: true });
  const item = {
    native_spec: NATIVE_SPEC,
    entry_format: 'legacy-cjs',
    entry_js_offset: ENTRY_JS_OFFSET,
    entry_end_offset: ENTRY_END_OFFSET,
    ...entry,
  };
  fs.writeFileSync(
    path.join(dir, 'claude-native-audited-versions.json'),
    JSON.stringify({ versions: { [VERSION]: item } }),
  );
}

function runPrep(c) {
  // The child env is built from scratch, so CLAUDE_TERMUX_* settings from the caller are not inherited.
  const env = {
    PATH: `${c.stubBin}${path.delimiter}${process.env.PATH}`,
    HOME: c.home,
    TMPDIR: c.tmp,
    CLAUDE_TERMUX_PACKAGE_CACHE: c.cache,
    STUB_LOG: c.log,
    STUB_GOOD_TGZ: GOOD_TGZ,
    STUB_CURL_MODE: c.curlMode,
    STUB_TARBALL_URL: c.tarballUrl,
  };
  return cp.spawnSync(process.execPath, [path.join(c.pkg, 'lib', 'prepare-native.js'), VERSION], {
    cwd: c.pkg,
    env,
    encoding: 'utf8',
    timeout: 60000,
  });
}

function readLog(c) {
  return fs.readFileSync(c.log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function curlCalls(log) {
  return log.filter(entry => entry.tool === 'curl');
}

function packCalls(log) {
  return log.filter(entry => entry.tool === 'npm' && entry.args[0] === 'pack');
}

test('resume succeeds: tarball verified and used, npm pack not called', () => {
  const c = makeCase({ curlMode: 'ok' });
  writeConfig(c, HASHED);
  const r = runPrep(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  const log = readLog(c);
  assert.equal(packCalls(log).length, 0);
  const curls = curlCalls(log);
  assert.equal(curls.length, 1);
  assert.ok(curls[0].args.includes('--continue-at'));
  assert.ok(curls[0].args.includes('--write-out'));
  assert.deepEqual(fs.readFileSync(c.sourceBin), BIN);
});

test('hashless version keeps the old curl arguments and does not resume', () => {
  const c = makeCase({ curlMode: 'ok' });
  writeConfig(c, {});
  const r = runPrep(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  const log = readLog(c);
  assert.equal(packCalls(log).length, 0);
  const curls = curlCalls(log);
  assert.equal(curls.length, 1);
  const args = curls[0].args;
  assert.equal(args.length, 12);
  assert.deepEqual(args.slice(0, 8), [
    '--fail', '--location', '--retry', '4', '--connect-timeout', '20', '--max-time', '300',
  ]);
  assert.equal(args[8], '--output');
  assert.ok(args[9].endsWith('native-package.tgz'));
  assert.equal(args[10], '--');
  assert.equal(args[11], HTTPS_URL);
  assert.deepEqual(fs.readFileSync(c.sourceBin), BIN);
});

test('non-https tarball URL is rejected in favor of npm pack', () => {
  const c = makeCase({ curlMode: 'ok', tarballUrl: 'http://registry.invalid/stub-native-0.0.0-test.tgz' });
  writeConfig(c, HASHED);
  const r = runPrep(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /Unexpected tarball URL scheme/);
  const log = readLog(c);
  assert.equal(curlCalls(log).length, 0);
  assert.equal(packCalls(log).length, 1);
  assert.deepEqual(fs.readFileSync(c.sourceBin), BIN);
});

test('direct file that fails verification is dropped and npm pack is used', () => {
  const c = makeCase({ curlMode: 'badfile' });
  writeConfig(c, HASHED);
  const r = runPrep(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /verification failed/);
  const log = readLog(c);
  assert.equal(curlCalls(log).length, 1);
  assert.equal(packCalls(log).length, 1);
  assert.deepEqual(fs.readFileSync(c.sourceBin), BIN);
});

test('not resumable curl exit 6 goes to npm pack without retrying', () => {
  const c = makeCase({ curlMode: 'curl6' });
  writeConfig(c, HASHED);
  const r = runPrep(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /curl exit 6/);
  const log = readLog(c);
  assert.equal(curlCalls(log).length, 1);
  assert.equal(packCalls(log).length, 1);
  assert.deepEqual(fs.readFileSync(c.sourceBin), BIN);
});

const WRONG_PACK_CASES = [
  ['sha256', { ...HASHED, tarball_sha256: '0'.repeat(64) }, /tarball sha256 mismatch/],
  [
    'integrity',
    { ...HASHED, tarball_integrity: `sha512-${crypto.createHash('sha512').update('x').digest('base64')}` },
    /tarball integrity mismatch/,
  ],
  ['size', { ...HASHED, tarball_size: GOOD.size + 1 }, /tarball size mismatch/],
];

for (const [field, entry, expected] of WRONG_PACK_CASES) {
  test(`npm pack output with wrong ${field} is rejected, non-zero exit, nothing installed`, () => {
    const c = makeCase({ curlMode: 'curl6' });
    writeConfig(c, entry);
    const r = runPrep(c);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, expected);
    assert.equal(packCalls(readLog(c)).length, 1);
    assert.equal(fs.existsSync(c.sourceBin), false);
  });
}

const NATIVE_ELF_EN = 'This version requires a newer launcher that this package build does not include yet.';
const NATIVE_ELF_JA = 'この版は、このパッケージのビルドにまだ含まれていない新しいランチャが必要です。';

test('native-elf entry without patched_sha256 exits 1 before any cache write, npm pack or curl', () => {
  const c = makeCase({ curlMode: 'ok' });
  writeConfig(c, { ...HASHED, entry_format: 'native-elf' });
  const r = runPrep(c);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.includes('has no patched_sha256'), r.stderr);
  assert.ok(r.stderr.includes('patched_sha256 がありません'), r.stderr);
  assert.equal(r.stderr.includes(NATIVE_ELF_EN), false, r.stderr);
  assert.deepEqual(readLog(c), []);
  assert.equal(fs.existsSync(path.join(c.cache, 'versions')), false);
  assert.equal(fs.existsSync(c.sourceBin), false);
});

test('unknown entry_format exits 1 before any cache write, npm pack or curl', () => {
  const c = makeCase({ curlMode: 'ok' });
  writeConfig(c, { ...HASHED, entry_format: 'future-thing' });
  const r = runPrep(c);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `unsupported entry_format: future-thing for ${VERSION}\n`);
  assert.deepEqual(readLog(c), []);
  assert.equal(fs.existsSync(path.join(c.cache, 'versions')), false);
});

test('esm-chunked passes the early check and reaches download', () => {
  const c = makeCase({ curlMode: 'ok' });
  writeConfig(c, { ...HASHED, entry_format: 'esm-chunked' });
  const r = runPrep(c);
  assert.equal(r.stderr.includes(NATIVE_ELF_EN), false);
  assert.equal(r.stderr.includes('unsupported entry_format'), false);
  assert.equal(curlCalls(readLog(c)).length, 1);
});

test('bin/claude native-elf entry runs deps check and prepare-native, exits 1 when prepare-native fails', () => {
  const c = makeCase({ curlMode: 'ok' });
  writeConfig(c, { ...HASHED, entry_format: 'native-elf' });
  fs.mkdirSync(path.join(c.pkg, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(PKG_SRC, 'bin', 'claude'), path.join(c.pkg, 'bin', 'claude'));
  fs.copyFileSync(
    path.join(PKG_SRC, 'config', 'claude-termux-release-manifest.json'),
    path.join(c.pkg, 'config', 'claude-termux-release-manifest.json'),
  );
  fs.writeFileSync(path.join(c.pkg, 'lib', 'native-elf-deps.sh'), 'exit 0\n');
  const marker = path.join(c.home, 'prepare-was-called');
  fs.writeFileSync(
    path.join(c.pkg, 'lib', 'prepare-native.js'),
    `require('fs').writeFileSync(${JSON.stringify(marker)}, 'called');\nprocess.exit(99);\n`,
  );
  const r = cp.spawnSync('sh', [path.join(c.pkg, 'bin', 'claude')], {
    cwd: c.pkg,
    env: {
      PATH: process.env.PATH,
      HOME: c.home,
      MAGI_NODE: process.execPath,
      CLAUDE_TERMUX_SKIP_UPDATE_CHECK: '1',
      CLAUDE_TERMUX_CLAUDE_VERSION: VERSION,
      CLAUDE_TERMUX_PACKAGE_CACHE: c.cache,
    },
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.includes(NATIVE_ELF_EN), false, r.stderr);
  assert.equal(r.stderr.includes(NATIVE_ELF_JA), false, r.stderr);
  assert.equal(fs.existsSync(marker), true);
  assert.equal(fs.existsSync(path.join(c.cache, 'versions')), false);
});

function runBinClaude(c, entryFormat, { cachedBin }) {
  fs.mkdirSync(path.join(c.pkg, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(PKG_SRC, 'bin', 'claude'), path.join(c.pkg, 'bin', 'claude'));
  writeConfig(c, { ...HASHED, entry_format: entryFormat });
  const marker = path.join(c.home, 'prepare-was-called');
  fs.writeFileSync(
    path.join(c.pkg, 'lib', 'prepare-native.js'),
    `require('fs').writeFileSync(${JSON.stringify(marker)}, 'called');\nprocess.exit(99);\n`,
  );
  if (cachedBin) {
    fs.mkdirSync(path.dirname(c.sourceBin), { recursive: true });
    fs.writeFileSync(c.sourceBin, 'dummy');
  }
  const r = cp.spawnSync('sh', [path.join(c.pkg, 'bin', 'claude')], {
    cwd: c.pkg,
    env: {
      PATH: process.env.PATH,
      HOME: c.home,
      MAGI_NODE: process.execPath,
      CLAUDE_TERMUX_SKIP_UPDATE_CHECK: '1',
      CLAUDE_TERMUX_CLAUDE_VERSION: VERSION,
      CLAUDE_TERMUX_PACKAGE_CACHE: c.cache,
    },
    encoding: 'utf8',
    timeout: 60000,
  });
  return { r, marker };
}

test('bin/claude unknown entry_format exits 1 before the cached-binary branch and prepare-native', () => {
  const c = makeCase({ curlMode: 'ok' });
  const { r, marker } = runBinClaude(c, 'foo', { cachedBin: true });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes('Unsupported entry_format'), r.stderr);
  assert.equal(r.stderr.includes(NATIVE_ELF_EN), false, r.stderr);
  assert.equal(fs.existsSync(marker), false);
});

test('bin/claude empty entry_format is not reported as unsupported', () => {
  const c = makeCase({ curlMode: 'ok' });
  const { r, marker } = runBinClaude(c, '', { cachedBin: false });
  assert.equal(r.stderr.includes('Unsupported entry_format'), false, r.stderr);
  assert.equal(fs.existsSync(marker), true, r.stderr);
});
