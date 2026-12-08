'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const MODULE_PATH = path.join(__dirname, 'native-fetch.js');
const VERSION = '0.0.0-test';
const BODY_SIZE = 65536;
const BODY = Buffer.from(Array.from({ length: BODY_SIZE }, (_, i) => ((i * 31) + 7) & 0xff));
const AUDITED = {
  tarball_sha256: crypto.createHash('sha256').update(BODY).digest('hex'),
  tarball_integrity: `sha512-${crypto.createHash('sha512').update(BODY).digest('base64')}`,
  tarball_size: BODY_SIZE,
};
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'native-fetch-test-'));
const BODY_PATH = path.join(ROOT, 'body.bin');
fs.writeFileSync(BODY_PATH, BODY);
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

// Runs in a separate node process. Serves BODY_PATH over 127.0.0.1 according to `mode`.
function serverMain() {
  const fs = require('fs');
  const http = require('http');
  const [bodyPath, mode, logPath] = process.argv.slice(1);
  const body = fs.readFileSync(bodyPath);
  const total = body.length;
  const corrupt = Buffer.from(body);
  corrupt[0] ^= 0xff;
  let count = 0;

  function rangeHeaders(from) {
    return from > 0 ? { 'Content-Range': `bytes ${from}-${total - 1}/${total}` } : {};
  }

  function sendFrom(res, buf, from) {
    res.writeHead(from > 0 ? 206 : 200, {
      'Content-Length': total - from,
      ...rangeHeaders(from),
    });
    res.end(buf.subarray(from));
  }

  function cutAfter(req, res, from, bytes) {
    res.writeHead(from > 0 ? 206 : 200, {
      'Content-Length': total - from,
      ...rangeHeaders(from),
    });
    res.write(body.subarray(from, from + bytes), () => req.socket.destroy());
  }

  const server = http.createServer((req, res) => {
    count += 1;
    const range = req.headers.range || '-';
    fs.appendFileSync(logPath, `${count} ${req.method} ${range}\n`);
    const match = /^bytes=(\d+)-$/.exec(req.headers.range || '');
    const from = match ? Number(match[1]) : 0;

    if (mode === 'ignore-range') return sendFrom(res, body, 0);
    if (mode === '404') {
      res.writeHead(404);
      return res.end('not found');
    }
    if (mode === '503') {
      res.writeHead(503);
      return res.end('unavailable');
    }
    if (mode === '503-once' && count === 1) {
      res.writeHead(503);
      return res.end('unavailable');
    }
    if (mode === '416-complete') {
      if (from >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        return res.end();
      }
      return sendFrom(res, body, from);
    }
    if (mode === 'corrupt') return sendFrom(res, corrupt, 0);
    if (mode === 'resume' && count === 1) return cutAfter(req, res, 0, 16384);
    if (mode === 'maxtime' && count === 1) {
      res.writeHead(200, { 'Content-Length': total });
      res.write(body.subarray(0, 16384));
      return undefined;
    }
    if (mode === 'cut') return cutAfter(req, res, from, 1024);
    return sendFrom(res, body, from);
  });

  server.listen(0, '127.0.0.1', () => {
    process.stdout.write(`PORT ${server.address().port}\n`);
  });
}

// Runs in a separate node process. Calls resumeDownload with a no-op sleep and writes the result to outPath.
function runnerMain() {
  const fs = require('fs');
  const cfg = JSON.parse(process.argv[1]);
  const { resumeDownload } = require(cfg.modulePath);
  const sleeps = [];
  const result = resumeDownload({
    url: cfg.url,
    dest: cfg.dest,
    audited: cfg.audited,
    version: cfg.version,
    env: cfg.env,
    sleep: (ms) => sleeps.push(ms),
  });
  fs.writeFileSync(cfg.outPath, JSON.stringify({ result, sleeps }));
}

function startServer(mode, logPath) {
  const child = cp.spawn(
    process.execPath,
    ['-e', `(${serverMain})()`, BODY_PATH, mode, logPath],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  return new Promise((resolve, reject) => {
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk;
      const match = /PORT (\d+)\n/.exec(buffer);
      if (match) {
        resolve({ child, url: `http://127.0.0.1:${match[1]}/pkg.tgz` });
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', onData);
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`test server exited early with ${code}`)));
  });
}

async function withServer(mode, run) {
  const dir = fs.mkdtempSync(path.join(ROOT, `${mode}-`));
  const logPath = path.join(dir, 'requests.log');
  const server = await startServer(mode, logPath);
  try {
    return await run({ dir, url: server.url, logPath, dest: path.join(dir, 'pkg.tgz') });
  } finally {
    server.child.kill();
  }
}

function newCase(name) {
  return fs.mkdtempSync(path.join(ROOT, `${name}-`));
}

function requestLog(logPath) {
  if (!fs.existsSync(logPath)) return [];
  return fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
}

function runResume({ dir, url, dest, env = {} }) {
  const outPath = path.join(dir, 'out.json');
  const cfg = {
    modulePath: MODULE_PATH,
    url,
    dest,
    audited: AUDITED,
    version: VERSION,
    env,
    outPath,
  };
  const proc = cp.spawnSync(
    process.execPath,
    ['-e', `(${runnerMain})()`, JSON.stringify(cfg)],
    { encoding: 'utf8', timeout: 60000 },
  );
  if (!fs.existsSync(outPath)) {
    assert.fail(`runner did not finish (status ${proc.status}): ${proc.stderr}`);
  }
  const out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  return { ...out, stdout: proc.stdout, stderr: proc.stderr };
}

function closedPortUrl() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(`http://127.0.0.1:${port}/pkg.tgz`));
    });
  });
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const LONG = { timeout: 60000 };

test('resumes from the stopped offset after a mid-body disconnect', LONG, async () => {
  await withServer('resume', async (ctx) => {
    const out = runResume({ ...ctx });
    assert.deepEqual(out.result, { ok: true });
    assert.deepEqual(fs.readFileSync(ctx.dest), BODY);
    assert.deepEqual(out.sleeps, [1000]);
    const log = requestLog(ctx.logPath);
    assert.equal(log.length, 2);
    const resumeFrom = Number(/bytes=(\d+)-$/.exec(log[1])[1]);
    assert.ok(resumeFrom > 0 && resumeFrom < BODY_SIZE, `resumed from ${resumeFrom}`);
    assert.match(out.stderr, /resuming from \d+ bytes \(attempt 2\)/);
  });
});

test('resumes after curl stops at --max-time', LONG, async () => {
  await withServer('maxtime', async (ctx) => {
    const out = runResume({ ...ctx, env: { CLAUDE_TERMUX_FETCH_MAX_TIME: '1' } });
    assert.deepEqual(out.result, { ok: true });
    assert.deepEqual(fs.readFileSync(ctx.dest), BODY);
    assert.equal(requestLog(ctx.logPath).length, 2);
    assert.deepEqual(out.sleeps, [1000]);
  });
});

test('a complete file followed by HTTP 416 is verified and accepted', LONG, async () => {
  await withServer('416-complete', async (ctx) => {
    fs.writeFileSync(ctx.dest, BODY);
    const out = runResume({ ...ctx });
    assert.deepEqual(out.result, { ok: true });
    assert.deepEqual(fs.readFileSync(ctx.dest), BODY);
    assert.ok(requestLog(ctx.logPath).length <= 1);
    assert.deepEqual(out.sleeps, []);
  });
});

test('a server that ignores Range (curl 33) falls back and removes the partial file', LONG, async () => {
  await withServer('ignore-range', async (ctx) => {
    fs.writeFileSync(ctx.dest, BODY.subarray(0, 16384));
    const out = runResume({ ...ctx });
    assert.equal(out.result.ok, false);
    assert.match(out.result.reason, /^verification failed:/);
    assert.equal(fs.existsSync(ctx.dest), false);
    assert.equal(requestLog(ctx.logPath).length, 1);
    assert.deepEqual(out.sleeps, []);
  });
});

test('corrupt content fails verification and falls back', LONG, async () => {
  await withServer('corrupt', async (ctx) => {
    const out = runResume({ ...ctx });
    assert.equal(out.result.ok, false);
    assert.match(out.result.reason, /^verification failed:/);
    assert.equal(fs.existsSync(ctx.dest), false);
    assert.equal(requestLog(ctx.logPath).length, 1);
    assert.deepEqual(out.sleeps, []);
  });
});

test('HTTP 503 is retried and then succeeds', LONG, async () => {
  await withServer('503-once', async (ctx) => {
    const out = runResume({ ...ctx });
    assert.deepEqual(out.result, { ok: true });
    assert.deepEqual(fs.readFileSync(ctx.dest), BODY);
    assert.equal(requestLog(ctx.logPath).length, 2);
    assert.deepEqual(out.sleeps, [1000]);
  });
});

test('HTTP 404 falls back immediately without retrying', LONG, async () => {
  await withServer('404', async (ctx) => {
    const out = runResume({ ...ctx });
    assert.deepEqual(out.result, { ok: false, reason: 'curl exit 22, http 404' });
    assert.equal(fs.existsSync(ctx.dest), false);
    assert.equal(requestLog(ctx.logPath).length, 1);
    assert.deepEqual(out.sleeps, []);
  });
});

test('connection refused falls back immediately without retrying', LONG, async () => {
  const dir = newCase('refused');
  const url = await closedPortUrl();
  const dest = path.join(dir, 'pkg.tgz');
  const out = runResume({ dir, url, dest });
  assert.equal(out.result.ok, false);
  assert.match(out.result.reason, /^curl exit 7,/);
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(out.sleeps, []);
});

test('stops after more consecutive no-progress attempts than CLAUDE_TERMUX_FETCH_RETRIES', LONG, async () => {
  await withServer('503', async (ctx) => {
    const out = runResume({ ...ctx, env: { CLAUDE_TERMUX_FETCH_RETRIES: '1' } });
    assert.deepEqual(out.result, {
      ok: false,
      reason: 'no progress in 2 consecutive attempts',
    });
    assert.equal(fs.existsSync(ctx.dest), false);
    assert.equal(requestLog(ctx.logPath).length, 2);
    assert.deepEqual(out.sleeps, [1000]);
  });
});

test('stops at the 20-attempt cap even while progress is made', LONG, async () => {
  await withServer('cut', async (ctx) => {
    const out = runResume({ ...ctx });
    assert.deepEqual(out.result, { ok: false, reason: 'attempt limit 20 reached' });
    assert.equal(fs.existsSync(ctx.dest), false);
    assert.equal(requestLog(ctx.logPath).length, 20);
    const expectedSleeps = Array.from({ length: 19 }, (_, i) => BACKOFF_MS[Math.min(i, BACKOFF_MS.length - 1)]);
    assert.deepEqual(out.sleeps, expectedSleeps);
  });
});

test('CLAUDE_TERMUX_FETCH_RETRIES=0 makes a single attempt even after progress', LONG, async () => {
  await withServer('cut', async (ctx) => {
    const out = runResume({ ...ctx, env: { CLAUDE_TERMUX_FETCH_RETRIES: '0' } });
    assert.deepEqual(out.result, {
      ok: false,
      reason: 'single attempt (CLAUDE_TERMUX_FETCH_RETRIES=0)',
    });
    assert.equal(fs.existsSync(ctx.dest), false);
    assert.equal(requestLog(ctx.logPath).length, 1);
    assert.deepEqual(out.sleeps, []);
  });
});

test('curl HTTP status codes never reach stdout', LONG, async () => {
  await withServer('503-once', async (ctx) => {
    const out = runResume({ ...ctx });
    assert.equal(out.result.ok, true);
    assert.equal(out.stdout, '');
  });
});
