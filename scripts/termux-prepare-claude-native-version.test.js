#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { analyzeCycleHoists, discoverHooksStandalonePatches, discoverOffsets, NotEsmChunkedError, main } = require('./termux-prepare-claude-native-version.js');
const { TRAILER } = require('../packages/claude-code/lib/bunfs-extract.js');

function makeTempDir(prefix) {
  const baseDir = process.env.TMPDIR || (process.env.PREFIX ? path.join(process.env.PREFIX, 'tmp') : os.tmpdir());
  return fs.mkdtempSync(path.join(baseDir, prefix));
}

test('analyzeCycleHoists: structural cycle + eager call', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    // File A imports B statically
    fs.writeFileSync(
      path.join(tempDir, 'A.js'),
      'import "/$bunfs/root/B.js";\nexport const someExport = "A";\n'
    );

    // File B requires A eagerly (at top level)
    fs.writeFileSync(
      path.join(tempDir, 'B.js'),
      'var x = import.meta.require("/$bunfs/root/A.js").someExport;\nexport const y = "B";\n'
    );

    const { cycleHoists, skippedAssets } = analyzeCycleHoists(tempDir);
    assert.equal(cycleHoists.length, 1);
    assert.deepEqual(cycleHoists[0], {
      file: 'B.js',
      targetModule: 'A.js',
      expectedOccurrences: 1,
      assertProperties: ['someExport'],
    });
    assert.deepEqual(skippedAssets, []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: structural cycle + all-delayed calls', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    // File A imports B statically
    fs.writeFileSync(
      path.join(tempDir, 'A.js'),
      'import "/$bunfs/root/B.js";\nexport const someExport = "A";\n'
    );

    // File B requires A only inside a function (delayed)
    fs.writeFileSync(
      path.join(tempDir, 'B.js'),
      'function f() { var x = import.meta.require("/$bunfs/root/A.js").someExport; }\nexport const y = "B";\n'
    );

    const { cycleHoists, skippedAssets } = analyzeCycleHoists(tempDir);
    assert.equal(cycleHoists.length, 0);
    assert.deepEqual(skippedAssets, []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: no cycle', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    // File A requires B
    fs.writeFileSync(
      path.join(tempDir, 'A.js'),
      'var x = import.meta.require("/$bunfs/root/B.js");\nexport const y = "A";\n'
    );

    // File B does not reference A at all
    fs.writeFileSync(
      path.join(tempDir, 'B.js'),
      'export const z = "B";\n'
    );

    const { cycleHoists, skippedAssets } = analyzeCycleHoists(tempDir);
    assert.equal(cycleHoists.length, 0);
    assert.deepEqual(skippedAssets, []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: parse failure throws', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    // Valid file
    fs.writeFileSync(
      path.join(tempDir, 'A.js'),
      'export const a = 1;\n'
    );

    // Intentionally invalid JS
    fs.writeFileSync(
      path.join(tempDir, 'B.js'),
      'this is {{{ invalid syntax'
    );

    assert.throws(() => {
      analyzeCycleHoists(tempDir);
    }, /analyzeCycleHoists: .* file\(s\) failed to parse/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: chunk file parse failure still throws', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    fs.writeFileSync(path.join(tempDir, 'A.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(tempDir, 'chunk-bad.js'), 'this is {{{ invalid syntax');
    assert.throws(() => analyzeCycleHoists(tempDir), /failed to parse/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: non-chunk zstd assets are skipped and sorted', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    fs.writeFileSync(path.join(tempDir, 'A.js'), 'export const a = 1;\n');
    const zstd = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.from('xxxxxx')]);
    fs.writeFileSync(path.join(tempDir, 'z.js'), zstd);
    fs.writeFileSync(path.join(tempDir, 'a.js'), zstd);
    const { skippedAssets } = analyzeCycleHoists(tempDir);
    assert.deepEqual(skippedAssets, ['a.js', 'z.js']);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: non-chunk non-zstd parse failure still throws', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    fs.writeFileSync(path.join(tempDir, 'A.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(tempDir, 'g.js'), Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.from('data')]));
    assert.throws(() => analyzeCycleHoists(tempDir), /failed to parse/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: chunk file with zstd magic still throws', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    fs.writeFileSync(path.join(tempDir, 'A.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(tempDir, 'chunk-z.js'), Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.from('xxxxxx')]));
    assert.throws(() => analyzeCycleHoists(tempDir), /failed to parse/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('analyzeCycleHoists: acorn version mismatch throws', () => {
  const tempDir = makeTempDir('cycle-hoist-test-');
  try {
    // Create a minimal valid file
    fs.writeFileSync(
      path.join(tempDir, 'A.js'),
      'export const a = 1;\n'
    );

    assert.throws(() => {
      analyzeCycleHoists(tempDir, { acornVersionOverride: '9.9.9' });
    }, /analyzeCycleHoists: acorn version mismatch/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});


function withHooksFixture(files, fn) {
  const tempDir = makeTempDir('hooks-standalone-test-');
  try { for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(tempDir, name), content); return fn(tempDir); }
  finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
}
const qleSource = 'const qle=(e,o,r)=>uu()?ar(o,r(),e):{module:o,folder:e};';

test('discoverHooksStandalonePatches: local qle and hooksModule-independent audit', () => withHooksFixture({ 'chunk-x.js': qleSource + '({hooksModule:qle(import.meta.dir,x,y),[j|G]:1});' }, (dir) => assert.deepEqual(discoverHooksStandalonePatches(dir), [{ file: 'chunk-x.js', expectedOccurrences: 1 }])));
test('discoverHooksStandalonePatches: named import/export alias', () => withHooksFixture({ 'chunk-def.js': qleSource + 'export {qle as X};', 'chunk-use.js': 'import {X as qle} from "/$bunfs/root/chunk-def.js"; qle(import.meta.dir,x,y);' }, (dir) => assert.deepEqual(discoverHooksStandalonePatches(dir), [{ file: 'chunk-def.js', expectedOccurrences: 1 }])));
test('discoverHooksStandalonePatches: multiple covered occurrences produce one record', () => withHooksFixture({ 'chunk-x.js': qleSource + 'qle(import.meta.dir,x,y); qle(import.meta.dir,x,y);' }, (dir) => assert.deepEqual(discoverHooksStandalonePatches(dir), [{ file: 'chunk-x.js', expectedOccurrences: 1 }])));
test('discoverHooksStandalonePatches: zero dir and unrelated qle are empty', () => withHooksFixture({ 'chunk-x.js': qleSource + 'qle(Psr(x),x,y); import.meta.dirname;' }, (dir) => assert.deepEqual(discoverHooksStandalonePatches(dir), [])));
test('discoverHooksStandalonePatches: zstd assets skipped and results sorted', () => withHooksFixture({ 'chunk-real.js': qleSource + 'qle(import.meta.dir,x,y);', 'asset.js': Buffer.from([0x28,0xb5,0x2f,0xfd,0]) }, (dir) => assert.deepEqual(discoverHooksStandalonePatches(dir), [{ file: 'chunk-real.js', expectedOccurrences: 1 }])));
test('discoverHooksStandalonePatches: path/file and malformed positions reject', () => {
  const cases = ['foo(import.meta.path);', 'const d=import.meta.dir;', 'qle(x,import.meta.dir,y);', '({x:import.meta.dir});', 'x=import.meta.dir;', 'ns.qle(import.meta.dir,x,y);', 'qle?.(import.meta.dir,x,y);', '(await import("x")).qle(import.meta.dir,x,y);'];
  for (const source of cases) withHooksFixture({ 'chunk-bad.js': qleSource + source }, (dir) => assert.throws(() => discoverHooksStandalonePatches(dir), /chunk-bad\.js.*(G1|first argument|callee|optional|import\.meta\.path)/));
});
test('discoverHooksStandalonePatches: non-qle/default/namespace/missing/shadowed reject', () => {
  const cases = [
    { 'chunk-bad.js': 'const qle=(e,o,r)=>bad()?x(o,r()):{module:o,scan:e}; qle(import.meta.dir,x,y);' },
    { 'chunk-bad.js': 'import qle from "/$bunfs/root/chunk-def.js"; qle(import.meta.dir,x,y);', 'chunk-def.js': qleSource },
    { 'chunk-bad.js': 'import * as qle from "/$bunfs/root/chunk-def.js"; qle(import.meta.dir,x,y);', 'chunk-def.js': qleSource },
    { 'chunk-bad.js': 'qle(import.meta.dir,x,y);' },
    { 'chunk-bad.js': qleSource + 'function f(qle){ qle(import.meta.dir,x,y); }' },
    { 'chunk-bad.js': qleSource + 'const qle=1; qle(import.meta.dir,x,y);' },
  ];
  for (const files of cases) withHooksFixture(files, (dir) => assert.throws(() => discoverHooksStandalonePatches(dir), /G1|not qle-shaped|named import|failed to parse/));
});
test('discoverHooksStandalonePatches: export star/re-export and count mismatch reject', () => {
  for (const exportLine of ['export * from "/$bunfs/root/other.js";', 'export {qle} from "/$bunfs/root/other.js";']) withHooksFixture({ 'chunk-def.js': qleSource + exportLine, 'chunk-use.js': 'import {qle} from "/$bunfs/root/chunk-def.js"; qle(import.meta.dir,x,y);', 'other.js': qleSource }, (dir) => assert.throws(() => discoverHooksStandalonePatches(dir), /export|re-export|G1/));
  withHooksFixture({ 'chunk-x.js': qleSource + 'const text="' + qleSource + '"; qle(import.meta.dir,x,y);' }, (dir) => assert.throws(() => discoverHooksStandalonePatches(dir), /AST\/regex count mismatch/));
});
test('discoverHooksStandalonePatches: parse and acorn version failures', () => {
  withHooksFixture({ 'chunk-bad.js': 'this is {{{ invalid' }, (dir) => assert.throws(() => discoverHooksStandalonePatches(dir), /failed to parse/));
  withHooksFixture({ 'chunk-ok.js': 'export const x=1;' }, (dir) => assert.throws(() => discoverHooksStandalonePatches(dir, { acornVersionOverride: '9.9.9' }), /acorn version mismatch/));
});
test('discoverOffsets: non-ESM falls through, audit errors do not', () => withHooksFixture({ bin: 'x' }, (dir) => {
  const bin=path.join(dir,'bin'); const legacy=discoverOffsets(bin,dir,{classifyNativeFormat:()=>({format:'esm-chunked'}),discoverEsmChunkedOffsets:()=>{throw new NotEsmChunkedError('not esm');},discoverLegacyCjsOffsets:()=>({entry_format:'legacy-cjs'})}); assert.equal(legacy.entry_format,'legacy-cjs');
  let called=false; assert.throws(()=>discoverOffsets(bin,dir,{classifyNativeFormat:()=>({format:'esm-chunked'}),discoverEsmChunkedOffsets:()=>{throw new Error('audit failed');},discoverLegacyCjsOffsets:()=>{called=true;return null;}}),/audit failed/); assert.equal(called,false);
}));
test('discoverOffsets: malformed graph with trailer rejects without legacy detection', () => withHooksFixture({ bin: Buffer.concat([Buffer.from('malformed graph'), TRAILER]) }, (dir) => {
  const bin = path.join(dir, 'bin');
  let called = 0;
  assert.throws(() => discoverOffsets(bin, dir, { classifyNativeFormat: () => ({ format: 'esm-chunked' }), discoverLegacyCjsOffsets: () => { called += 1; return { entry_format: 'legacy-cjs' }; } }), /invalid trailer position/);
  assert.equal(called, 0);
}));
test('discoverOffsets: binary without trailer falls through to legacy detection', () => withHooksFixture({ bin: Buffer.from('no standalone module graph trailer') }, (dir) => {
  const bin = path.join(dir, 'bin');
  let called = 0;
  const result = discoverOffsets(bin, dir, { classifyNativeFormat: () => ({ format: 'unknown', reason: 'test' }), discoverLegacyCjsOffsets: () => { called += 1; return { entry_format: 'legacy-cjs' }; } });
  assert.equal(result.entry_format, 'legacy-cjs');
  assert.equal(called, 1);
}));
test('discoverOffsets: cycle analysis failure does not call legacy detector', () => withHooksFixture({ bin: 'x' }, (dir) => { let called=false; assert.throws(() => discoverOffsets(path.join(dir,'bin'),dir,{classifyNativeFormat:()=>({format:'esm-chunked'}),discoverEsmChunkedOffsets:()=>{throw new Error('cycle failed');},discoverLegacyCjsOffsets:()=>{called=true;return null;}}),/cycle failed/); assert.equal(called,false); }));
test('discoverOffsets: non-ESM/non-legacy preserves error wording', () => withHooksFixture({ bin: 'x' }, (dir) => assert.throws(() => discoverOffsets(path.join(dir,'bin'),dir,{classifyNativeFormat:()=>({format:'esm-chunked'}),discoverEsmChunkedOffsets:()=>{throw new NotEsmChunkedError('not esm');},discoverLegacyCjsOffsets:()=>null}), /failed to find embedded JS start marker.*legacy-cjs marker also not found/)));
test('main: discovery/fetch failure never logs offsets', () => { const logs=[]; assert.throws(()=>main({resolveVersion:()=> 'test',fetchNativeTarball:()=>{throw new Error('fetch stop');},log:(v)=>logs.push(v)}),/fetch stop/); assert.deepEqual(logs,[]); });
test('main: discoverOffsets failure never logs offsets', () => { const logs=[]; assert.throws(()=>main({resolveVersion:()=> 'test',fetchNativeTarball:(spec,packDir)=>{const tgz=path.join(packDir,'x.tgz');fs.writeFileSync(tgz,'tgz');return {tgzPath:tgz,tarballIntegrity:'x'};},run:(cmd,args)=>{fs.mkdirSync(path.join(args[3],'package','app','node_modules','@anthropic-ai','claude-code-linux-arm64'),{recursive:true});fs.writeFileSync(path.join(args[3],'package','app','node_modules','@anthropic-ai','claude-code-linux-arm64','claude'),'x');},discoverOffsets:()=>{throw new Error('discover failed');},log:(v)=>logs.push(v)}),/discover failed/); assert.deepEqual(logs,[]); });
test('main: successful result retains hooks_standalone_patches', () => {
  const work=makeTempDir('main-success-'); const logs=[]; try { const result=main({ resolveVersion:()=> 'test', fetchNativeTarball:(spec,packDir)=>{ const tgz=path.join(packDir,'x.tgz'); fs.writeFileSync(tgz,'tgz'); return {tgzPath:tgz,tarballIntegrity:'sha512-x'}; }, run:(cmd,args)=>{ fs.mkdirSync(path.join(args[3],'package','app','node_modules','@anthropic-ai','claude-code-linux-arm64'),{recursive:true}); fs.writeFileSync(path.join(args[3],'package','app','node_modules','@anthropic-ai','claude-code-linux-arm64','claude'),'x'); }, discoverOffsets:()=>({entry_format:'esm-chunked',hooks_standalone_patches:[{file:'chunk-q.js',expectedOccurrences:1}]}), log:(value)=>logs.push(value) }); assert.deepEqual(result.hooks_standalone_patches,[{file:'chunk-q.js',expectedOccurrences:1}]); assert.ok(logs.length>0); } finally { fs.rmSync(work,{recursive:true,force:true}); }
});
test('discoverHooksStandalonePatches: real 278 evidence fixture, when present', { skip: !process.env.CLAUDE_HOOKS_EVIDENCE_DIR ? 'CLAUDE_HOOKS_EVIDENCE_DIR が未設定' : false }, () => {
  const evidenceDir = process.env.CLAUDE_HOOKS_EVIDENCE_DIR;
  const chunkNames = ['7nckpqfv','exqqq1gf','rwsfe8md','6dtj2122','0sbxmwr4'];
  for (const n of chunkNames) {
    const file = path.join(evidenceDir, '278_chunk-' + n + '.js');
    if (!fs.existsSync(file)) throw new Error(`Evidence file not found: ${file}`);
  }
  const dir=makeTempDir('hooks-evidence-'); try { for (const n of chunkNames) fs.copyFileSync(path.join(evidenceDir,'278_chunk-'+n+'.js'),path.join(dir,'chunk-'+n+'.js')); assert.deepEqual(discoverHooksStandalonePatches(dir),[{file:'chunk-7nckpqfv.js',expectedOccurrences:1}]); } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

// --- native format detection (discoverOffsets / sha256FileSync) ---

const crypto = require('crypto');
const { discoverOffsets: discoverOffsetsForNative, sha256FileSync } = require('./termux-prepare-claude-native-version.js');
const bunfsExtract = require('../packages/claude-code/lib/bunfs-extract.js');

function writeSmallFile(dir, name, data) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, data);
  return file;
}

function spyFn(impl) {
  const spy = (...args) => {
    spy.calls += 1;
    return impl(...args);
  };
  spy.calls = 0;
  return spy;
}

test('discoverOffsets: native-elf classification returns native metadata without offsets', () => {
  const dir = makeTempDir('native-elf-test-');
  try {
    const bin = writeSmallFile(dir, 'claude', Buffer.from('\x7fELF-fake-native-binary'));
    const esmSpy = spyFn(() => { throw new Error('esm must not be called'); });
    const legacySpy = spyFn(() => { throw new Error('legacy must not be called'); });
    const result = discoverOffsetsForNative(bin, dir, {
      classifyNativeFormat: () => ({ format: 'native-elf' }),
      discoverEsmChunkedOffsets: esmSpy,
      discoverLegacyCjsOffsets: legacySpy,
      patchInterp: () => ({ patchedSha256: 'c'.repeat(64), changedRanges: [], alreadyPatched: false }),
    });
    assert.equal(result.entry_format, 'native-elf');
    assert.equal(result.binary_sha256, crypto.createHash('sha256').update(fs.readFileSync(bin)).digest('hex'));
    assert.equal(result.interp_path, '/data/data/com.termux/files/usr/glibc/lib/ld-linux-aarch64.so.1');
    assert.equal(result.binary_size, fs.statSync(bin).size);
    assert.equal(result.binary, bin);
    for (const key of ['entry_js_offset', 'entry_js_len', 'entry_js_size', 'num_modules', 'byte_count']) {
      assert.equal(Object.prototype.hasOwnProperty.call(result, key), false, `unexpected key ${key}`);
    }
    assert.equal(esmSpy.calls, 0);
    assert.equal(legacySpy.calls, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverOffsets: native-elf patchInterp stub receives loader and a copy, and its sha becomes patched_sha256', () => {
  const dir = makeTempDir('native-patch-stub-test-');
  try {
    const bin = writeSmallFile(dir, 'claude', Buffer.from('\x7fELF-fake-native-binary'));
    const patchSpy = spyFn((copy, opts) => {
      assert.notEqual(copy, bin);
      assert.equal(path.dirname(path.dirname(copy)), dir);
      assert.equal(opts.loader, '/data/data/com.termux/files/usr/glibc/lib/ld-linux-aarch64.so.1');
      return { patchedSha256: 'd'.repeat(64), changedRanges: [], alreadyPatched: false };
    });
    const result = discoverOffsetsForNative(bin, dir, {
      classifyNativeFormat: () => ({ format: 'native-elf' }),
      discoverEsmChunkedOffsets: spyFn(() => { throw new Error('esm must not be called'); }),
      discoverLegacyCjsOffsets: spyFn(() => { throw new Error('legacy must not be called'); }),
      patchInterp: patchSpy,
    });
    assert.equal(patchSpy.calls, 1);
    assert.equal(result.patched_sha256, 'd'.repeat(64));
    assert.notEqual(result.patched_sha256, result.binary_sha256);
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('patched-')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverOffsets: native-elf patchInterp failure is wrapped, leaves no temp dir, and keeps the original binary', () => {
  const dir = makeTempDir('native-patch-fail-test-');
  try {
    const original = Buffer.from('\x7fELF-fake-native-binary');
    const bin = writeSmallFile(dir, 'claude', original);
    assert.throws(
      () => discoverOffsetsForNative(bin, dir, {
        classifyNativeFormat: () => ({ format: 'native-elf' }),
        discoverEsmChunkedOffsets: spyFn(() => { throw new Error('esm must not be called'); }),
        discoverLegacyCjsOffsets: spyFn(() => { throw new Error('legacy must not be called'); }),
        patchInterp: () => { throw new Error('boom'); },
      }),
      (error) => error instanceof Error && error.message.startsWith('patchInterp failed:') && error.message.includes('boom'),
    );
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('patched-')), []);
    assert.deepEqual(fs.readFileSync(bin), original);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverOffsets: unknown classification skips the esm path and goes to legacy detection', () => {
  const dir = makeTempDir('unknown-fmt-test-');
  try {
    const bin = writeSmallFile(dir, 'claude', Buffer.from('plain'));
    const esmSpy = spyFn(() => ({ entry_format: 'esm-chunked', num_modules: 1, byte_count: 5, cycle_hoists: [], cycle_hoists_skipped_assets: [], hooks_standalone_patches: [] }));
    const legacySpy = spyFn(() => ({ entry_format: 'legacy-cjs' }));
    const result = discoverOffsetsForNative(bin, dir, {
      classifyNativeFormat: () => ({ format: 'unknown' }),
      discoverEsmChunkedOffsets: esmSpy,
      discoverLegacyCjsOffsets: legacySpy,
    });
    assert.equal(esmSpy.calls, 0);
    assert.equal(result.entry_format, 'legacy-cjs');
    assert.equal(legacySpy.calls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverOffsets: classifier throw is rethrown with a classifier error prefix', () => {
  const dir = makeTempDir('classifier-throw-test-');
  try {
    const bin = writeSmallFile(dir, 'claude', Buffer.from('plain'));
    const esmSpy = spyFn(() => { throw new Error('esm must not be called'); });
    assert.throws(
      () => discoverOffsetsForNative(bin, dir, {
        classifyNativeFormat: () => { throw new Error('boom'); },
        discoverEsmChunkedOffsets: esmSpy,
        discoverLegacyCjsOffsets: () => null,
      }),
      (error) => error.message.startsWith('classifier error:') && error.message.includes('boom'),
    );
    assert.equal(esmSpy.calls, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverEsmChunkedOffsets: contLen 0 entry throws a non-NotEsmChunked error without legacy fallback', () => {
  const dir = makeTempDir('contlen-zero-test-');
  const bin = writeSmallFile(dir, 'claude', Buffer.from('x'));
  const originalDiscover = bunfsExtract.discoverModuleGraph;
  const fd = fs.openSync(bin, 'r');
  try {
    bunfsExtract.discoverModuleGraph = () => ({ fd, entryModule: { contLen: 0 }, numModules: 1, byteCount: 0 });
    const legacySpy = spyFn(() => ({ entry_format: 'legacy-cjs' }));
    let caught;
    try {
      discoverOffsetsForNative(bin, dir, {
        classifyNativeFormat: () => ({ format: 'esm-chunked' }),
        discoverLegacyCjsOffsets: legacySpy,
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error);
    assert.equal(caught instanceof NotEsmChunkedError, false);
    assert.match(caught.message, /contLen=0/);
    assert.equal(legacySpy.calls, 0);
  } finally {
    bunfsExtract.discoverModuleGraph = originalDiscover;
    try { fs.closeSync(fd); } catch (_) { /* already closed by discoverEsmChunkedOffsets */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sha256FileSync: small file and sparse 3 MiB file match full-read digests', () => {
  const dir = makeTempDir('sha256-test-');
  try {
    const small = writeSmallFile(dir, 'small.bin', Buffer.from('small payload for sha256\n'));
    assert.equal(
      sha256FileSync(small),
      crypto.createHash('sha256').update(fs.readFileSync(small)).digest('hex'),
    );

    const sparse = path.join(dir, 'sparse.bin');
    fs.writeFileSync(sparse, Buffer.alloc(0));
    fs.truncateSync(sparse, 3 * 1024 * 1024);
    assert.equal(fs.statSync(sparse).size, 3 * 1024 * 1024);
    assert.equal(
      sha256FileSync(sparse),
      crypto.createHash('sha256').update(fs.readFileSync(sparse)).digest('hex'),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverOffsets (e): legacy-cjs classification skips the esm path', () => {
  const dir = makeTempDir('legacy-fmt-test-');
  try {
    const bin = writeSmallFile(dir, 'claude', Buffer.from('plain'));
    const esmSpy = spyFn(() => ({ entry_format: 'esm-chunked', num_modules: 1, byte_count: 5, cycle_hoists: [], cycle_hoists_skipped_assets: [], hooks_standalone_patches: [] }));
    const legacySpy = spyFn(() => ({ entry_format: 'legacy-cjs' }));
    const result = discoverOffsetsForNative(bin, dir, {
      classifyNativeFormat: () => ({ format: 'legacy-cjs', reason: 'test' }),
      discoverEsmChunkedOffsets: esmSpy,
      discoverLegacyCjsOffsets: legacySpy,
    });
    assert.equal(esmSpy.calls, 0);
    assert.equal(legacySpy.calls, 1);
    assert.equal(result.entry_format, 'legacy-cjs');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverOffsets (f): unknown classification without a legacy marker throws the unsupported-format error', () => {
  const dir = makeTempDir('unknown-nomarker-test-');
  try {
    const bin = writeSmallFile(dir, 'claude', Buffer.from('plain'));
    const esmSpy = spyFn(() => ({ entry_format: 'esm-chunked', num_modules: 1, byte_count: 5, cycle_hoists: [], cycle_hoists_skipped_assets: [], hooks_standalone_patches: [] }));
    const legacySpy = spyFn(() => null);
    assert.throws(
      () => discoverOffsetsForNative(bin, dir, {
        classifyNativeFormat: () => ({ format: 'unknown', reason: 'test' }),
        discoverEsmChunkedOffsets: esmSpy,
        discoverLegacyCjsOffsets: legacySpy,
      }),
      /unsupported native format \(test\): legacy-cjs marker not found/,
    );
    assert.equal(esmSpy.calls, 0);
    assert.equal(legacySpy.calls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverOffsets (g): undefined classifier result skips the esm path and goes to legacy detection', () => {
  const dir = makeTempDir('undefined-class-test-');
  try {
    const bin = writeSmallFile(dir, 'claude', Buffer.from('plain'));
    const esmSpy = spyFn(() => ({ entry_format: 'esm-chunked', num_modules: 1, byte_count: 5, cycle_hoists: [], cycle_hoists_skipped_assets: [], hooks_standalone_patches: [] }));
    const legacySpy = spyFn(() => ({ entry_format: 'legacy-cjs' }));
    const result = discoverOffsetsForNative(bin, dir, {
      classifyNativeFormat: () => undefined,
      discoverEsmChunkedOffsets: esmSpy,
      discoverLegacyCjsOffsets: legacySpy,
    });
    assert.equal(esmSpy.calls, 0);
    assert.equal(legacySpy.calls, 1);
    assert.equal(result.entry_format, 'legacy-cjs');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- real native-elf binaries (gated by CC_REAL_ELF_DIR) ---
const REAL_DIR = process.env.CC_REAL_ELF_DIR;
const REAL_OPTS = REAL_DIR ? {} : { skip: 'CC_REAL_ELF_DIR is not set' };
const REAL_NATIVE_CASES = [
  { name: 'v2346/claude346.orig', rel: path.join('v2346', 'claude346.orig'), expected: 'f57c48102bbf4c14756dd0a9891d08aa15dde921aef90f95b756e0e5e154ff80' },
  { name: 'claude.orig', rel: 'claude.orig', expected: '0b22ac377cf2453456afe13bc2ff1d1ab4f4e52577b1a88bbbc138612e4a42e0' },
];

for (const realCase of REAL_NATIVE_CASES) {
  test(`discoverOffsets: real native-elf ${realCase.name} yields the expected patched_sha256`, REAL_OPTS, () => {
    const bin = path.join(REAL_DIR, realCase.rel);
    const dir = makeTempDir('native-real-test-');
    try {
      const before = sha256FileSync(bin);
      const result = discoverOffsetsForNative(bin, dir);
      assert.equal(result.entry_format, 'native-elf');
      assert.equal(result.binary_sha256, before);
      assert.equal(result.patched_sha256, realCase.expected);
      assert.notEqual(result.patched_sha256, result.binary_sha256);
      assert.equal(sha256FileSync(bin), before);
      assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('patched-')), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
