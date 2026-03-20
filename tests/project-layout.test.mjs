import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('package metadata exposes the expected CLI and scripts', async () => {
  const packageJsonPath = path.join(root, 'package.json')
  const raw = await readFile(packageJsonPath, 'utf8')
  const pkg = JSON.parse(raw)

  assert.equal(pkg.type, 'module')
  assert.deepEqual(pkg.bin, {
    'coco': './dist/index.js',
    'cco': './dist/cli.js',
  })
  assert.equal(pkg.scripts.build, 'tsc -p tsconfig.json')
  assert.equal(pkg.scripts.test, 'tsx --test tests/**/*.test.ts tests/**/*.test.mjs')
  assert.equal(pkg.scripts.benchmark, 'tsx scripts/benchmark.ts')
  assert.equal(pkg.scripts.start, 'node dist/index.js')
  assert.equal(pkg.scripts.dev, 'tsx src/index.ts')
  assert.equal(pkg.scripts['install:claude-skill'], 'node skills/coco/scripts/install.mjs')
})

test('tsconfig enables modern ESM compilation into dist', async () => {
  const tsconfigPath = path.join(root, 'tsconfig.json')
  const raw = await readFile(tsconfigPath, 'utf8')
  // Strip single-line comments (JSONC) before parsing
  const stripped = raw.replace(/\/\/.*$/gm, '')
  const tsconfig = JSON.parse(stripped)

  assert.equal(tsconfig.compilerOptions.outDir, 'dist')
  assert.equal(tsconfig.compilerOptions.rootDir, 'src')
  assert.equal(tsconfig.compilerOptions.module, 'NodeNext')
  assert.equal(tsconfig.compilerOptions.moduleResolution, 'NodeNext')
  assert.deepEqual(tsconfig.include, ['src/**/*.ts'])
})
