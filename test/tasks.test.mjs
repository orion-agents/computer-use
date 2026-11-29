import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTask, verifyRun } from '../src/core.mjs';
import { defaultTask, getTask } from '../src/tasks/index.mjs';

const noLock = async () => ({ release: async () => {} });
const typeTask = getTask('textedit-type');

async function workspace(t, name) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'computer-use-tasks-'));
  const dir = name ? path.join(parent, name) : parent;
  if (name) await mkdir(dir);
  t.after(() => rm(parent, { recursive: true, force: true }));
  const { realpath } = await import('node:fs/promises');
  return realpath(dir);
}

const fakeTypeDriver = (content) => ({
  check: async () => 'fake',
  executeStep: async (name, ctx) => {
    if (name === 'save_typed_result') await writeFile(ctx.result, content ?? `${typeTask.expectedContent}\n`);
  },
});

test('typed task runs without a fixture check and verifies typed.txt', async (t) => {
  const dir = await workspace(t);
  const report = await runTask({ workspace: dir, task: typeTask, timeoutMs: 1000, driver: fakeTypeDriver(), lockFactory: noLock });
  assert.equal(report.status, 'success');
  assert.deepEqual(report.task, { id: 'textedit-type', version: 1 });
  assert.deepEqual(report.steps.map(s => s.name),
    ['acquire_desktop', 'check_permissions', 'open_target', 'type_content', 'save_typed_result', 'verify_result']);
  assert.equal(report.artifact_path, path.join(dir, 'typed.txt'));
  assert.equal(await readFile(path.join(dir, 'typed.txt'), 'utf8'), `${typeTask.expectedContent}\n`);
  const output = await verifyRun(dir);
  assert.equal(output.status, 'success');
  assert.equal(output.verification.code, 'MATCH');
});

test('typed task never reports success on wrong content', async (t) => {
  const dir = await workspace(t);
  const report = await runTask({ workspace: dir, task: typeTask, timeoutMs: 1000, driver: fakeTypeDriver('wrong'), lockFactory: noLock });
  assert.equal(report.status, 'failure');
  assert.equal(report.verification.ok, false);
});

test('both tasks coexist side by side without interference', async (t) => {
  const copyDir = await workspace(t, 'copy-run');
  const typeDir = await workspace(t, 'type-run');
  const copyReport = await runTask({
    workspace: copyDir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000,
    driver: { check: async () => 'fake', executeStep: async (n, ctx) => { if (n === 'save_result') await writeFile(ctx.result, `${defaultTask.expectedContent}\n`); } },
    lockFactory: noLock,
  });
  const typeReport = await runTask({ workspace: typeDir, task: typeTask, timeoutMs: 1000, driver: fakeTypeDriver(), lockFactory: noLock });
  assert.equal(copyReport.status, 'success');
  assert.equal(typeReport.status, 'success');
  assert.notEqual(copyReport.task_id, typeReport.task_id);
  assert.equal((await verifyRun(copyDir)).status, 'success');
  assert.equal((await verifyRun(typeDir)).status, 'success');
});
