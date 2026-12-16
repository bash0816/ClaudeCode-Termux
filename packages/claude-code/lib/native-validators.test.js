'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateEsmChunkedOffsets,
  validateNativeElfFile,
  validateOffsets,
} = require('./native-validators.js');

const {
  discoverModuleGraph,
} = require('./bunfs-extract.js');

const TRAILER = '\n---- Bun! ----\n';

// StandaloneModuleGraphの最小合成バイナリを構築する。
// レイアウト: [preamble padding][module contents][module table][Offsets(32byte)][trailer]
function buildSyntheticBinary({ modules, entryPointId, corruptTrailer = false, preamblePadding = 64, preamble = null }) {
  const nameBuffers = modules.map((m) => Buffer.from(m.name, 'utf8'));
  const contentBuffers = modules.map((m) => Buffer.from(m.content ?? '', 'utf8'));

  const dataParts = [];
  const nameOffsets = [];
  const contOffsets = [];
  let cursor = 0;
  for (let i = 0; i < modules.length; i += 1) {
    nameOffsets.push(cursor);
    dataParts.push(nameBuffers[i]);
    cursor += nameBuffers[i].length;
  }
  for (let i = 0; i < modules.length; i += 1) {
    contOffsets.push(cursor);
    dataParts.push(contentBuffers[i]);
    cursor += contentBuffers[i].length;
  }
  const byteCountBeforeTable = cursor;

  const MODULE_TABLE_ENTRY_SIZE = 52;
  const modTable = Buffer.alloc(MODULE_TABLE_ENTRY_SIZE * modules.length);
  for (let i = 0; i < modules.length; i += 1) {
    const base = i * MODULE_TABLE_ENTRY_SIZE;
    modTable.writeUInt32LE(nameOffsets[i], base);
    modTable.writeUInt32LE(nameBuffers[i].length, base + 4);
    modTable.writeUInt32LE(contOffsets[i], base + 8);
    modTable.writeUInt32LE(contentBuffers[i].length, base + 12);
    modTable[base + 49] = modules[i].loader ?? 1; // 1 = js
  }
  const modulesOffset = byteCountBeforeTable;
  const modulesLength = modTable.length;
  const byteCount = byteCountBeforeTable + modulesLength;

  const offsetsBuf = Buffer.alloc(32);
  offsetsBuf.writeBigUInt64LE(BigInt(byteCount), 0);
  offsetsBuf.writeUInt32LE(modulesOffset, 8);
  offsetsBuf.writeUInt32LE(modulesLength, 12);
  offsetsBuf.writeUInt32LE(entryPointId, 16);

  const trailerBuf = Buffer.from(corruptTrailer ? '\n---- NOT BUN ----\n' : TRAILER, 'utf8');

  return Buffer.concat([
    preamble ?? Buffer.alloc(preamblePadding),
    ...dataParts,
    modTable,
    offsetsBuf,
    trailerBuf,
  ]);
}

function writeTempBinary(buf) {
  const file = path.join(os.tmpdir(), `native-validators-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(file, buf);
  return file;
}

const ELF_MAGIC_BYTES = [0x7f, 0x45, 0x4c, 0x46];

// 64bit・little-endian・AArch64 のELFヘッダを模した64byteプリアンブルを構築する。
function buildElfPreamble({ magic = ELF_MAGIC_BYTES, elfClass = 2, dataEncoding = 1, machine = 183 } = {}) {
  const buf = Buffer.alloc(64);
  Buffer.from(magic).copy(buf, 0);
  buf[4] = elfClass; // EI_CLASS
  buf[5] = dataEncoding; // EI_DATA
  buf[6] = 1; // EI_VERSION
  buf.writeUInt16LE(2, 16); // e_type = ET_EXEC
  buf.writeUInt16LE(machine, 18); // e_machine
  return buf;
}

// entry module の contLen が 0 なら native-elf、0 より大きければ esm-chunked 相当の合成バイナリ。
function buildElfFixture({ content = '', elf } = {}) {
  return buildSyntheticBinary({
    modules: [{ name: '/$bunfs/root/cli', content }],
    entryPointId: 0,
    preamble: buildElfPreamble(elf),
  });
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function auditedFromGraph(file, overrides = {}) {
  const graph = discoverModuleGraph(file);
  try {
    return {
      num_modules: graph.numModules,
      byte_count: graph.byteCount,
      entry_format: 'esm-chunked',
      cycle_hoists: [],
      ...overrides,
    };
  } finally {
    fs.closeSync(graph.fd);
  }
}

async function assertNativeElfRejects(buf, pinOverrides, pattern) {
  const file = writeTempBinary(buf);
  try {
    const pin = { binary_size: buf.length, binary_sha256: sha256Hex(buf), ...pinOverrides };
    await assert.rejects(validateNativeElfFile(file, pin), pattern);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

test('validateOffsets rejects unknown entry_format', () => {
  const file = writeTempBinary(Buffer.alloc(16));
  try {
    assert.throws(
      () => validateOffsets(file, { entry_format: 'bogus' }, '9.9.9'),
      /unsupported entry_format: bogus/,
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateOffsets routes unset, null, empty and legacy-cjs formats to legacy checks', () => {
  const file = writeTempBinary(Buffer.alloc(16));
  try {
    const cases = [{}, { entry_format: undefined }, { entry_format: null }, { entry_format: '' }, { entry_format: 'legacy-cjs' }];
    for (const audited of cases) {
      assert.throws(
        () => validateOffsets(file, audited, '9.9.9'),
        /invalid audited offsets/,
      );
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateOffsets routes esm-chunked to esm checks', () => {
  const file = writeTempBinary(buildElfFixture({ content: 'export default 1;' }));
  try {
    assert.doesNotThrow(() => validateOffsets(file, auditedFromGraph(file), '9.9.9'));
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateOffsets rejects native-elf and points to validateNativeElfFile', () => {
  const file = writeTempBinary(buildElfFixture());
  try {
    assert.throws(
      () => validateOffsets(file, { entry_format: 'native-elf' }, '9.9.9'),
      /validateNativeElfFile/,
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateEsmChunkedOffsets rejects entry module with contLen 0', () => {
  const file = writeTempBinary(buildSyntheticBinary({
    modules: [{ name: '/$bunfs/root/cli', content: '' }],
    entryPointId: 0,
  }));
  try {
    assert.throws(
      () => validateEsmChunkedOffsets(file, auditedFromGraph(file), '9.9.9'),
      /entry module has no embedded content \(contLen=0\): not an esm-chunked layout/,
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateNativeElfFile accepts a matching native-elf binary', async () => {
  const buf = buildElfFixture();
  const file = writeTempBinary(buf);
  try {
    await assert.doesNotReject(
      validateNativeElfFile(file, { binary_size: buf.length, binary_sha256: sha256Hex(buf) }),
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateNativeElfFile rejects size mismatch', async () => {
  await assertNativeElfRejects(buildElfFixture(), { binary_size: 1 }, /native-elf binary size mismatch/);
});

test('validateNativeElfFile rejects sha256 mismatch', async () => {
  await assertNativeElfRejects(buildElfFixture(), { binary_sha256: '0'.repeat(64) }, /native-elf binary sha256 mismatch/);
});

test('validateNativeElfFile rejects non-ELF magic', async () => {
  await assertNativeElfRejects(buildElfFixture({ elf: { magic: [0, 0, 0, 0] } }), {}, /magic mismatch/);
});

test('validateNativeElfFile rejects 32-bit ELF', async () => {
  await assertNativeElfRejects(buildElfFixture({ elf: { elfClass: 1 } }), {}, /EI_CLASS=1, expected 2/);
});

test('validateNativeElfFile rejects non-AArch64 e_machine', async () => {
  await assertNativeElfRejects(buildElfFixture({ elf: { machine: 62 } }), {}, /e_machine=62, expected 183/);
});

test('validateNativeElfFile rejects when classification is not native-elf (contLen > 0)', async () => {
  await assertNativeElfRejects(
    buildElfFixture({ content: 'export default 1;' }),
    {},
    /native-elf classification failed: format=esm-chunked/,
  );
});

test('validateNativeElfFile checks the sha256 digest before classifying (classifier-failing content + wrong digest)', async () => {
  // Content would fail classification (esm-chunked). A wrong digest must surface first,
  // which proves the digest is verified before classifyNativeFormat runs.
  await assertNativeElfRejects(
    buildElfFixture({ content: 'export default 1;' }),
    { binary_sha256: '0'.repeat(64) },
    /native-elf binary sha256 mismatch/,
  );
});

test('validateNativeElfFile rejects pins with missing keys', async () => {
  const buf = buildElfFixture();
  const file = writeTempBinary(buf);
  try {
    await assert.rejects(
      validateNativeElfFile(file, { binary_sha256: sha256Hex(buf) }),
      /native-elf pin is missing binary_size/,
    );
    await assert.rejects(
      validateNativeElfFile(file, { binary_size: buf.length }),
      /native-elf pin is missing binary_sha256/,
    );
    await assert.rejects(
      validateNativeElfFile(file, undefined),
      /native-elf pin is missing binary_size/,
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateEsmChunkedOffsets accepts matching num_modules and byte_count', () => {
  const buf = buildSyntheticBinary({
    modules: [
      { name: '/$bunfs/root/cli', content: 'export default 1;' },
    ],
    entryPointId: 0,
  });
  const file = writeTempBinary(buf);
  try {
    const graph = discoverModuleGraph(file);
    try {
      const audited = {
        num_modules: graph.numModules,
        byte_count: graph.byteCount,
        entry_format: 'esm-chunked',
        cycle_hoists: [],
      };
      assert.doesNotThrow(() => validateEsmChunkedOffsets(file, audited, '9.9.9'));
    } finally {
      fs.closeSync(graph.fd);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateEsmChunkedOffsets rejects mismatched num_modules', () => {
  const buf = buildSyntheticBinary({
    modules: [
      { name: '/$bunfs/root/cli', content: 'export default 1;' },
    ],
    entryPointId: 0,
  });
  const file = writeTempBinary(buf);
  try {
    const graph = discoverModuleGraph(file);
    try {
      const audited = {
        num_modules: graph.numModules + 1, // intentionally wrong
        byte_count: graph.byteCount,
        entry_format: 'esm-chunked',
        cycle_hoists: [],
      };
      assert.throws(
        () => validateEsmChunkedOffsets(file, audited, '9.9.9'),
        /num_modules mismatch/,
      );
    } finally {
      fs.closeSync(graph.fd);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('validateEsmChunkedOffsets rejects mismatched byte_count', () => {
  const buf = buildSyntheticBinary({
    modules: [
      { name: '/$bunfs/root/cli', content: 'export default 1;' },
    ],
    entryPointId: 0,
  });
  const file = writeTempBinary(buf);
  try {
    const graph = discoverModuleGraph(file);
    try {
      const audited = {
        num_modules: graph.numModules,
        byte_count: graph.byteCount + 1, // intentionally wrong
        entry_format: 'esm-chunked',
        cycle_hoists: [],
      };
      assert.throws(
        () => validateEsmChunkedOffsets(file, audited, '9.9.9'),
        /byte_count mismatch/,
      );
    } finally {
      fs.closeSync(graph.fd);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
});
