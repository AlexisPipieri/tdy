'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const { claudeCodeCommand } = require('../src/mcp-connect');

test('Claude Code command for the installed app', () => {
  assert.equal(
    claudeCodeCommand({
      execPath: '/Applications/tdy.app/Contents/MacOS/tdy',
      serverPath: '/Applications/tdy.app/Contents/Resources/mcp/server.cjs',
    }),
    'claude mcp add --scope user tdy --env ELECTRON_RUN_AS_NODE=1 -- '
      + '/Applications/tdy.app/Contents/MacOS/tdy /Applications/tdy.app/Contents/Resources/mcp/server.cjs',
  );
});

test('paths with spaces, quotes or $ reach the command unchanged', () => {
  const execPath = "/Users/o'neil/My Apps/$HOME/tdy";
  const command = claudeCodeCommand({ execPath, serverPath: '/a b/server.cjs' });
  // Let a real shell split it, with `claude` replaced by a printer
  const out = execFileSync('/bin/sh', ['-c', `claude() { printf '%s\\n' "$@"; }; ${command}`], { encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n').slice(-2), [execPath, '/a b/server.cjs']);
});
