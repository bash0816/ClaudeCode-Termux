'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { patchInterp, ORIGINAL_INTERP } = require('./elf-interp-patch.js');

const ORIG_BYTES = Buffer.from(`${ORIGINAL_INTERP}\0`, 'utf8');
const LOADER_A = '/opt/cc-test/lib/ld-linux-aarch64.so.1';
const LOADER_B = '/x/ld.so.1';
const FILE_SIZE = 0x500;
const PHOFF = 64;
const PH_INTERP = PHOFF;
const PH_LOAD = PHOFF + 56;
const PH_NOTE = PHOFF + 112;
const PHDR_SIZE_TEST = 56;
const INTERP_OFF = 0x100;
const NOTE_OFF = 0x200;
const BUN_DESC_OFF = 0x210;
const BUN_DESC_END = 0x410;
const LOAD_VADDR = 0x10000;
const BUN_NAME = Buffer.from('Bun\0', 'utf8');
const GNU_NAME = Buffer.from('GNU\0', 'utf8');
const REAL_DIR = process.env.CC_REAL_ELF_DIR;
const REAL_OPTS = REAL_DIR ? {} : { skip: 'CC_REAL_ELF_DIR is not set' };

let tmpDir;
let counter = 0;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elf-interp-test-'));
});

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writeTemp(buf) {
  counter += 1;
  const filePath = path.join(tmpDir, `case-${counter}.elf`);
  fs.writeFileSync(filePath, buf);
  return filePath;
}

function align4(n) {
  return Math.ceil(n / 4) * 4;
}

function writePhdr(buf, off, f) {
  buf.writeUInt32LE(f.type, off);
  buf.writeUInt32LE(f.flags ?? 0, off + 4);
  buf.writeBigUInt64LE(BigInt(f.offset), off + 8);
  buf.writeBigUInt64LE(BigInt(f.vaddr), off + 16);
  buf.writeBigUInt64LE(BigInt(f.paddr), off + 24);
  buf.writeBigUInt64LE(BigInt(f.filesz), off + 32);
  buf.writeBigUInt64LE(BigInt(f.memsz), off + 40);
  buf.writeBigUInt64LE(BigInt(f.align), off + 48);
}

function readPhdr(buf, off) {
  return {
    type: buf.readUInt32LE(off),
    offset: Number(buf.readBigUInt64LE(off + 8)),
    vaddr: Number(buf.readBigUInt64LE(off + 16)),
    paddr: Number(buf.readBigUInt64LE(off + 24)),
    filesz: Number(buf.readBigUInt64LE(off + 32)),
    memsz: Number(buf.readBigUInt64LE(off + 40)),
  };
}

// Writes one note at `off` and returns the offset just past its padded end.
function writeNote(buf, off, name, desc, type = 1) {
  buf.writeUInt32LE(name.length, off);
  buf.writeUInt32LE(desc.length, off + 4);
  buf.writeUInt32LE(type, off + 8);
  name.copy(buf, off + 12);
  const descOff = off + 12 + align4(name.length);
  desc.copy(buf, descOff);
  return descOff + align4(desc.length);
}

// Builds a minimal AArch64 ELF64 little-endian file with three program headers:
// PT_INTERP, PT_LOAD (covering loadFilesz bytes from offset 0) and PT_NOTE.
// The Bun note's descriptor is zero-filled, except for an optional non-zero
// byte at descNonZeroAt (relative to the descriptor start). A non-Bun note
// with a non-zero descriptor follows the Bun note.
function makeElf(opts = {}) {
  const fileSize = opts.fileSize ?? FILE_SIZE;
  const interpOff = opts.interpOff ?? INTERP_OFF;
  const buf = Buffer.alloc(fileSize);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(buf, 0);
  buf[4] = 2; // ELFCLASS64
  buf[5] = 1; // ELFDATA2LSB
  buf[6] = 1; // EV_CURRENT
  buf.writeUInt16LE(3, 0x10); // ET_DYN
  buf.writeUInt16LE(183, 0x12); // EM_AARCH64
  buf.writeUInt32LE(1, 0x14);
  buf.writeBigUInt64LE(BigInt(PHOFF), 0x20);
  buf.writeUInt16LE(64, 0x34);
  buf.writeUInt16LE(56, 0x36);
  buf.writeUInt16LE(3, 0x38);

  ORIG_BYTES.copy(buf, interpOff);

  let noteEnd;
  if (opts.bun === false) {
    noteEnd = writeNote(buf, NOTE_OFF, GNU_NAME, Buffer.from('ABCD', 'utf8'));
  } else {
    const desc = Buffer.alloc(BUN_DESC_END - BUN_DESC_OFF);
    if (opts.descNonZeroAt !== undefined) desc[opts.descNonZeroAt] = 0x41;
    const bunEnd = writeNote(buf, NOTE_OFF, opts.bunName ?? BUN_NAME, desc);
    noteEnd = writeNote(buf, bunEnd, GNU_NAME, Buffer.from('ABCD', 'utf8'));
  }

  writePhdr(buf, PH_INTERP, {
    type: 3,
    offset: interpOff,
    vaddr: interpOff + LOAD_VADDR,
    paddr: interpOff + LOAD_VADDR,
    filesz: ORIG_BYTES.length,
    memsz: ORIG_BYTES.length,
    align: 1,
  });
  writePhdr(buf, PH_LOAD, {
    type: 1,
    flags: 5,
    offset: 0,
    vaddr: LOAD_VADDR,
    paddr: LOAD_VADDR,
    filesz: opts.loadFilesz ?? fileSize,
    memsz: fileSize,
    align: 0x1000,
  });
  writePhdr(buf, PH_NOTE, {
    type: 4,
    offset: NOTE_OFF,
    vaddr: NOTE_OFF + LOAD_VADDR,
    paddr: NOTE_OFF + LOAD_VADDR,
    filesz: noteEnd - NOTE_OFF,
    memsz: noteEnd - NOTE_OFF,
    align: 4,
  });
  return buf;
}

// Appends a zero-filled Bun note at `off` in a new PT_NOTE segment, bumping e_phnum.
function addBunNoteSegment(buf, off, descSize) {
  const end = writeNote(buf, off, BUN_NAME, Buffer.alloc(descSize));
  const phIndex = buf.readUInt16LE(0x38);
  writePhdr(buf, PHOFF + phIndex * PHDR_SIZE_TEST, {
    type: 4,
    offset: off,
    vaddr: off + LOAD_VADDR,
    paddr: off + LOAD_VADDR,
    filesz: end - off,
    memsz: end - off,
    align: 4,
  });
  buf.writeUInt16LE(phIndex + 1, 0x38);
  return buf;
}

function assertDiffWithin(original, updated, ranges) {
  assert.equal(updated.length, original.length);
  for (let i = 0; i < original.length; i += 1) {
    if (original[i] !== updated[i]) {
      assert.ok(
        ranges.some((r) => i >= r.start && i < r.end),
        `byte ${i} changed outside the reported ranges`,
      );
    }
  }
}

test('patches the interpreter and verifies the written program header and string', () => {
  const original = makeElf();
  const filePath = writeTemp(original);
  const result = patchInterp(filePath, { loader: LOADER_A });
  const updated = fs.readFileSync(filePath);
  const need = Buffer.byteLength(LOADER_A) + 1;

  assert.equal(result.alreadyPatched, false);
  assert.equal(result.patchedSha256, sha256(updated));

  const interp = readPhdr(updated, PH_INTERP);
  assert.equal(interp.type, 3);
  assert.equal(interp.offset, 0x300);
  assert.equal(interp.offset % 0x100, 0);
  assert.ok(interp.offset >= BUN_DESC_OFF);
  assert.equal(interp.vaddr, interp.offset + LOAD_VADDR);
  assert.equal(interp.paddr, interp.vaddr);
  assert.equal(interp.filesz, need);
  assert.equal(interp.memsz, need);
  assert.equal(
    updated.subarray(interp.offset, interp.offset + need).toString('utf8'),
    `${LOADER_A}\0`,
  );

  assert.equal(result.changedRanges.length, 6);
  assert.ok(result.changedRanges.some((r) => r.start === interp.offset && r.end === interp.offset + need));
  assertDiffWithin(original, updated, result.changedRanges);
});

test('second application reports alreadyPatched and leaves the bytes unchanged', () => {
  const filePath = writeTemp(makeElf());
  const first = patchInterp(filePath, { loader: LOADER_A });
  const bytesBefore = fs.readFileSync(filePath);

  const second = patchInterp(filePath, { loader: LOADER_A });

  assert.equal(second.alreadyPatched, true);
  assert.deepEqual(second.changedRanges, []);
  assert.equal(second.patchedSha256, first.patchedSha256);
  assert.ok(fs.readFileSync(filePath).equals(bytesBefore));
});

test('custom loader of a different length is written and referenced', () => {
  for (const loader of [LOADER_A, LOADER_B]) {
    const filePath = writeTemp(makeElf());
    const result = patchInterp(filePath, { loader });
    const updated = fs.readFileSync(filePath);
    const need = Buffer.byteLength(loader) + 1;
    const interp = readPhdr(updated, PH_INTERP);

    assert.equal(interp.filesz, need);
    assert.equal(interp.memsz, need);
    assert.equal(interp.offset % 0x100, 0);
    assert.ok(interp.offset >= BUN_DESC_OFF);
    assert.ok(interp.offset + need <= BUN_DESC_END);
    assert.equal(updated.subarray(interp.offset, interp.offset + need).toString('utf8'), `${loader}\0`);
    assert.equal(result.patchedSha256, sha256(updated));
  }
});

function failureCase(name, build, pattern) {
  test(name, () => {
    const filePath = writeTemp(build());
    const before = sha256(fs.readFileSync(filePath));
    assert.throws(() => patchInterp(filePath, { loader: LOADER_A }), { name: 'Error', message: pattern });
    assert.equal(sha256(fs.readFileSync(filePath)), before);
  });
}

failureCase('rejects a file that is not ELF', () => Buffer.alloc(200, 0x78), /not an ELF file/);

failureCase('rejects a 32-bit ELF file', () => {
  const buf = makeElf();
  buf[4] = 1;
  return buf;
}, /not a 64-bit ELF file/);

failureCase('rejects a big-endian ELF file', () => {
  const buf = makeElf();
  buf[5] = 2;
  return buf;
}, /not a little-endian ELF file/);

failureCase('rejects a wrong e_machine', () => {
  const buf = makeElf();
  buf.writeUInt16LE(62, 0x12);
  return buf;
}, /e_machine is 62/);

failureCase('rejects a file without PT_INTERP', () => {
  const buf = makeElf();
  buf.writeUInt32LE(0, PH_INTERP);
  return buf;
}, /expected exactly one PT_INTERP, found 0/);

failureCase('rejects a file with multiple PT_INTERP headers', () => {
  const buf = makeElf();
  buf.writeUInt32LE(3, PH_NOTE);
  return buf;
}, /expected exactly one PT_INTERP, found 2/);

failureCase('rejects an interpreter string other than the original', () => {
  const buf = makeElf();
  Buffer.from(`${ORIGINAL_INTERP.replace('.so.1', '.so.2')}\0`, 'utf8').copy(buf, INTERP_OFF);
  return buf;
}, /PT_INTERP string is neither the original interpreter nor the given loader/);

failureCase('rejects a Bun note with too little zero padding', () => makeElf({ descNonZeroAt: 0x10 }),
  /not enough zero padding/);

failureCase('rejects a file without a Bun note', () => makeElf({ bun: false }), /Bun note not found/);

failureCase('rejects a note whose name is not Bun', () => makeElf({ bunName: Buffer.from('Bunx', 'utf8') }),
  /Bun note not found/);

failureCase('rejects a write target outside the first PT_LOAD segment', () => makeElf({ loadFilesz: 0x300 }),
  /write target lies outside the first PT_LOAD segment/);

failureCase('rejects a PT_LOAD vaddr whose computed PT_INTERP fields exceed the safe integer range', () => {
  const buf = makeElf();
  buf.writeBigUInt64LE(2n ** 53n - 2n, PH_LOAD + 16);
  return buf;
}, /computed PT_INTERP fields are not safe integers/);

failureCase('rejects a PT_LOAD vaddr below its file offset', () => {
  const buf = makeElf();
  buf.writeBigUInt64LE(0x100n, PH_LOAD + 8);
  buf.writeBigUInt64LE(0x80n, PH_LOAD + 16);
  return buf;
}, /first PT_LOAD vaddr must be a safe integer not below its file offset/);

test('uses the largest Bun note when a smaller Bun note is in a separate PT_NOTE', () => {
  const buf = makeElf({ interpOff: 0x140 });
  addBunNoteSegment(buf, 0x420, 16);
  const original = Buffer.from(buf);
  const filePath = writeTemp(buf);
  const result = patchInterp(filePath, { loader: LOADER_A });
  const updated = fs.readFileSync(filePath);
  const need = Buffer.byteLength(LOADER_A) + 1;

  assert.equal(result.alreadyPatched, false);
  assert.equal(result.patchedSha256, sha256(updated));

  const interp = readPhdr(updated, PH_INTERP);
  assert.equal(interp.filesz, need);
  assert.ok(interp.offset >= BUN_DESC_OFF);
  assert.ok(interp.offset + need <= BUN_DESC_END);
  assert.equal(
    updated.subarray(interp.offset, interp.offset + need).toString('utf8'),
    `${LOADER_A}\0`,
  );
  assert.ok(updated.subarray(0x420, 0x440).equals(original.subarray(0x420, 0x440)));
  assertDiffWithin(original, updated, result.changedRanges);
});

failureCase('rejects two Bun notes with the same largest descriptor size', () => {
  const buf = makeElf({ interpOff: 0x140, fileSize: 0x700 });
  return addBunNoteSegment(buf, 0x420, 512);
}, /more than one Bun note has the largest descriptor size/);

test('patches a real binary copy to the expected sha256 and reports alreadyPatched on the second run', REAL_OPTS, () => {
  const copy = path.join(tmpDir, 'real-v2346-claude346.orig');
  fs.copyFileSync(path.join(REAL_DIR, 'v2346', 'claude346.orig'), copy);

  const first = patchInterp(copy);
  assert.equal(first.alreadyPatched, false);
  assert.equal(first.patchedSha256, 'f57c48102bbf4c14756dd0a9891d08aa15dde921aef90f95b756e0e5e154ff80');

  const second = patchInterp(copy);
  assert.equal(second.alreadyPatched, true);
  assert.deepEqual(second.changedRanges, []);
});

test('patches a real binary copy to the expected sha256 and reports alreadyPatched on the second run (claude.orig)', REAL_OPTS, () => {
  const copy = path.join(tmpDir, 'real-claude.orig');
  fs.copyFileSync(path.join(REAL_DIR, 'claude.orig'), copy);

  const first = patchInterp(copy);
  assert.equal(first.alreadyPatched, false);
  assert.equal(first.patchedSha256, '0b22ac377cf2453456afe13bc2ff1d1ab4f4e52577b1a88bbbc138612e4a42e0');

  const second = patchInterp(copy);
  assert.equal(second.alreadyPatched, true);
  assert.deepEqual(second.changedRanges, []);
});
