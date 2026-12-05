import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'dashboard', 'public');
const output = path.resolve(root, 'dist');
if (path.relative(root, output) !== 'dist') throw new Error('Invalid dashboard output directory');
await rm(output, {recursive:true, force:true});
await mkdir(output);
await cp(source, output, {recursive:true});
// Pages are served by the dashboard function, which checks the session first.
// Only scripts, styles and images are published as static files.
for (const name of await readdir(output)) {
  if (name.endsWith('.html')) await rm(path.join(output, name));
}
