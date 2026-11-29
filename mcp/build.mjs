// Builds what the packaged app ships in Contents/Resources/mcp:
//   server.cjs  the MCP server as a single file, run with the app's own binary (ELECTRON_RUN_AS_NODE=1)
//   tdy.mcpb    the Claude Desktop extension (a zip): manifest.json + launcher + a copy of server.cjs
import { build } from 'esbuild';
import { execFileSync } from 'child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import mcpTools from '../src/mcp-tools.js';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
const staging = join(out, 'extension');
const { version } = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(join(staging, 'server'), { recursive: true });

await build({
  entryPoints: [join(here, 'index.js')],
  outfile: join(out, 'server.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  logLevel: 'warning',
});

const manifest = {
  manifest_version: '0.3',
  name: 'tdy',
  display_name: 'tdy',
  version,
  description: 'Read and edit your tdy to-do list.',
  author: { name: 'Alexis Pipieri', url: 'https://github.com/AlexisPipieri/tdy' },
  icon: 'icon.png',
  server: {
    type: 'node',
    entry_point: 'server/index.cjs',
    mcp_config: { command: 'node', args: ['${__dirname}/server/index.cjs'], env: {} },
  },
  tools: mcpTools.TOOLS.map(({ name, description }) => ({ name, description })),
  prompts: mcpTools.PROMPTS.map(({ name, description, text }) => ({ name, description, text })),
  compatibility: { platforms: ['darwin'], runtimes: { node: '>=18.0.0' } },
};
writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
copyFileSync(join(here, 'launcher.cjs'), join(staging, 'server', 'index.cjs'));
copyFileSync(join(out, 'server.cjs'), join(staging, 'server', 'server.cjs'));
copyFileSync(join(here, '..', 'build', 'icon.png'), join(staging, 'icon.png'));

execFileSync('zip', ['-q', '-r', '-X', join(out, 'tdy.mcpb'), '.'], { cwd: staging });
