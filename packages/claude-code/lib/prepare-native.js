#!/usr/bin/env node
'use strict';

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const config = require(path.join(packageDir, 'config', 'claude-native-audited-versions.json'));
const pkg = require(path.join(packageDir, 'package.json'));
const version = process.argv[2] || pkg.version;
const item = config.versions[version];
const curlRetries = process.env.CLAUDE_TERMUX_FETCH_RETRIES || '4';
const curlConnectTimeout = process.env.CLAUDE_TERMUX_FETCH_CONNECT_TIMEOUT || '20';
const curlMaxTime = process.env.CLAUDE_TERMUX_FETCH_MAX_TIME || '300';

const { validateOffsets, verifyTarball } = require(path.join(packageDir, 'lib', 'native-validators.js'));
const { resumeDownload } = require(path.join(packageDir, 'lib', 'native-fetch.js'));

if (!item) {
  console.error(`Unsupported audited Claude Code version: ${version}`);
  process.exit(1);
}

const SUPPORTED_ENTRY_FORMATS = [undefined, null, '', 'legacy-cjs', 'esm-chunked'];
const entryFormat = item.entry_format;

// Checked before any cache write or download.
if (entryFormat === 'native-elf') {
  console.error('This version requires a newer launcher that this package build does not include yet.');
  console.error('この版は、このパッケージのビルドにまだ含まれていない新しいランチャが必要です。');
  process.exit(1);
}
if (!SUPPORTED_ENTRY_FORMATS.includes(entryFormat)) {
  console.error(`unsupported entry_format: ${entryFormat} for ${version}`);
  process.exit(1);
}

const cacheRoot = process.env.CLAUDE_TERMUX_PACKAGE_CACHE || path.join(os.homedir(), '.claude-termux-native-package');
const versionDir = path.join(cacheRoot, 'versions', version);
const nativeDest = path.join(versionDir, 'app', 'node_modules', '@anthropic-ai', 'claude-code-linux-arm64');
const sourceBin = path.join(nativeDest, 'claude');

if (fs.existsSync(sourceBin)) {
  validateOffsets(sourceBin, item, version);
  process.exit(0);
}

fs.mkdirSync(versionDir, { recursive: true });
const packDir = fs.mkdtempSync(path.join(os.tmpdir(), `claude-code-${version}-`));

try {
  const tgzPath = fetchNativeTarball(item.native_spec, item, version, packDir);
  verifyTarball(tgzPath, item, version);

  const extractDir = path.join(packDir, 'native');
  fs.mkdirSync(extractDir, { recursive: true });
  run('tar', ['-xzf', tgzPath, '-C', extractDir]);

  fs.rmSync(nativeDest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(nativeDest), { recursive: true });
  fs.cpSync(path.join(extractDir, 'package'), nativeDest, { recursive: true });
  validateOffsets(sourceBin, item, version);
} finally {
  fs.rmSync(packDir, { recursive: true, force: true });
}

function run(command, args) {
  const result = cp.spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed`);
  }
}

function runCapture(command, args) {
  const result = cp.spawnSync(command, args, {
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed`);
  }
  return result.stdout.trim();
}

function fetchNativeTarball(spec, item, version, packDir) {
  const directTarball = path.join(packDir, 'native-package.tgz');
  const hashed = Boolean(item.tarball_sha256 || item.tarball_integrity);
  let progressNote = '';

  try {
    const tarballUrl = runCapture('npm', ['view', spec, 'dist.tarball', '--json']).replace(/^"|"$/g, '');
    if (!tarballUrl) {
      throw new Error(`npm view did not return dist.tarball for ${spec}`);
    }
    if (!/^https:\/\//.test(tarballUrl)) {
      throw new Error(`Unexpected tarball URL scheme for ${spec}`);
    }
    if (hashed) {
      const result = resumeDownload({ url: tarballUrl, dest: directTarball, audited: item, version });
      if (!result.ok) {
        progressNote = ' (no progress is shown)';
        throw new Error(`resumable download failed: ${result.reason}`);
      }
    } else {
      run('curl', [
        '--fail',
        '--location',
        '--retry', String(curlRetries),
        '--connect-timeout', String(curlConnectTimeout),
        '--max-time', String(curlMaxTime),
        '--output', directTarball,
        '--',
        tarballUrl,
      ]);
    }
    if (fs.existsSync(directTarball)) {
      return directTarball;
    }
  } catch (error) {
    console.error(`Direct tarball fetch failed for ${spec}; falling back to npm pack${progressNote}.`);
    console.error(error && error.message ? error.message : String(error));
    fs.rmSync(directTarball, { force: true });
  }

  const packJson = runCapture('npm', ['pack', spec, '--pack-destination', packDir, '--json']);
  let packEntries;
  try {
    packEntries = JSON.parse(packJson);
  } catch (error) {
    throw new Error(`npm pack did not return valid JSON for ${spec}`);
  }
  const packEntry = Array.isArray(packEntries) ? packEntries.find(entry => entry && entry.filename) : null;
  if (!packEntry || !packEntry.filename) {
    throw new Error('npm pack did not produce a tgz');
  }
  return path.join(packDir, packEntry.filename);
}
