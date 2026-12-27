#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const START = '<!-- UPSTREAM_VERSION_START -->';
const END = '<!-- UPSTREAM_VERSION_END -->';
const PREFIXES = [
  "This repo's latest audited release (release manifest): ",
  'この repo の latest audited release (release manifest 基準): ',
];

const repoRoot = path.resolve(__dirname, '..');
const defaultReadmeFile = path.join(repoRoot, 'README.md');
const defaultManifestFile = path.join(repoRoot, 'config', 'claude-termux-release-manifest.json');

const VALUE_RE = /^`([^`]+)`\s*$/;

// Returns the list of problems. An empty array means the audited lines inside
// the UPSTREAM markers match `expected`.
function verify(readmeText, expected) {
  const startIndex = readmeText.indexOf(START);
  const endIndex = startIndex === -1 ? -1 : readmeText.indexOf(END, startIndex + START.length);
  if (startIndex === -1 || endIndex === -1) return ['UPSTREAM markers not found'];

  const lines = readmeText.slice(startIndex + START.length, endIndex).split('\n');
  const problems = [];
  for (const prefix of PREFIXES) {
    const matched = lines.filter((line) => line.startsWith(prefix));
    if (matched.length === 0) {
      problems.push(`missing line: ${prefix}`);
    } else if (matched.length > 1) {
      problems.push(`duplicate line: ${prefix}`);
    } else {
      const line = matched[0];
      const valueMatch = VALUE_RE.exec(line.slice(prefix.length));
      if (!valueMatch) {
        problems.push(`unparseable line: ${line}`);
      } else if (valueMatch[1] !== expected) {
        problems.push(`mismatch: ${prefix} found ${valueMatch[1]} expected ${expected}`);
      }
    }
  }
  return problems;
}

function main() {
  const readmeFile = process.argv[2] ? path.resolve(process.argv[2]) : defaultReadmeFile;
  const manifestFile = process.argv[3] ? path.resolve(process.argv[3]) : defaultManifestFile;

  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const expected = manifest.latest_audited_version;
  if (!expected) {
    console.error('ERROR: latest_audited_version not set');
    process.exit(1);
  }

  const problems = verify(fs.readFileSync(readmeFile, 'utf8'), expected);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`ERROR: ${problem}`);
    process.exit(1);
  }
  console.log(`OK: README UPSTREAM audited lines match manifest (${expected})`);
}

module.exports = { verify };

if (require.main === module) main();
