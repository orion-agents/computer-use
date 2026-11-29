import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireDesktopLock } from '../src/desktop-lock.mjs';

async function privateDirectory(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'computer-use-lock-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('only one owner may hold the desktop across independent processes', async (t) => {
  const dir = await privateDirectory(t);
  const lock = await acquireDesktopLock({ directory: dir });
  const moduleUrl = pathToFileURL(path.resolve('src/desktop-lock.mjs')).href;
  const script = `const {acquireDesktopLock} = await import(process.argv[1]);
    try { await acquireDesktopLock({directory:process.argv[2]}); process.exit(9); }
    catch (e) { process.stdout.write(e.code); }`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, moduleUrl, dir], { encoding: 'utf8' });
  assert.equal(child.status, 0);
  assert.equal(child.stdout, 'DESKTOP_LOCK_HELD');
  await lock.release();
  await lock.release(); // idempotent, cannot delete the next owner's lock
  const next = await acquireDesktopLock({ directory: dir });
  await lock.release();
  await assert.rejects(acquireDesktopLock({ directory: dir }), { code: 'DESKTOP_LOCK_HELD' });
  await next.release();
});

test('pre-existing and malformed locks are never removed automatically', async (t) => {
  const dir = await privateDirectory(t);
  const file = path.join(dir, 'desktop.lock');
  await writeFile(file, 'stale or incomplete', { mode: 0o600 });
  await assert.rejects(acquireDesktopLock({ directory: dir }), { code: 'DESKTOP_LOCK_HELD' });
  assert.equal(await readFile(file, 'utf8'), 'stale or incomplete');
});

test('release refuses to remove a changed owner token', async (t) => {
  const dir = await privateDirectory(t);
  const lock = await acquireDesktopLock({ directory: dir });
  await writeFile(lock.path, JSON.stringify({ token: 'not-the-owner' }));
  await assert.rejects(lock.release(), { code: 'DESKTOP_LOCK_OWNERSHIP_LOST' });
  assert.equal(JSON.parse(await readFile(lock.path, 'utf8')).token, 'not-the-owner');
});

test('release refuses a replacement inode, even if the replacement has the old token', async (t) => {
  const dir = await privateDirectory(t);
  const lock = await acquireDesktopLock({ directory: dir });
  const original = await readFile(lock.path, 'utf8');
  // Keep the original inode alive so the filesystem cannot immediately reuse it.
  const originalCopy = path.join(dir, 'original.lock');
  const { rename } = await import('node:fs/promises');
  await rename(lock.path, originalCopy);
  await writeFile(lock.path, original, { mode: 0o600 });
  await assert.rejects(lock.release(), { code: 'DESKTOP_LOCK_OWNERSHIP_LOST' });
  assert.equal(await readFile(lock.path, 'utf8'), original);
});

test('refuses a symlink lock and does not touch its target', async (t) => {
  const dir = await privateDirectory(t);
  const target = path.join(dir, 'target');
  await writeFile(target, 'leave alone');
  await symlink(target, path.join(dir, 'desktop.lock'));
  await assert.rejects(acquireDesktopLock({ directory: dir }), { code: 'DESKTOP_LOCK_HELD' });
  assert.equal(await readFile(target, 'utf8'), 'leave alone');
});

test('release refuses a lock path replaced by a symlink', async (t) => {
  const dir = await privateDirectory(t);
  const lock = await acquireDesktopLock({ directory: dir });
  const target = path.join(dir, 'target');
  await writeFile(target, 'leave alone');
  await unlink(lock.path);
  await symlink(target, lock.path);
  await assert.rejects(lock.release(), { code: 'DESKTOP_LOCK_OWNERSHIP_LOST' });
  assert.equal(await readFile(target, 'utf8'), 'leave alone');
});

test('rejects symlink and non-private lock directories', async (t) => {
  const dir = await privateDirectory(t);
  const link = `${dir}-link`;
  t.after(() => rm(link, { force: true }));
  await symlink(dir, link);
  await assert.rejects(acquireDesktopLock({ directory: link }), { code: 'DESKTOP_LOCK_DIR_UNSAFE' });
  await chmod(dir, 0o755);
  await assert.rejects(acquireDesktopLock({ directory: dir }), { code: 'DESKTOP_LOCK_DIR_UNSAFE' });
});
