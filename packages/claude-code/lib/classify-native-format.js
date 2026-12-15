'use strict';

const { readSync, closeSync } = require('node:fs');
const { discoverModuleGraph, readEntryContentPrefix } = require('./bunfs-extract');

const ENTRY_NAME = '/$bunfs/root/cli';
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const LEGACY_WRAPPER_PREFIX = 'function(exports, require, module, __filename, __dirname) {';
const ENTRY_PREFIX_LENGTH = 256;

function unknownResult(reason) {
  return { format: 'unknown', numRows: null, entryName: null, entryContLen: null, reason };
}

function classifyFromGraph(graph) {
  const magic = Buffer.alloc(ELF_MAGIC.length);
  const magicBytes = readSync(graph.fd, magic, 0, magic.length, 0);
  if (magicBytes !== magic.length || !magic.equals(ELF_MAGIC)) {
    return unknownResult('file does not start with ELF magic');
  }

  if (graph.entryName !== ENTRY_NAME) {
    return unknownResult(`entry module name is not ${ENTRY_NAME}: ${graph.entryName}`);
  }

  const entry = graph.entryModule;
  const numRows = graph.numModules;
  const entryContLen = entry.contLen;

  if (entryContLen === 0) {
    return {
      format: 'native-elf',
      numRows,
      entryName: graph.entryName,
      entryContLen,
      reason: 'entry module contLen is 0',
    };
  }

  const prefix = readEntryContentPrefix(graph.fd, entry, ENTRY_PREFIX_LENGTH).toString('utf8');
  const codeStart = prefix.replace(/^(\s*\/\/[^\n]*\n)+/, '').replace(/^\(/, '');
  if (codeStart.startsWith(LEGACY_WRAPPER_PREFIX)) {
    return {
      format: 'legacy-cjs',
      numRows,
      entryName: graph.entryName,
      entryContLen,
      reason: 'entry module contLen > 0 and starts with legacy CJS wrapper',
    };
  }

  return {
    format: 'esm-chunked',
    numRows,
    entryName: graph.entryName,
    entryContLen,
    reason: 'entry module contLen > 0 and does not start with legacy CJS wrapper',
  };
}

/**
 * Classify a Bun standalone binary by its entry module content length.
 * Uses ranged reads only (via discoverModuleGraph and readEntryContentPrefix).
 * Returns { format, numRows, entryName, entryContLen, reason }.
 * format is 'native-elf' | 'esm-chunked' | 'legacy-cjs' | 'unknown' (fail closed).
 */
function classifyNativeFormat(binaryPath) {
  let graph;
  try {
    graph = discoverModuleGraph(binaryPath);
  } catch (error) {
    return unknownResult(`module graph could not be read: ${error.message}`);
  }
  try {
    return classifyFromGraph(graph);
  } catch (error) {
    return unknownResult(`classification failed: ${error.message}`);
  } finally {
    closeSync(graph.fd);
  }
}

module.exports = { classifyNativeFormat };
