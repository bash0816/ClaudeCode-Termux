'use strict';

const cp = require('child_process');
const fs = require('fs');
const { verifyTarball } = require('./native-validators.js');

const MAX_ATTEMPTS = 20;
const RESUMABLE_EXIT_CODES = new Set([18, 28, 52, 55, 56, 92]);
const RESUMABLE_HTTP_CODES = new Set([408, 429, 500, 502, 503, 504]);
const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];

function defaultSpawn(command, args, options) {
  return cp.spawnSync(command, args, { ...options, encoding: 'utf8' });
}

function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function defaultLog(message) {
  process.stderr.write(`${message}\n`);
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch (error) {
    return 0;
  }
}

function fallBack(dest, log, reason) {
  fs.rmSync(dest, { force: true });
  log('falling back to npm pack (no progress is shown)');
  return { ok: false, reason };
}

function curlArgs(url, dest, connectTimeout, maxTime) {
  return [
    '--fail',
    '--location',
    '--connect-timeout', connectTimeout,
    '--max-time', maxTime,
    '--continue-at', '-',
    '--write-out', '%{http_code}',
    '--output', dest,
    '--',
    url,
  ];
}

function resumeDownload({
  url,
  dest,
  audited,
  version,
  env = process.env,
  spawn = defaultSpawn,
  sleep = defaultSleep,
  log = defaultLog,
}) {
  const retriesText = env.CLAUDE_TERMUX_FETCH_RETRIES || '4';
  if (!/^\d+$/.test(retriesText)) {
    return fallBack(dest, log, `invalid CLAUDE_TERMUX_FETCH_RETRIES: ${retriesText}`);
  }
  const retries = Number(retriesText);
  const connectTimeout = env.CLAUDE_TERMUX_FETCH_CONNECT_TIMEOUT || '20';
  const maxTime = env.CLAUDE_TERMUX_FETCH_MAX_TIME || '300';

  let attempts = 0;
  let noProgress = 0;
  for (;;) {
    attempts += 1;
    const before = fileSize(dest);
    if (attempts > 1) {
      log(`download interrupted; resuming from ${before} bytes (attempt ${attempts})`);
      sleep(BACKOFF_MS[Math.min(attempts - 2, BACKOFF_MS.length - 1)]);
    }

    const result = spawn('curl', curlArgs(url, dest, connectTimeout, maxTime), {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const code = result.status;
    const httpCode = Number.parseInt(String(result.stdout || '').trim(), 10);

    if (code === 0 || code === 33 || (code === 22 && httpCode === 416)) {
      log('verifying download');
      try {
        verifyTarball(dest, audited, version);
        return { ok: true };
      } catch (error) {
        return fallBack(dest, log, `verification failed: ${error.message}`);
      }
    }

    const resumable = RESUMABLE_EXIT_CODES.has(code)
      || (code === 22 && RESUMABLE_HTTP_CODES.has(httpCode));
    if (!resumable) {
      return fallBack(dest, log, `curl exit ${code}, http ${httpCode}`);
    }

    const grew = fileSize(dest) > before;
    noProgress = grew ? 0 : noProgress + 1;
    if (retries === 0) {
      return fallBack(dest, log, 'single attempt (CLAUDE_TERMUX_FETCH_RETRIES=0)');
    }
    if (noProgress > retries) {
      return fallBack(dest, log, `no progress in ${noProgress} consecutive attempts`);
    }
    if (attempts >= MAX_ATTEMPTS) {
      return fallBack(dest, log, `attempt limit ${MAX_ATTEMPTS} reached`);
    }
  }
}

module.exports = { resumeDownload };
