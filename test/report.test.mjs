import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTask, TaskError, verifyRun, errorCategory } from '../src/core.mjs';
import { defaultTask } from '../src/tasks/index.mjs';

const noLock = async () => ({ release: async () => {} });

async function workspace(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'computer-use-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Resolve macOS /var -> /private/var just as runTask and verifyRun do.
  const { realpath } = await import('node:fs/promises');
  return realpath(dir);
}

const fakeDriver = (content) => ({
  check: async () => 'fake',
  executeStep: async (name, ctx) => {
    if (name === 'save_result') await writeFile(ctx.result, content ?? `${defaultTask.expectedContent}\n`);
  },
});

test('reports carry the task definition identity and a null category on success', async (t) => {
  const dir = await workspace(t);
  const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000, driver: fakeDriver(), lockFactory: noLock });
  assert.deepEqual(report.task, { id: 'textedit-copy', version: 1 });
  assert.equal(report.error_category, null);
  assert.equal(report.status, 'success');
});

test('failures map error codes to a coarse category', async (t) => {
  const dir = await workspace(t);
  const report = await runTask({ workspace: dir, fixture: new URL('../fixtures/input.txt', import.meta.url), timeoutMs: 1000,
    driver: { check: async () => 'fake', executeStep: async (name) => { if (name === 'copy_to_new_document') throw new TaskError('DRIVER_FAILED'); } },
    lockFactory: noLock });
  assert.equal(report.error_code, 'DRIVER_FAILED');
  assert.equal(report.error_category, 'desktop');
  assert.equal(errorCategory('CONTENT_MISMATCH'), 'verification');
  assert.equal(errorCategory('TIMEOUT'), 'interruption');
  assert.equal(errorCategory('CANCELLED'), 'interruption');
  assert.equal(errorCategory('WORKSPACE_NOT_EMPTY'), 'invocation');
  assert.equal(errorCategory('PERMISSION_DENIED'), 'environment');
  assert.equal(errorCategory('TEXTEDIT_ALREADY_RUNNING'), 'desktop');
  assert.equal(errorCategory('SOMETHING_ELSE'), 'unknown');
  assert.equal(errorCategory(null), null);
});

test('verifyRun resolves the task definition recorded in the report', async (t) => {
  const dir = await workspace(t);
  await writeFile(path.join(dir, 'result.txt'), `${defaultTask.expectedContent}\n`);
  const run = {
    schema_version: 1,
    task_id: '0a9e869b-ce3d-417f-95f3-9a556a76ccc3',
    status: 'success',
    artifact_path: path.join(dir, 'result.txt'),
    verification: { ok: true, code: 'MATCH' },
    error_code: null,
  };
  await writeFile(path.join(dir, 'report.json'), JSON.stringify({ ...run, task: { id: 'textedit-copy', version: 1 } }));
  const output = await verifyRun(dir);
  assert.equal(output.status, 'success');
  assert.equal(output.error_category, null);
  await writeFile(path.join(dir, 'report.json'), JSON.stringify({ ...run, task: { id: 'textedit-copy', version: 99 } }));
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
  await writeFile(path.join(dir, 'report.json'), JSON.stringify({ ...run, task: { id: 'nope', version: 1 } }));
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
  await writeFile(path.join(dir, 'report.json'), JSON.stringify({ ...run, task: 'textedit-copy' }));
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
});
