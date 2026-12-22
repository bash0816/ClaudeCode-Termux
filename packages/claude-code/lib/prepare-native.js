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
const { validateNativeElfFile } = require(path.join(packageDir, 'lib', 'native-validators.js'));
const { patchInterp, DEFAULT_LOADER } = require(path.join(packageDir, 'lib', 'elf-interp-patch.js'));

// native-elf 版の最終成果物: <cacheRoot>/versions/<version>/native-elf/claude(ランチャが使用)

if (!item) {
  console.error(`Unsupported audited Claude Code version: ${version}`);
  process.exit(1);
}

const SUPPORTED_ENTRY_FORMATS = [undefined, null, '', 'legacy-cjs', 'esm-chunked'];
const entryFormat = item.entry_format;

if (entryFormat !== 'native-elf' && !SUPPORTED_ENTRY_FORMATS.includes(entryFormat)) {
  console.error(`unsupported entry_format: ${entryFormat} for ${version}`);
  process.exit(1);
}

const cacheRoot = process.env.CLAUDE_TERMUX_PACKAGE_CACHE || path.join(os.homedir(), '.claude-termux-native-package');
const versionDir = path.join(cacheRoot, 'versions', version);

if (entryFormat === 'native-elf') {
  prepareNativeElf().catch((error) => {
    console.error(`prepare failed: ${error && error.message ? error.message : String(error)}`);
    if (error && error.ja) {
      console.error(error.ja);
    }
    process.exit(1);
  });
  return;
}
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

function nativeElfError(message, messageJa) {
  const error = new Error(message);
  error.ja = messageJa;
  return error;
}

async function prepareNativeElf() {
  if (!item.patched_sha256) {
    throw nativeElfError(
      `native-elf item for ${version} has no patched_sha256`,
      `${version} の native-elf 設定に patched_sha256 がありません。`,
    );
  }
  if (!item.tarball_sha256 && !item.tarball_integrity) {
    throw nativeElfError(
      `native-elf item for ${version} has no tarball_sha256 or tarball_integrity`,
      `${version} の native-elf 設定に tarball_sha256 または tarball_integrity がありません。`,
    );
  }

  const finalDir = path.join(versionDir, 'native-elf');
  const finalBin = path.join(finalDir, 'claude');
  const stampPath = path.join(versionDir, 'stamp.json');

  // 1. Up-to-date check. No full hash: compare stamp fields, size and mtime.
  if (fs.existsSync(finalBin) && fs.existsSync(stampPath)) {
    let stamp = null;
    try {
      stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    } catch (error) {
      stamp = null;
    }
    if (stamp) {
      const current = fs.statSync(finalBin);
      if (
        stamp.version === version &&
        stamp.patched_sha256 === item.patched_sha256 &&
        stamp.interp === DEFAULT_LOADER &&
        stamp.size === current.size &&
        stamp.mtimeMs === current.mtimeMs
      ) {
        return;
      }
    }
  }

  // 2. Free space check on the nearest existing ancestor of the cache directory.
  const required =
    (Number(item.tarball_size) || Number(item.binary_size)) + Number(item.binary_size) * 2 + 256 * 1024 * 1024;
  let probe = versionDir;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) {
    probe = path.dirname(probe);
  }
  const fsStat = fs.statfsSync(probe);
  const available = Number(fsStat.bavail) * Number(fsStat.bsize);
  if (available < required) {
    const MiB = 1024 * 1024;
    throw nativeElfError(
      `not enough free space: need ${Math.ceil(required / MiB)} MiB, have ${Math.floor(available / MiB)} MiB`,
      `空き容量が不足: 必要 ${Math.ceil(required / MiB)} MiB、空き ${Math.floor(available / MiB)} MiB`,
    );
  }

  // 3. Work in a temporary directory inside the cache, so the final rename stays on one filesystem.
  fs.mkdirSync(versionDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(versionDir, '.tmp-native-elf-'));
  try {
    const probeFile = path.join(tmp, 'exec-probe');
    fs.writeFileSync(probeFile, '', { mode: 0o755 });
    try {
      fs.accessSync(probeFile, fs.constants.X_OK);
    } catch (error) {
      throw nativeElfError('cache directory is not executable (noexec)', 'キャッシュ先が実行不可(noexec)');
    }

    // 4. Fetch, verify and extract.
    const tgzPath = fetchNativeTarball(item.native_spec, item, version, tmp);
    verifyTarball(tgzPath, item, version);
    const extractDir = path.join(tmp, 'extract');
    fs.mkdirSync(extractDir, { recursive: true });
    // Extract only package/claude so no other archive member can be written.
    run('tar', ['-xzf', tgzPath, '-C', extractDir, 'package/claude']);
    const binPath = path.join(extractDir, 'package', 'claude');
    const st = fs.lstatSync(binPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw nativeElfError(
        'extracted package/claude is not a regular file',
        '展開された package/claude が通常ファイルではありません',
      );
    }

    // 5. Validate the native-elf layout.
    await validateNativeElfFile(binPath, item);

    // 6. Patch the interpreter and check the result against the audited hash.
    if (item.interp_path && item.interp_path !== DEFAULT_LOADER) {
      throw nativeElfError(
        `interp_path differs from DEFAULT_LOADER: ${item.interp_path} != ${DEFAULT_LOADER}`,
        `interp_path と DEFAULT_LOADER が異なるため中止します: ${item.interp_path} != ${DEFAULT_LOADER}`,
      );
    }
    const patched = patchInterp(binPath, { loader: DEFAULT_LOADER });
    if (patched.patchedSha256 !== item.patched_sha256) {
      throw nativeElfError(
        `patched sha256 mismatch: expected ${item.patched_sha256}, got ${patched.patchedSha256}`,
        `パッチ後 sha256 が不一致: 期待 ${item.patched_sha256}、実際 ${patched.patchedSha256}`,
      );
    }

    // 7. Install the final binary. Nothing under native-elf/ is touched before this point.
    fs.chmodSync(binPath, 0o755);
    fs.mkdirSync(finalDir, { recursive: true });
    fs.renameSync(binPath, finalBin);
    let installed = null;
    try {
      const s = fs.statSync(finalBin);
      installed = { ino: s.ino, size: s.size, mtimeMs: s.mtimeMs };
    } catch {
      // handled below
    }

    // 8. Write the stamp last, via a temporary file and rename.
    const stampTmp = path.join(versionDir, `stamp.json.${process.pid}.tmp`);
    try {
      const finalStat = fs.statSync(finalBin);
      const stamp = {
        version,
        binary_sha256: item.binary_sha256,
        patched_sha256: patched.patchedSha256,
        size: finalStat.size,
        mtimeMs: finalStat.mtimeMs,
        interp: DEFAULT_LOADER,
        prepared_at: new Date().toISOString(),
      };
      fs.writeFileSync(stampTmp, `${JSON.stringify(stamp, null, 2)}\n`);
      fs.renameSync(stampTmp, stampPath);
    } catch (err) {
      // If the stamp cannot be written, remove the just-installed binary so a failed preparation leaves no final file
      // Only remove the binary if it is still the one this process installed.
      let current = null;
      try {
        current = fs.statSync(finalBin);
      } catch {
        current = null;
      }
      if (
        current &&
        (installed === null ||
          (current.ino === installed.ino &&
            current.size === installed.size &&
            current.mtimeMs === installed.mtimeMs))
      ) {
        try {
          fs.rmSync(finalBin, { force: true });
        } catch {
          // best effort
        }
      }
      try {
        fs.rmSync(stampTmp, { force: true });
      } catch {
        // best effort
      }
      throw err;
    }
  } finally {
    // 9. Always remove the temporary directory.
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
