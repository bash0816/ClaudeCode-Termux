'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { classifyNativeFormat } = require('./classify-native-format');

const packageDir = path.resolve(__dirname, '..');

function verifyTarball(file, audited, version) {
  const buf = fs.readFileSync(file);
  if (audited.tarball_sha256) {
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha256 !== audited.tarball_sha256) {
      throw new Error(`tarball sha256 mismatch for ${version}`);
    }
  }
  if (audited.tarball_integrity) {
    const sha512 = `sha512-${crypto.createHash('sha512').update(buf).digest('base64')}`;
    if (sha512 !== audited.tarball_integrity) {
      throw new Error(`tarball integrity mismatch for ${version}`);
    }
  }
  if (audited.tarball_size !== undefined && Number(audited.tarball_size) !== buf.length) {
    throw new Error(`tarball size mismatch for ${version}`);
  }
}

function validateOffsets(file, audited, version) {
  const format = audited.entry_format;
  if (format === undefined || format === null || format === '' || format === 'legacy-cjs') {
    validateLegacyCjsOffsets(file, audited, version);
    return;
  }
  if (format === 'esm-chunked') {
    validateEsmChunkedOffsets(file, audited, version);
    return;
  }
  if (format === 'native-elf') {
    throw new Error(`entry_format native-elf is verified by validateNativeElfFile, not validateOffsets, for ${version}`);
  }
  throw new Error(`unsupported entry_format: ${format} for ${version}`);
}

function validateLegacyCjsOffsets(file, audited, version) {
  const buf = fs.readFileSync(file);
  const start = Number(audited.entry_js_offset);
  const end = Number(audited.entry_end_offset);
  const startMarker = Buffer.from('function(exports, require, module, __filename, __dirname) {// Claude Code is a Beta product');
  const endMarker = Buffer.from('/$bunfs/root/image-processor.js');

  if (!(start > 0 && end > start && end <= buf.length)) {
    throw new Error(`invalid audited offsets for ${version}`);
  }
  if (!buf.subarray(start, start + startMarker.length).equals(startMarker)) {
    throw new Error(`audited start offset validation failed for ${version}`);
  }
  if (!buf.subarray(end, end + endMarker.length).equals(endMarker)) {
    throw new Error(`audited end offset validation failed for ${version}`);
  }
}

function validateEsmChunkedOffsets(file, audited, version) {
  // 371MB超のバイナリ全体をreadFileSyncしない(実機でOOM確認済み)。
  // discoverModuleGraphは範囲readSyncのみでトレイラー・モジュールテーブルを検証する。
  const { discoverModuleGraph, readEntryContentPrefix } = require(path.join(packageDir, 'lib', 'bunfs-extract.js'));
  const graph = discoverModuleGraph(file);
  try {
    if (!(graph.numModules > 0)) {
      throw new Error(`esm-chunked module graph is empty for ${version}`);
    }
    if (graph.entryName !== '/$bunfs/root/cli') {
      throw new Error(`esm-chunked entry module name mismatch for ${version}: ${graph.entryName}`);
    }
    const entryContLen = graph.entryModule.contLen;
    if (!(entryContLen > 0)) {
      throw new Error(`entry module has no embedded content (contLen=${entryContLen}): not an esm-chunked layout`);
    }
    if (!Object.prototype.hasOwnProperty.call(audited, 'cycle_hoists')) {
      throw new Error(`esm-chunked audited metadata for ${version} is missing cycle_hoists field`);
    }
    if (audited.num_modules !== undefined && graph.numModules !== audited.num_modules) {
      throw new Error(`esm-chunked num_modules mismatch for ${version}: expected ${audited.num_modules}, got ${graph.numModules}`);
    }
    if (audited.byte_count !== undefined && graph.byteCount !== audited.byte_count) {
      throw new Error(`esm-chunked byte_count mismatch for ${version}: expected ${audited.byte_count}, got ${graph.byteCount}`);
    }
    const prefix = readEntryContentPrefix(graph.fd, graph.entryModule, 256).toString('utf8');
    const codeStart = prefix.replace(/^(\s*\/\/[^\n]*\n)+/, '').replace(/^\(/, '');
    if (codeStart.startsWith('function(exports, require, module, __filename, __dirname) {')) {
      throw new Error(`entry module for ${version} is legacy-cjs wrapped, but audited entry_format is esm-chunked`);
    }
  } finally {
    fs.closeSync(graph.fd);
  }
}

function streamSha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function validateNativeElfFile(binaryPath, pin) {
  for (const key of ['binary_size', 'binary_sha256']) {
    if (!pin || pin[key] === undefined || pin[key] === null || pin[key] === '') {
      throw new Error(`native-elf pin is missing ${key} for ${binaryPath}`);
    }
  }

  const size = fs.statSync(binaryPath).size;
  if (size !== Number(pin.binary_size)) {
    throw new Error(`native-elf binary size mismatch: expected ${pin.binary_size}, got ${size}`);
  }

  const header = Buffer.alloc(20);
  const fd = fs.openSync(binaryPath, 'r');
  let bytesRead;
  try {
    bytesRead = fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (bytesRead !== header.length) {
    throw new Error(`native-elf header read failed: got ${bytesRead} bytes`);
  }
  if (!header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
    throw new Error('native-elf validation failed: not an ELF file (magic mismatch)');
  }
  if (header[4] !== 2) {
    throw new Error(`native-elf validation failed: EI_CLASS=${header[4]}, expected 2 (64-bit)`);
  }
  if (header[5] !== 1) {
    throw new Error(`native-elf validation failed: EI_DATA=${header[5]}, expected 1 (little-endian)`);
  }
  const machine = header.readUInt16LE(18);
  if (machine !== 183) {
    throw new Error(`native-elf validation failed: e_machine=${machine}, expected 183 (AArch64)`);
  }

  const sha256 = await streamSha256(binaryPath);
  if (sha256 !== pin.binary_sha256) {
    throw new Error(`native-elf binary sha256 mismatch: expected ${pin.binary_sha256}, got ${sha256}`);
  }

  const classified = classifyNativeFormat(binaryPath);
  if (classified.format !== 'native-elf') {
    throw new Error(`native-elf classification failed: format=${classified.format}: ${classified.reason}`);
  }
}

module.exports = {
  validateEsmChunkedOffsets,
  validateLegacyCjsOffsets,
  validateNativeElfFile,
  validateOffsets,
  verifyTarball,
};
