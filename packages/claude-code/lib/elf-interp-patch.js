'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

const ORIGINAL_INTERP = '/lib/ld-linux-aarch64.so.1';
const DEFAULT_LOADER = `${process.env.PREFIX || '/data/data/com.termux/files/usr'}/glibc/lib/ld-linux-aarch64.so.1`;

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const ELFCLASS64 = 2;
const ELFDATA2LSB = 1;
const EM_AARCH64 = 183;
const EHDR_SIZE = 64;
const PHDR_SIZE = 56;
const PHNUM_MAX = 64;
const PT_LOAD = 1;
const PT_INTERP = 3;
const PT_NOTE = 4;
const NOTE_HEADER_SIZE = 12;
const BUN_NOTE_NAME = Buffer.from('Bun\0');
const ZERO_SCAN_CHUNK = 4096;
const HASH_CHUNK = 1024 * 1024;
const START_ALIGN = 0x100;
const INTERP_FIELDS_SIZE = 40;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

function fail(message) {
  throw new Error(`patchInterp: ${message}`);
}

function align4(n) {
  return Math.ceil(n / 4) * 4;
}

function readU64(buf, offset, what) {
  const value = buf.readBigUInt64LE(offset);
  if (value > MAX_SAFE_BIG) fail(`${what} is outside the safe integer range`);
  return Number(value);
}

function readExact(fd, length, position) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buf, done, length - done, position + done);
    if (n === 0) fail(`unexpected end of file at offset ${position + done}`);
    done += n;
  }
  return buf;
}

function writeExact(fd, buf, position) {
  let done = 0;
  while (done < buf.length) {
    done += fs.writeSync(fd, buf, done, buf.length - done, position + done);
  }
}

function requireRange(fileSize, offset, length, what) {
  if (offset < 0 || length < 0 || offset + length > fileSize) {
    fail(`${what} lies outside the file`);
  }
}

function parseHeader(buf, fileSize) {
  if (!buf.subarray(0, 4).equals(ELF_MAGIC)) fail('not an ELF file');
  if (buf[4] !== ELFCLASS64) fail('not a 64-bit ELF file (EI_CLASS is not 2)');
  if (buf[5] !== ELFDATA2LSB) fail('not a little-endian ELF file (EI_DATA is not 1)');
  const machine = buf.readUInt16LE(0x12);
  if (machine !== EM_AARCH64) fail(`e_machine is ${machine}, expected ${EM_AARCH64} (AArch64)`);
  const phoff = readU64(buf, 0x20, 'e_phoff');
  const phentsize = buf.readUInt16LE(0x36);
  if (phentsize !== PHDR_SIZE) fail(`e_phentsize is ${phentsize}, expected ${PHDR_SIZE}`);
  const phnum = buf.readUInt16LE(0x38);
  if (phnum < 1 || phnum > PHNUM_MAX) fail(`e_phnum is ${phnum}, expected 1..${PHNUM_MAX}`);
  const tableEnd = phoff + phnum * PHDR_SIZE;
  if (tableEnd > fileSize) fail('program header table lies outside the file');
  return { phoff, phnum, tableEnd };
}

function parseProgramHeaders(buf, phoff) {
  const list = [];
  for (let i = 0; i < buf.length / PHDR_SIZE; i += 1) {
    const o = i * PHDR_SIZE;
    list.push({
      index: i,
      fileOffset: phoff + o,
      type: buf.readUInt32LE(o),
      flags: buf.readUInt32LE(o + 4),
      offset: readU64(buf, o + 8, `p_offset[${i}]`),
      vaddr: readU64(buf, o + 16, `p_vaddr[${i}]`),
      paddr: readU64(buf, o + 24, `p_paddr[${i}]`),
      filesz: readU64(buf, o + 32, `p_filesz[${i}]`),
      memsz: readU64(buf, o + 40, `p_memsz[${i}]`),
      align: readU64(buf, o + 48, `p_align[${i}]`),
    });
  }
  return list;
}

// Scans every PT_NOTE segment, collects each Bun note, and returns the one whose
// descriptor is largest, as absolute file offsets, together with the segment that
// contains it. A tie at the maximum descriptor size, or no Bun note at all, is an error.
function findBunNote(fd, fileSize, phdrs) {
  const candidates = [];
  for (const seg of phdrs.filter((p) => p.type === PT_NOTE)) {
    requireRange(fileSize, seg.offset, seg.filesz, 'PT_NOTE segment');
    const buf = readExact(fd, seg.filesz, seg.offset);
    let off = 0;
    while (off + NOTE_HEADER_SIZE <= buf.length) {
      const namesz = buf.readUInt32LE(off);
      const descsz = buf.readUInt32LE(off + 4);
      const nameStart = off + NOTE_HEADER_SIZE;
      const descStart = nameStart + align4(namesz);
      const descEnd = descStart + descsz;
      if (descEnd > buf.length) fail('a note extends beyond its PT_NOTE segment');
      if (namesz === BUN_NOTE_NAME.length
        && buf.subarray(nameStart, nameStart + namesz).equals(BUN_NOTE_NAME)) {
        candidates.push({
          segment: seg,
          descSize: descsz,
          descStart: seg.offset + descStart,
          descEnd: seg.offset + descEnd,
        });
      }
      off = align4(descEnd);
    }
  }
  if (candidates.length === 0) fail('Bun note not found in any PT_NOTE segment');
  const maxSize = Math.max(...candidates.map((c) => c.descSize));
  const largest = candidates.filter((c) => c.descSize === maxSize);
  if (largest.length > 1) fail('more than one Bun note has the largest descriptor size');
  return largest[0];
}

// Returns the offset of the first non-zero byte in [from, to), or `to` if none.
function findZeroEnd(fd, from, to) {
  for (let pos = from; pos < to; pos += ZERO_SCAN_CHUNK) {
    const chunk = readExact(fd, Math.min(ZERO_SCAN_CHUNK, to - pos), pos);
    const idx = chunk.findIndex((b) => b !== 0);
    if (idx !== -1) return pos + idx;
  }
  return to;
}

function sha256File(fd, fileSize) {
  const hash = crypto.createHash('sha256');
  for (let pos = 0; pos < fileSize; pos += HASH_CHUNK) {
    hash.update(readExact(fd, Math.min(HASH_CHUNK, fileSize - pos), pos));
  }
  return hash.digest('hex');
}

function validateLoader(loader) {
  if (typeof loader !== 'string' || loader.length === 0 || loader.includes('\0')) {
    fail('loader must be a non-empty string without NUL bytes');
  }
  if (loader === ORIGINAL_INTERP) fail('loader must differ from the original interpreter path');
}

function patchOpenFile(fd, loader) {
  const fileSize = fs.fstatSync(fd).size;
  if (fileSize < EHDR_SIZE) fail('file is too small for an ELF header');

  const { phoff, phnum, tableEnd } = parseHeader(readExact(fd, EHDR_SIZE, 0), fileSize);
  const phdrs = parseProgramHeaders(readExact(fd, phnum * PHDR_SIZE, phoff), phoff);

  const interps = phdrs.filter((p) => p.type === PT_INTERP);
  if (interps.length !== 1) fail(`expected exactly one PT_INTERP, found ${interps.length}`);
  const interp = interps[0];
  const firstLoad = phdrs.find((p) => p.type === PT_LOAD);
  if (!firstLoad) fail('no PT_LOAD segment found');
  if (interp.index > firstLoad.index) fail('PT_INTERP must come before the first PT_LOAD');

  const delta = firstLoad.vaddr - firstLoad.offset;
  if (!Number.isSafeInteger(delta) || delta < 0) fail('first PT_LOAD vaddr must be a safe integer not below its file offset');
  const loaderBytes = Buffer.from(`${loader}\0`, 'utf8');
  const originalBytes = Buffer.from(`${ORIGINAL_INTERP}\0`, 'utf8');
  const need = loaderBytes.length;

  let state = null;
  if (interp.filesz === originalBytes.length || interp.filesz === need) {
    requireRange(fileSize, interp.offset, interp.filesz, 'PT_INTERP string');
    const current = readExact(fd, interp.filesz, interp.offset);
    if (current.equals(originalBytes)) state = 'unpatched';
    else if (current.equals(loaderBytes)) state = 'patched';
  }

  if (state === 'patched') {
    if (!(interp.memsz === need
      && interp.vaddr === interp.offset + delta
      && interp.paddr === interp.vaddr)) {
      fail('PT_INTERP already names the loader but its segment fields do not match');
    }
    return { changedRanges: [], patchedSha256: sha256File(fd, fileSize), alreadyPatched: true };
  }
  if (state !== 'unpatched') {
    fail('PT_INTERP string is neither the original interpreter nor the given loader');
  }

  const bun = findBunNote(fd, fileSize, phdrs);
  const zeroStart = Math.max(tableEnd, bun.descStart);
  const zeroEnd = zeroStart >= bun.descEnd ? bun.descEnd : findZeroEnd(fd, zeroStart, bun.descEnd);

  const start = Math.floor((zeroEnd - need) / START_ALIGN) * START_ALIGN;
  if (start < zeroStart) fail('not enough zero padding in the Bun note for the loader string');
  const target = readExact(fd, need, start);
  if (target.some((b) => b !== 0)) fail('write target is not zero-filled');
  if (start < bun.segment.offset || start + need > bun.segment.offset + bun.segment.filesz) {
    fail('write target lies outside the PT_NOTE segment');
  }
  if (start < firstLoad.offset || start + need > firstLoad.offset + firstLoad.filesz) {
    fail('write target lies outside the first PT_LOAD segment');
  }
  if (!Number.isSafeInteger(start + delta) || !Number.isSafeInteger(start + need)) fail('computed PT_INTERP fields are not safe integers');

  const fieldsOffset = interp.fileOffset + 8;
  const newFields = [start, start + delta, start + delta, need, need];
  const block = Buffer.alloc(INTERP_FIELDS_SIZE);
  newFields.forEach((value, i) => block.writeBigUInt64LE(BigInt(value), i * 8));
  const oldBlock = readExact(fd, INTERP_FIELDS_SIZE, fieldsOffset);

  writeExact(fd, loaderBytes, start);
  writeExact(fd, block, fieldsOffset);

  if (!readExact(fd, need, start).equals(loaderBytes)) {
    fail('verification failed: written loader string differs');
  }
  if (!readExact(fd, INTERP_FIELDS_SIZE, fieldsOffset).equals(block)) {
    fail('verification failed: PT_INTERP fields differ');
  }

  const changedRanges = [{ start, end: start + need }];
  for (let i = 0; i < newFields.length; i += 1) {
    const from = i * 8;
    if (!oldBlock.subarray(from, from + 8).equals(block.subarray(from, from + 8))) {
      changedRanges.push({ start: fieldsOffset + from, end: fieldsOffset + from + 8 });
    }
  }
  changedRanges.sort((a, b) => a.start - b.start);

  return {
    changedRanges,
    patchedSha256: sha256File(fd, fileSize),
    alreadyPatched: false,
  };
}

/**
 * Replace the PT_INTERP path of an AArch64 ELF64 file with `loader`.
 * The loader string is written into the zero padding of the Bun note, and the
 * PT_INTERP program header is repointed at it. Only the ranges needed for this
 * are read or written. All checks run before the first write.
 * Returns { changedRanges, patchedSha256, alreadyPatched }.
 */
function patchInterp(filePath, options = {}) {
  const loader = options.loader ?? DEFAULT_LOADER;
  validateLoader(loader);
  const fd = fs.openSync(filePath, 'r+');
  try {
    return patchOpenFile(fd, loader);
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { patchInterp, DEFAULT_LOADER, ORIGINAL_INTERP };
