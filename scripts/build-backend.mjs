import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outFile = path.join(root, 'backend', 'dist', 'server.cjs');

await fs.mkdir(path.dirname(outFile), { recursive: true });

await build({
  entryPoints: [path.join(root, 'backend', 'src', 'server.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: outFile,
  external: ['undici'],
  define: {
    'process.env.WEREWOLF_EMBEDDED': '"1"',
    'import.meta.url': '__importMetaUrl',
  },
  banner: {
    js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
  },
  logLevel: 'info',
});
