import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, symlink, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTask as runTaskWithLock, TaskError, verifyResult } from '../src/core.mjs';
import { acquireDesktopLock } from '../src/desktop-lock.mjs';

const runTask = options => runTaskWithLock({ ...options, lockFactory: async () => ({ release: async () => {} }) });

async function workspace(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'computer-use-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const fakeDriver = (options = {}) => ({
  check: async () => { if (options.checkError) throw new TaskError(options.checkError); return 'fake'; },
  executeStep: async (name, ctx) => {
    if (name === options.fail) throw new TaskError('DRIVER_FAILED');
    if (name === 'save_result' && !options.missing) await writeFile(ctx.result, options.content ?? 'Computer Use MVP\n');
  },
});

test('checks the actual result and writes a redacted report', async (t) => {
  const dir = await workspace(t);
  const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000, driver: fakeDriver() });
  assert.equal(report.status, 'success');
  assert.equal(report.verification.code, 'MATCH');
  const saved = JSON.parse(await readFile(path.join(dir, 'report.json')));
  assert.equal(saved.status, 'success');
  assert.equal(JSON.stringify(saved).includes('Computer Use MVP'), false);
  assert.equal((await verifyResult(path.join(dir, 'result.txt'))).ok, true);
  await writeFile(path.join(dir, 'result.txt'), 'modified');
  assert.equal((await verifyResult(path.join(dir, 'result.txt'))).code, 'CONTENT_MISMATCH');
});

test('never reports success when the result is missing or incorrect', async (t) => {
  for (const opts of [{ missing: true }, { content: 'wrong' }]) {
    const dir = await workspace(t);
    const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000, driver: fakeDriver(opts) });
    assert.equal(report.status, 'failure');
    assert.equal(report.verification.ok, false);
  }
});

test('permissions failure is visible and no desktop step follows', async (t) => {
  const dir = await workspace(t);
  const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000, driver: fakeDriver({ checkError: 'PERMISSION_DENIED' }) });
  assert.equal(report.status, 'permission_denied');
  assert.deepEqual(report.steps.map((s) => s.name), ['check_fixture', 'acquire_desktop', 'check_permissions']);
});

test('existing workspace files are never reused or overwritten', async (t) => {
  const dir = await workspace(t);
  await writeFile(path.join(dir, 'result.txt'), 'untouched');
  const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000, driver: fakeDriver() });
  assert.equal(report.status, 'failure');
  assert.equal(report.error_code, 'WORKSPACE_NOT_EMPTY');
  assert.equal(await readFile(path.join(dir, 'result.txt'), 'utf8'), 'untouched');
});

test('rejects symlink result files', async (t) => {
  const dir = await workspace(t);
  const target = path.join(dir, 'target');
  await writeFile(target, 'Computer Use MVP');
  await symlink(target, path.join(dir, 'result.txt'));
  assert.equal((await verifyResult(path.join(dir, 'result.txt'))).ok, false);
});

test('timeout and cancellation never report success', async (t) => {
  for (const kind of ['timeout', 'cancelled']) {
    const dir = await workspace(t);
    const abort = new AbortController();
    const driver = { check: async (ctx) => new Promise((_, reject) => {
      if (ctx.signal.aborted) return reject(ctx.signal.reason);
      ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
    }) };
    const cancelTimer = kind === 'cancelled' ? setTimeout(() => abort.abort(), 10) : null;
    const keepAlive = setTimeout(() => {}, 100);
    const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 30, driver, signal: abort.signal });
    clearTimeout(keepAlive);
    if (cancelTimer) clearTimeout(cancelTimer);
    assert.equal(report.status, kind);
  }
});

test('rejects an unexpected fixture before calling desktop tools', async (t) => {
  const dir = await workspace(t);
  const fixtureDir = await workspace(t);
  const fixture = path.join(fixtureDir, 'input.txt');
  await writeFile(fixture, 'unexpected');
  let called = false;
  const report = await runTask({ workspace: dir, fixture, timeoutMs: 1000, driver: { check: async () => { called = true; } } });
  assert.equal(report.error_code, 'INVALID_FIXTURE');
  assert.equal(called, false);
});

test('failed desktop action does not produce a success report', async (t) => {
  const dir = await workspace(t);
  const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000, driver: fakeDriver({ fail: 'copy_to_new_document' }) });
  assert.equal(report.status, 'failure');
  assert.equal(report.error_code, 'DRIVER_FAILED');
  assert.equal(report.verification.code, 'NOT_RUN');
});

test('desktop lock blocks another run and is released after cancellation', async (t) => {
  const lockDir = await workspace(t);
  const firstDir = await workspace(t);
  const secondDir = await workspace(t);
  const lockFactory = () => acquireDesktopLock({ directory: lockDir });
  const held = await lockFactory();
  let touched = false;
  const blocked = await runTaskWithLock({ workspace: secondDir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000,
    driver: { check: async () => { touched = true; } }, lockFactory });
  assert.equal(blocked.error_code, 'DESKTOP_LOCK_HELD');
  assert.equal(touched, false);
  await held.release();
  const controller = new AbortController();
  const driver = { check: async (ctx) => new Promise((_, reject) => {
    ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
    controller.abort();
  }) };
  const cancelled = await runTaskWithLock({ workspace: firstDir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000, driver, signal: controller.signal, lockFactory });
  assert.equal(cancelled.status, 'cancelled');
  const next = await lockFactory();
  await next.release();
});
