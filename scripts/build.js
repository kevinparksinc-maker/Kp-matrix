import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import './check.js';

const distDir = path.resolve('dist');
const publicDir = path.resolve('public');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });
cpSync(publicDir, distDir, {
  recursive: true,
  filter: src => !src.includes(`${path.sep}assets${path.sep}aistudio`),
});

console.log('Build output prepared in dist/.');
