// Entry point of the Claude Desktop extension (tdy.mcpb).
// Claude keeps its own copy of the extension, which app updates don't touch. So run the server inside
// the installed app, which always matches the app's data format, and fall back to the bundled copy.
const { existsSync } = require('fs');
const { homedir } = require('os');
const { join } = require('path');

const installed = ['/Applications', join(homedir(), 'Applications')]
  .map(dir => join(dir, 'tdy.app', 'Contents', 'Resources', 'mcp', 'server.cjs'))
  .find(existsSync);

require(installed || './server.cjs');
