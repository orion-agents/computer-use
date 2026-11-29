import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRunDirectory } from '../src/run-directory.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

async function temp(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'computer-use-runs-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('creates distinct empty run directories without changing existing data', async t => {
  const parent = await temp(t);
  await writeFile(path.join(parent, 'keep.txt'), 'existing data');
  const first = await createRunDirectory(parent);
  await writeFile(path.join(first.path, 'result.txt'), 'first result');
  const second = await createRunDirectory(parent);
  assert.notEqual(first.runId, second.runId);
  assert.equal(path.basename(first.path), first.runId);
  assert.equal(path.dirname(first.path), path.dirname(second.path));
  assert.deepEqual(await readdir(second.path), []);
  assert.equal(await readFile(path.join(first.path, 'result.txt'), 'utf8'), 'first result');
  assert.equal(await readFile(path.join(parent, 'keep.txt'), 'utf8'), 'existing data');
  assert.equal((await lstat(second.path)).isDirectory(), true);
});

test('concurrent creators get independent run directories', async t => {
  const parent = await temp(t);
  const created = await Promise.all(Array.from({ length: 20 }, () => createRunDirectory(parent)));
  assert.equal(new Set(created.map(item => item.runId)).size, 20);
  assert.equal(new Set(created.map(item => item.path)).size, 20);
  for (const item of created) assert.deepEqual(await readdir(item.path), []);
});

test('refuses missing, file and symlink parents', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'file');
  const link = path.join(dir, 'link');
  await writeFile(file, 'unchanged');
  await symlink(dir, link, 'dir');
  for (const [parent, code] of [[path.join(dir, 'missing'), 'WORKSPACE_PARENT_NOT_FOUND'], [file, 'INVALID_WORKSPACE_PARENT'], [link, 'INVALID_WORKSPACE_PARENT'], [`${link}/`, 'INVALID_WORKSPACE_PARENT']]) {
    await assert.rejects(createRunDirectory(parent), error => error.code === code);
  }
  assert.equal(await readFile(file, 'utf8'), 'unchanged');
  assert.equal((await readdir(dir)).includes('runs'), false);
});

test('refuses a runs symlink or file without touching its target', async t => {
  const base = await temp(t);
  const target = path.join(base, 'target');
  const parent = path.join(base, 'parent');
  await mkdir(target);
  await mkdir(parent);
  await writeFile(path.join(target, 'keep'), 'unchanged');
  await symlink(target, path.join(parent, 'runs'), 'dir');
  await assert.rejects(createRunDirectory(parent), error => error.code === 'INVALID_RUNS_DIRECTORY');
  assert.deepEqual(await readdir(target), ['keep']);
  await rm(path.join(parent, 'runs'));
  await writeFile(path.join(parent, 'runs'), 'unchanged');
  await assert.rejects(createRunDirectory(parent), error => error.code === 'INVALID_RUNS_DIRECTORY');
  assert.equal(await readFile(path.join(parent, 'runs'), 'utf8'), 'unchanged');
});

test('CLI creates distinct run directories and retains failure reports', async t => {
  const parent = await temp(t);
  const isolatedHome = await temp(t);
  const env = { ...process.env, HOME: isolatedHome };
  const args = [cli, '--runs-dir', parent, '--driver', '/nonexistent/computer-use-driver'];
  const first = spawnSync(process.execPath, args, { encoding: 'utf8', env });
  const second = spawnSync(process.execPath, args, { encoding: 'utf8', env });
  assert.equal(first.status, 1);
  assert.equal(second.status, 1);
  const a = JSON.parse(first.stdout), b = JSON.parse(second.stdout);
  assert.equal(a.status, 'failure');
  assert.equal(b.status, 'failure');
  assert.notEqual(a.artifact_path, b.artifact_path);
  for (const report of [a, b]) {
    const saved = JSON.parse(await readFile(path.join(path.dirname(report.artifact_path), 'report.json'), 'utf8'));
    assert.equal(saved.task_id, report.task_id);
  }
});
