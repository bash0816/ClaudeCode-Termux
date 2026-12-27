'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { verify } = require('./assert-readme-upstream');

const EN_PREFIX = "This repo's latest audited release (release manifest): ";
const JA_PREFIX = 'この repo の latest audited release (release manifest 基準): ';

const enLine = (version) => `${EN_PREFIX}\`${version}\``;
const jaLine = (version) => `${JA_PREFIX}\`${version}\``;

function block(lines) {
  return ['<!-- UPSTREAM_VERSION_START -->', ...lines, '<!-- UPSTREAM_VERSION_END -->'].join('\n');
}

test('correct audited lines inside the markers pass', () => {
  const readme = block([
    'Official upstream (`@anthropic-ai/claude-code`): latest `2.1.358` / stable `2.1.352`',
    enLine('2.1.358'),
    '',
    jaLine('2.1.358'),
  ]);
  assert.deepEqual(verify(readme, '2.1.358'), []);
});

test('missing English line is reported', () => {
  const readme = block([jaLine('2.1.358')]);
  const problems = verify(readme, '2.1.358');
  assert.ok(problems.length >= 1);
  assert.ok(problems.includes(`missing line: ${EN_PREFIX}`));
});

test('missing Japanese line is reported', () => {
  const readme = block([enLine('2.1.358')]);
  const problems = verify(readme, '2.1.358');
  assert.ok(problems.length >= 1);
  assert.ok(problems.includes(`missing line: ${JA_PREFIX}`));
});

test('duplicate line is reported', () => {
  const readme = block([enLine('2.1.358'), enLine('2.1.358'), jaLine('2.1.358')]);
  const problems = verify(readme, '2.1.358');
  assert.deepEqual(problems, [`duplicate line: ${EN_PREFIX}`]);
});

test('value mismatch against the manifest is reported for both lines', () => {
  const readme = block([enLine('2.1.346'), jaLine('2.1.346')]);
  const problems = verify(readme, '2.1.358');
  assert.deepEqual(problems, [
    `mismatch: ${EN_PREFIX} found 2.1.346 expected 2.1.358`,
    `mismatch: ${JA_PREFIX} found 2.1.346 expected 2.1.358`,
  ]);
});

test('missing markers are reported', () => {
  const readme = [enLine('2.1.358'), jaLine('2.1.358')].join('\n');
  assert.deepEqual(verify(readme, '2.1.358'), ['UPSTREAM markers not found']);
});

test('stale lines outside the markers are ignored', () => {
  const readme = [
    enLine('2.1.346'),
    jaLine('2.1.346'),
    '',
    block([enLine('2.1.358'), jaLine('2.1.358')]),
    '',
    enLine('2.1.346'),
  ].join('\n');
  assert.deepEqual(verify(readme, '2.1.358'), []);
});

test('line without backticks is reported as unparseable', () => {
  const badLine = `${EN_PREFIX}2.1.358`;
  const readme = block([badLine, jaLine('2.1.358')]);
  assert.deepEqual(verify(readme, '2.1.358'), [`unparseable line: ${badLine}`]);
});
