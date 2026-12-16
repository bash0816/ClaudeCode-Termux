'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { classifyNativeFormat } = require('./classify-native-format');

const ENTRY = '/$bunfs/root/cli';
const TRAILER = Buffer.from('\n---- Bun! ----\n');
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const OFFSETS_STRUCT_SIZE = 32;
const MODULE_TABLE_ENTRY_SIZE = 52;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'classify-native-format-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let fileCounter = 0;
function writeFixture(buf) {
  fileCounter += 1;
  const file = path.join(dir, `fixture-${fileCounter}.bin`);
  fs.writeFileSync(file, buf);
  return file;
}

// Builds the data region, module table, Offsets struct and trailer in the
// layout that discoverModuleGraph expects (dataStart = 0).
function buildParts(opts) {
  const {
    modules,
    entryPointId = 0,
    elf = true,
    tableExtraBytes = 0,
    byteCountDelta = 0,
  } = opts;
  const chunks = [];
  let cursor = 0;
  const push = (buf) => {
    const off = cursor;
    chunks.push(buf);
    cursor += buf.length;
    return off;
  };

  const header = Buffer.alloc(64, 0x41);
  if (elf) ELF_MAGIC.copy(header, 0);
  push(header);

  const rows = modules.map((m) => {
    const nameBuf = Buffer.from(m.name, 'utf8');
    const nameOff = push(nameBuf);
    const contBuf = Buffer.from(m.content ?? '', 'utf8');
    const contOff = push(contBuf);
    return {
      nameOff,
      nameLen: nameBuf.length,
      contOff,
      contLen: m.contLen ?? contBuf.length,
      loader: m.loader ?? 0,
    };
  });

  const table = Buffer.alloc(rows.length * MODULE_TABLE_ENTRY_SIZE + tableExtraBytes);
  rows.forEach((row, i) => {
    const base = i * MODULE_TABLE_ENTRY_SIZE;
    table.writeUInt32LE(row.nameOff, base);
    table.writeUInt32LE(row.nameLen, base + 4);
    table.writeUInt32LE(row.contOff, base + 8);
    table.writeUInt32LE(row.contLen, base + 12);
    table[base + 49] = row.loader;
  });
  const modulesOffset = push(table);
  const modulesLength = table.length;

  const data = Buffer.concat(chunks);
  const byteCount = data.length + byteCountDelta;

  const offsets = Buffer.alloc(OFFSETS_STRUCT_SIZE);
  offsets.writeBigUInt64LE(BigInt(byteCount), 0);
  offsets.writeUInt32LE(modulesOffset, 8);
  offsets.writeUInt32LE(modulesLength, 12);
  offsets.writeUInt32LE(entryPointId, 16);

  return { data, tail: Buffer.concat([offsets, TRAILER]), byteCount };
}

function buildBinary(opts) {
  const { data, tail } = buildParts(opts);
  return opts.omitTrailer ? data : Buffer.concat([data, tail]);
}

const ESM_CONTENT = '// generated\nimport { x } from "./chunk.js";\nexport default x;\n';
const LEGACY_CONTENT =
  '// generated\n(function(exports, require, module, __filename, __dirname) {\nmodule.exports = 1;\n})\n';

test('contLen 0 entry is classified as native-elf', () => {
  const file = writeFixture(
    buildBinary({
      modules: [
        { name: '/$bunfs/root/a.js', content: 'x' },
        { name: '/$bunfs/root/b.js', content: 'y' },
        { name: ENTRY, content: '', contLen: 0 },
      ],
      entryPointId: 2,
    }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'native-elf');
  assert.equal(result.numRows, 3);
  assert.equal(result.entryName, ENTRY);
  assert.equal(result.entryContLen, 0);
  assert.equal(typeof result.reason, 'string');
});

test('contLen > 0 entry without legacy wrapper is classified as esm-chunked', () => {
  const file = writeFixture(
    buildBinary({
      modules: [
        { name: '/$bunfs/root/chunk.js', content: 'export const x = 1;' },
        { name: ENTRY, content: ESM_CONTENT },
      ],
      entryPointId: 1,
    }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'esm-chunked');
  assert.equal(result.numRows, 2);
  assert.equal(result.entryName, ENTRY);
  assert.equal(result.entryContLen, Buffer.byteLength(ESM_CONTENT));
});

test('contLen > 0 entry with legacy CJS wrapper prefix is classified as legacy-cjs', () => {
  const file = writeFixture(
    buildBinary({
      modules: [{ name: ENTRY, content: LEGACY_CONTENT }],
      entryPointId: 0,
    }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'legacy-cjs');
  assert.equal(result.numRows, 1);
  assert.equal(result.entryContLen, Buffer.byteLength(LEGACY_CONTENT));
});

test('legacy wrapper without leading comment or paren is also legacy-cjs', () => {
  const content = 'function(exports, require, module, __filename, __dirname) {\n1\n}';
  const file = writeFixture(buildBinary({ modules: [{ name: ENTRY, content }] }));
  assert.equal(classifyNativeFormat(file).format, 'legacy-cjs');
});

test('missing trailer is unknown with a reason', () => {
  const full = buildBinary({ modules: [{ name: ENTRY, content: ESM_CONTENT }] });
  const file = writeFixture(buildBinary({ modules: [{ name: ENTRY, content: ESM_CONTENT }], omitTrailer: true }));
  assert.equal(fs.statSync(file).size, full.length - TRAILER.length - OFFSETS_STRUCT_SIZE);
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.equal(result.numRows, null);
  assert.equal(result.entryName, null);
  assert.equal(result.entryContLen, null);
  assert.match(result.reason, /trailer not found/);
});

test('truncated file that cuts into the trailer is unknown', () => {
  const full = buildBinary({ modules: [{ name: ENTRY, content: ESM_CONTENT }] });
  const file = writeFixture(full.subarray(0, full.length - 10));
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.match(result.reason, /trailer not found/);
});

test('module table length not a multiple of entry size is unknown', () => {
  const file = writeFixture(
    buildBinary({ modules: [{ name: ENTRY, content: ESM_CONTENT }], tableExtraBytes: 1 }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.match(result.reason, /not a multiple of entry size/);
});

test('module table extending beyond byte_count is unknown', () => {
  const file = writeFixture(
    buildBinary({ modules: [{ name: ENTRY, content: ESM_CONTENT }], byteCountDelta: -10 }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.match(result.reason, /beyond byte_count/);
});

test('entry_point_id with no matching module row is unknown', () => {
  const file = writeFixture(
    buildBinary({ modules: [{ name: ENTRY, content: ESM_CONTENT }], entryPointId: 5 }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.match(result.reason, /entry_point_id 5 out of range/);
});

test('entry module with a different name is unknown', () => {
  const file = writeFixture(
    buildBinary({ modules: [{ name: '/$bunfs/root/other', content: ESM_CONTENT }] }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.equal(result.entryName, null);
  assert.match(result.reason, /entry module name is not/);
});

test('non-ELF input with a valid module graph is unknown', () => {
  const file = writeFixture(
    buildBinary({ modules: [{ name: ENTRY, content: ESM_CONTENT }], elf: false }),
  );
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.match(result.reason, /ELF magic/);
});

test('empty file is unknown', () => {
  const file = writeFixture(Buffer.alloc(0));
  const result = classifyNativeFormat(file);
  assert.equal(result.format, 'unknown');
  assert.match(result.reason, /trailer not found/);
});

test('missing file is unknown instead of throwing', () => {
  const result = classifyNativeFormat(path.join(dir, 'does-not-exist.bin'));
  assert.equal(result.format, 'unknown');
  assert.equal(typeof result.reason, 'string');
});

test('large sparse file is classified quickly using ranged reads', () => {
  const SPARSE_SIZE = 256 * 1024 * 1024;
  const { data, tail, byteCount } = buildParts({
    modules: [{ name: ENTRY, content: ESM_CONTENT }],
    byteCountDelta: SPARSE_SIZE - 0,
  });
  // byteCountDelta is applied to the Offsets struct only; the tail sits at the
  // declared byte_count position, leaving a hole in between.
  const file = path.join(dir, 'sparse.bin');
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeSync(fd, data, 0, data.length, 0);
    fs.writeSync(fd, tail, 0, tail.length, byteCount);
  } finally {
    fs.closeSync(fd);
  }
  assert.ok(fs.statSync(file).size >= SPARSE_SIZE, 'fixture must be a large sparse file');
  const started = process.hrtime.bigint();
  const result = classifyNativeFormat(file);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  // The layout is valid: the tail sits at the declared byte_count, so dataStart
  // resolves to 0 and the ESM entry is found and classified.
  assert.equal(result.format, 'esm-chunked');
  assert.ok(elapsedMs < 2000, `classification took ${elapsedMs.toFixed(0)} ms`);
});

test('classifier source contains no whole-file read APIs', () => {
  const sources = [
    path.join(__dirname, 'classify-native-format.js'),
    path.join(__dirname, 'bunfs-extract.js'),
  ];
  for (const src of sources) {
    const text = fs.readFileSync(src, 'utf8');
    assert.doesNotMatch(text, /readFileSync|readFile\(|createReadStream/, path.basename(src));
  }
});
