#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

function makeTempDir(prefix) {
  const baseDir = process.env.TMPDIR || (process.env.PREFIX ? path.join(process.env.PREFIX, 'tmp') : os.tmpdir());
  return fs.mkdtempSync(path.join(baseDir, prefix));
}

test('add-candidate-metadata: esm-chunked with cycle_hoists_skipped_assets', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files (both must have identical version keys)
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with cycle_hoists_skipped_assets
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      cycle_hoists_skipped_assets: ['vendor1.js', 'vendor2.js'],
      hooks_standalone_patches: [],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 0, `Script failed: ${result.stderr}`);

    // Verify both config files have cycle_hoists_skipped_assets
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));

    assert.deepEqual(configRoot.versions['9.9.9'].cycle_hoists_skipped_assets, ['vendor1.js', 'vendor2.js']);
    assert.deepEqual(configPackage.versions['9.9.9'].cycle_hoists_skipped_assets, ['vendor1.js', 'vendor2.js']);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: esm-chunked without cycle_hoists_skipped_assets', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files (both must have identical version keys)
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file WITHOUT cycle_hoists_skipped_assets
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 0, `Script failed: ${result.stderr}`);

    // Verify both config files do NOT have cycle_hoists_skipped_assets key
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));

    assert.equal(
      Object.prototype.hasOwnProperty.call(configRoot.versions['9.9.9'], 'cycle_hoists_skipped_assets'),
      false,
      'cycle_hoists_skipped_assets should not exist in root config'
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(configPackage.versions['9.9.9'], 'cycle_hoists_skipped_assets'),
      false,
      'cycle_hoists_skipped_assets should not exist in package config'
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: legacy-cjs ignores cycle_hoists_skipped_assets', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files (both must have identical version keys)
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file for legacy-cjs WITH cycle_hoists_skipped_assets (should be ignored)
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'legacy-cjs',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      entry_js_offset: 10,
      entry_end_offset: 20,
      cycle_hoists_skipped_assets: ['vendor1.js'],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 0, `Script failed: ${result.stderr}`);

    // Verify both config files do NOT have cycle_hoists_skipped_assets key (legacy-cjs should ignore it)
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));

    assert.equal(
      Object.prototype.hasOwnProperty.call(configRoot.versions['9.9.9'], 'cycle_hoists_skipped_assets'),
      false,
      'legacy-cjs should not have cycle_hoists_skipped_assets'
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(configPackage.versions['9.9.9'], 'cycle_hoists_skipped_assets'),
      false,
      'legacy-cjs should not have cycle_hoists_skipped_assets'
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: esm-chunked rejects missing hooks_standalone_patches', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file WITHOUT hooks_standalone_patches
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when hooks_standalone_patches is missing');
    assert.match(result.stderr, /hooks_standalone_patches.*audit incomplete/, 'Error message should mention hooks_standalone_patches');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: esm-chunked rejects non-array hooks_standalone_patches', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with non-array hooks_standalone_patches
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: 'not-an-array',
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when hooks_standalone_patches is not an array');
    assert.match(result.stderr, /hooks_standalone_patches.*array/, 'Error message should mention array');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: esm-chunked rejects empty file in hooks_standalone_patches', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with empty file in hooks_standalone_patches
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: '', expectedOccurrences: 1 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when file is empty');
    assert.match(result.stderr, /non-empty string/, 'Error message should mention non-empty string');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: esm-chunked rejects zero expectedOccurrences', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with zero expectedOccurrences
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: 'chunk-1.js', expectedOccurrences: 0 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when expectedOccurrences is 0');
    assert.match(result.stderr, /expectedOccurrences.*integer >= 1/, 'Error message should mention >= 1');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: esm-chunked rejects duplicate file in hooks_standalone_patches', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with duplicate file
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [
        { file: 'chunk-1.js', expectedOccurrences: 1 },
        { file: 'chunk-1.js', expectedOccurrences: 2 },
      ],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when file is duplicated');
    assert.match(result.stderr, /duplicate file/, 'Error message should mention duplicate file');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: esm-chunked accepts single hooks_standalone_patches entry', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with single hooks_standalone_patches entry
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: 'chunk-1.js', expectedOccurrences: 2 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 0, `Script failed: ${result.stderr}`);

    // Verify both config files have identical hooks_standalone_patches
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));

    const expected = [{ file: 'chunk-1.js', expectedOccurrences: 2 }];
    assert.deepEqual(configRoot.versions['9.9.9'].hooks_standalone_patches, expected);
    assert.deepEqual(configPackage.versions['9.9.9'].hooks_standalone_patches, expected);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: legacy-cjs ignores hooks_standalone_patches', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file for legacy-cjs WITHOUT hooks_standalone_patches (and it should be ignored if present)
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'legacy-cjs',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      entry_js_offset: 10,
      entry_end_offset: 20,
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 0, `Script failed: ${result.stderr}`);

    // Verify both config files do NOT have hooks_standalone_patches key (legacy-cjs should not get it)
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));

    assert.equal(
      Object.prototype.hasOwnProperty.call(configRoot.versions['9.9.9'], 'hooks_standalone_patches'),
      false,
      'legacy-cjs should not have hooks_standalone_patches'
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(configPackage.versions['9.9.9'], 'hooks_standalone_patches'),
      false,
      'legacy-cjs should not have hooks_standalone_patches'
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: rejects absolute path in file', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with absolute path
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: '/absolute/path.js', expectedOccurrences: 1 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when file is absolute path');
    assert.match(result.stderr, /must not be absolute/, 'Error should mention absolute path');

    // Verify both config files were NOT modified
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));
    assert.deepEqual(configRoot.versions, {}, 'Root config should not be modified');
    assert.deepEqual(configPackage.versions, {}, 'Package config should not be modified');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: rejects .. in path', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with .. in path
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: 'a/../../../etc/passwd', expectedOccurrences: 1 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when file contains ..');
    assert.match(result.stderr, /must not contain|resolves outside/, 'Error should mention .. or outside directory');

    // Verify both config files were NOT modified
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));
    assert.deepEqual(configRoot.versions, {}, 'Root config should not be modified');
    assert.deepEqual(configPackage.versions, {}, 'Package config should not be modified');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: rejects NUL character in file', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with NUL character in file path
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: 'chunk\x001.js', expectedOccurrences: 1 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when file contains NUL character');
    assert.match(result.stderr, /NUL character/, 'Error should mention NUL character');

    // Verify both config files were NOT modified
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));
    assert.deepEqual(configRoot.versions, {}, 'Root config should not be modified');
    assert.deepEqual(configPackage.versions, {}, 'Package config should not be modified');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: rejects .. as substring in filename (chunk..qle.js)', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with .. as substring in filename (not as a path component)
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: 'chunk..qle.js', expectedOccurrences: 1 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(result.status, 1, 'Script should fail when file contains .. substring');
    assert.match(result.stderr, /contains '\.\.'/  , 'Error should mention .. substring');

    // Verify both config files were NOT modified
    const configRoot = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-native-audited-versions.json'), 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), 'utf8'));
    assert.deepEqual(configRoot.versions, {}, 'Root config should not be modified');
    assert.deepEqual(configPackage.versions, {}, 'Package config should not be modified');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: accepts valid chunk-abc.js filename', () => {
  const tempRoot = makeTempDir('add-candidate-metadata-test-');
  try {
    // Copy script to temp directory
    const scriptSourcePath = path.join(__dirname, 'add-candidate-metadata.js');
    const scriptTempDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(scriptTempDir, { recursive: true });
    const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
    fs.copyFileSync(scriptSourcePath, scriptDestPath);

    // Create directory structure
    const configDir = path.join(tempRoot, 'config');
    const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(packageConfigDir, { recursive: true });

    // Create initial config files
    const initialConfig = { versions: {} };
    fs.writeFileSync(path.join(configDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');
    fs.writeFileSync(path.join(packageConfigDir, 'claude-native-audited-versions.json'), JSON.stringify(initialConfig, null, 2) + '\n');

    // Create package.json
    fs.mkdirSync(path.join(tempRoot, 'packages', 'claude-code'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

    // Create offset file with valid filename (chunk-abc.js with no .. substring)
    const offsetFile = path.join(tempRoot, 'offsets.json');
    const offsets = {
      entry_format: 'esm-chunked',
      tarball_integrity: 'sha512-x',
      tarball_sha256: 'y',
      num_modules: 100,
      byte_count: 1000,
      cycle_hoists: [],
      hooks_standalone_patches: [{ file: 'chunk-abc.js', expectedOccurrences: 1 }],
    };
    fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

    // Run add-candidate-metadata
    const result = cp.spawnSync('node', [scriptDestPath, '9.9.9', offsetFile], {
      cwd: tempRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // This should succeed (file exists check may fail, but hook validation should pass)
    // Just verify that it doesn't fail due to .. validation
    assert.ok(!result.stderr.includes("contains '..'"), 'Error should not mention .. substring for valid filename');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

function setupAcmCandidateFixture(prefix, offsets) {
  const tempRoot = makeTempDir(prefix);
  const scriptTempDir = path.join(tempRoot, 'scripts');
  fs.mkdirSync(scriptTempDir, { recursive: true });
  const scriptDestPath = path.join(scriptTempDir, 'add-candidate-metadata.js');
  fs.copyFileSync(path.join(__dirname, 'add-candidate-metadata.js'), scriptDestPath);

  const configDir = path.join(tempRoot, 'config');
  const packageConfigDir = path.join(tempRoot, 'packages', 'claude-code', 'config');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(packageConfigDir, { recursive: true });

  const rootConfigPath = path.join(configDir, 'claude-native-audited-versions.json');
  const packageConfigPath = path.join(packageConfigDir, 'claude-native-audited-versions.json');
  const initialConfig = JSON.stringify({ versions: {} }, null, 2) + '\n';
  fs.writeFileSync(rootConfigPath, initialConfig);
  fs.writeFileSync(packageConfigPath, initialConfig);

  fs.writeFileSync(path.join(tempRoot, 'packages', 'claude-code', 'package.json'), JSON.stringify({ version: '0.0.0', name: '@anthropic-ai/claude-code' }, null, 2) + '\n');

  const offsetFile = path.join(tempRoot, 'offsets.json');
  fs.writeFileSync(offsetFile, JSON.stringify(offsets, null, 2) + '\n');

  return { tempRoot, scriptDestPath, offsetFile, rootConfigPath, packageConfigPath };
}

function runAcmCandidate(fixture, version) {
  return cp.spawnSync('node', [fixture.scriptDestPath, version, fixture.offsetFile], {
    cwd: fixture.tempRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const acmValidNativeElfOffsets = {
  entry_format: 'native-elf',
  tarball_integrity: 'sha512-x',
  tarball_sha256: 'y',
  binary_sha256: 'a'.repeat(64),
  patched_sha256: 'b'.repeat(64),
  binary_size: 12345,
  interp_path: '/lib/ld-linux-aarch64.so.1',
};

test('add-candidate-metadata: native-elf offsets are recorded without offset keys', () => {
  const fixture = setupAcmCandidateFixture('add-candidate-metadata-native-', acmValidNativeElfOffsets);
  try {
    const result = runAcmCandidate(fixture, '9.9.9');
    assert.equal(result.status, 0, `Script failed: ${result.stderr}`);

    const configRoot = JSON.parse(fs.readFileSync(fixture.rootConfigPath, 'utf8'));
    const configPackage = JSON.parse(fs.readFileSync(fixture.packageConfigPath, 'utf8'));

    for (const config of [configRoot, configPackage]) {
      const entry = config.versions['9.9.9'];
      assert.equal(entry.entry_format, 'native-elf');
      assert.equal(entry.status, 'offset_discovered');
      assert.equal(entry.binary_sha256, 'a'.repeat(64));
      assert.equal(entry.patched_sha256, 'b'.repeat(64));
      assert.equal(entry.binary_size, 12345);
      assert.equal(entry.interp_path, '/lib/ld-linux-aarch64.so.1');
      for (const key of ['entry_js_offset', 'entry_end_offset', 'num_modules', 'byte_count']) {
        assert.equal(Object.prototype.hasOwnProperty.call(entry, key), false, `unexpected key ${key}`);
      }
    }
  } finally {
    fs.rmSync(fixture.tempRoot, { recursive: true, force: true });
  }
});

function assertAcmNativeElfRejected(overrides, expectedKey) {
  const fixture = setupAcmCandidateFixture('add-candidate-metadata-native-bad-', { ...acmValidNativeElfOffsets, ...overrides });
  try {
    const before = fs.readFileSync(fixture.rootConfigPath, 'utf8');
    const result = runAcmCandidate(fixture, '9.9.9');
    assert.notEqual(result.status, 0, 'Script should have failed');
    assert.ok(
      result.stderr.includes(`native-elf offsets missing or invalid ${expectedKey}`),
      `unexpected stderr: ${result.stderr}`,
    );
    assert.equal(fs.readFileSync(fixture.rootConfigPath, 'utf8'), before, 'config must not be rewritten');
  } finally {
    fs.rmSync(fixture.tempRoot, { recursive: true, force: true });
  }
}

test('add-candidate-metadata: native-elf rejects a short binary_sha256', () => {
  assertAcmNativeElfRejected({ binary_sha256: 'a'.repeat(63) }, 'binary_sha256');
});

test('add-candidate-metadata: native-elf rejects an uppercase binary_sha256', () => {
  assertAcmNativeElfRejected({ binary_sha256: 'A'.repeat(64) }, 'binary_sha256');
});

test('add-candidate-metadata: native-elf rejects a missing binary_sha256', () => {
  assertAcmNativeElfRejected({ binary_sha256: undefined }, 'binary_sha256');
});

test('add-candidate-metadata: native-elf rejects binary_size of 0', () => {
  assertAcmNativeElfRejected({ binary_size: 0 }, 'binary_size');
});

test('add-candidate-metadata: native-elf rejects a negative binary_size', () => {
  assertAcmNativeElfRejected({ binary_size: -1 }, 'binary_size');
});

test('add-candidate-metadata: native-elf rejects a fractional binary_size', () => {
  assertAcmNativeElfRejected({ binary_size: 1.5 }, 'binary_size');
});

test('add-candidate-metadata: native-elf rejects a relative interp_path', () => {
  assertAcmNativeElfRejected({ interp_path: 'lib/ld-linux-aarch64.so.1' }, 'interp_path');
});

test('add-candidate-metadata: native-elf rejects a short patched_sha256', () => {
  assertAcmNativeElfRejected({ patched_sha256: 'b'.repeat(63) }, 'patched_sha256');
});

test('add-candidate-metadata: native-elf rejects an uppercase patched_sha256', () => {
  assertAcmNativeElfRejected({ patched_sha256: 'B'.repeat(64) }, 'patched_sha256');
});

test('add-candidate-metadata: native-elf rejects a missing patched_sha256', () => {
  assertAcmNativeElfRejected({ patched_sha256: undefined }, 'patched_sha256');
});

test('add-candidate-metadata: native-elf rejects patched_sha256 equal to binary_sha256', () => {
  const fixture = setupAcmCandidateFixture('add-candidate-metadata-native-same-', {
    ...acmValidNativeElfOffsets,
    patched_sha256: 'a'.repeat(64),
  });
  try {
    const before = fs.readFileSync(fixture.rootConfigPath, 'utf8');
    const result = runAcmCandidate(fixture, '9.9.9');
    assert.notEqual(result.status, 0, 'Script should have failed');
    assert.ok(
      result.stderr.includes('native-elf patched_sha256 must differ from binary_sha256'),
      `unexpected stderr: ${result.stderr}`,
    );
    assert.equal(fs.readFileSync(fixture.rootConfigPath, 'utf8'), before, 'config must not be rewritten');
  } finally {
    fs.rmSync(fixture.tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: unknown entry_format is rejected and config is not rewritten', () => {
  const fixture = setupAcmCandidateFixture('add-candidate-metadata-unknown-format-', { ...acmValidNativeElfOffsets, entry_format: 'foo' });
  try {
    const before = fs.readFileSync(fixture.rootConfigPath, 'utf8');
    const beforePackage = fs.readFileSync(fixture.packageConfigPath, 'utf8');
    const result = runAcmCandidate(fixture, '9.9.9');
    assert.notEqual(result.status, 0, 'Script should have failed');
    assert.ok(result.stderr.includes('unsupported entry_format'), `unexpected stderr: ${result.stderr}`);
    assert.equal(fs.readFileSync(fixture.rootConfigPath, 'utf8'), before, 'root config must not be rewritten');
    assert.equal(fs.readFileSync(fixture.packageConfigPath, 'utf8'), beforePackage, 'package config must not be rewritten');
  } finally {
    fs.rmSync(fixture.tempRoot, { recursive: true, force: true });
  }
});

test('add-candidate-metadata: missing entry_format is treated as legacy-cjs', () => {
  const fixture = setupAcmCandidateFixture('add-candidate-metadata-legacy-default-', {
    tarball_integrity: 'sha512-x',
    tarball_sha256: 'y',
    entry_js_offset: 10,
    entry_end_offset: 20,
  });
  try {
    const result = runAcmCandidate(fixture, '9.9.9');
    assert.equal(result.status, 0, `Script failed: ${result.stderr}`);

    const configRoot = JSON.parse(fs.readFileSync(fixture.rootConfigPath, 'utf8'));
    const entry = configRoot.versions['9.9.9'];
    assert.equal(entry.entry_format, 'legacy-cjs');
    assert.equal(entry.entry_js_offset, 10);
    assert.equal(entry.entry_end_offset, 20);
  } finally {
    fs.rmSync(fixture.tempRoot, { recursive: true, force: true });
  }
});
