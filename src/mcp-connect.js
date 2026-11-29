'use strict';

function shellQuote(value) {
  return /^[\w./=:@-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

// Terminal command that registers the MCP server in Claude Code for every project.
// The server runs on the app's own binary in Node mode, so Node doesn't need to be installed.
function claudeCodeCommand({ execPath, serverPath }) {
  return ['claude', 'mcp', 'add', '--scope', 'user', 'tdy', '--env', 'ELECTRON_RUN_AS_NODE=1', '--', execPath, serverPath]
    .map(shellQuote).join(' ');
}

module.exports = { claudeCodeCommand };
