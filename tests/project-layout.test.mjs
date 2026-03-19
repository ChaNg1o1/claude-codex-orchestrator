import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const root = '/Users/chang1o/Code/claude-codex-orchestrator'

test('package metadata exposes the expected CLI and scripts', async () => {
  const packageJsonPath = path.join(root, 'package.json')
  const raw = await readFile(packageJsonPath, 'utf8')
  const pkg = JSON.parse(raw)

  assert.equal(pkg.type, 'module')
  assert.deepEqual(pkg.bin, {
    'claude-codex-orchestrator': './dist/index.js',
  })
  assert.equal(pkg.scripts.build, 'tsc -p tsconfig.json')
  assert.equal(pkg.scripts.test, 'tsx --test tests/**/*.test.ts tests/**/*.test.mjs')
  assert.equal(pkg.scripts.benchmark, 'tsx scripts/benchmark.ts')
  assert.equal(pkg.scripts.start, 'node dist/index.js')
})

test('tsconfig enables modern ESM compilation into dist', async () => {
  const tsconfigPath = path.join(root, 'tsconfig.json')
  const raw = await readFile(tsconfigPath, 'utf8')
  const tsconfig = JSON.parse(raw)

  assert.equal(tsconfig.compilerOptions.outDir, 'dist')
  assert.equal(tsconfig.compilerOptions.rootDir, 'src')
  assert.equal(tsconfig.compilerOptions.module, 'NodeNext')
  assert.equal(tsconfig.compilerOptions.moduleResolution, 'NodeNext')
  assert.deepEqual(tsconfig.include, ['src/**/*.ts'])
})
