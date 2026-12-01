import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { renderStudio } from '../dashboard/studio-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'dashboard', 'public');
const output = path.resolve(root, 'dist');
if (path.relative(root, output) !== 'dist') throw new Error('Invalid dashboard output directory');
await rm(output, {recursive:true, force:true});
await mkdir(output);
await cp(source, output, {recursive:true});
const file = path.join(output, 'index.html');
await writeFile(file, renderStudio(await readFile(file, 'utf8')));
