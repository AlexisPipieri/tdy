// Starts an MCP server command against a temporary data folder and checks it end to end:
//   node mcp/smoke-test.mjs <command> [args...]
// The environment is passed through, so ELECTRON_RUN_AS_NODE=1 works for testing the packaged app.
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('Usage: node mcp/smoke-test.mjs <command> [args...]');
  process.exit(2);
}
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dataDir = mkdtempSync(join(tmpdir(), 'tdy-smoke-'));
const env = { ...process.env, TDY_DATA_DIR: dataDir };

const client = new Client({ name: 'smoke-test', version: '0' });
try {
  await client.connect(new StdioClientTransport({ command, args, env }));
  assert.deepEqual(client.getServerVersion(), { name: 'tdy', version });
  assert.equal((await client.listTools()).tools.length, 7);
  assert.equal((await client.listPrompts()).prompts.length, 2);

  const added = await client.callTool({ name: 'add_tasks', arguments: { tasks: [{ title: 'smoke', label: 'Test' }] } });
  assert.ok(!added.isError, added.content[0].text);
  const saved = JSON.parse(readFileSync(join(dataDir, 'tasks.json'), 'utf8'));
  assert.deepEqual(saved.tasks.map(t => t.title), ['smoke']);
  const bad = await client.callTool({ name: 'complete_task', arguments: { id: 'missing' } });
  assert.equal(bad.isError, true);
  await client.close();

  // The server must stop by itself when the client goes away, or every session would leave a process behind.
  // Wait for its first reply before closing its input, so a slow start isn't mistaken for a failed stop.
  const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise(resolve => child.on('exit', code => resolve(code)));
  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke-test', version: '0' } },
  }) + '\n');
  await Promise.race([new Promise(resolve => child.stdout.once('data', resolve)), exited]);
  child.stdin.end();
  const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
  assert.equal(await exited, 0, 'the server should exit cleanly when its input closes');
  clearTimeout(timer);
  console.log(`MCP smoke test passed (tdy ${version})`);
} finally {
  await client.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
}
