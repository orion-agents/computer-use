import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRun } from '../src/core.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'computer-use-verify-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Resolve macOS /var -> /private/var just as runTask does.
  const { realpath } = await import('node:fs/promises');
  return realpath(dir);
}
function successReport(dir) {
  return {
    schema_version: 1,
    task_id: '0a9e869b-ce3d-417f-95f3-9a556a76ccc3',
    status: 'success',
    artifact_path: path.join(dir, 'result.txt'),
    verification: { ok: true, code: 'MATCH' },
    error_code: null,
  };
}
async function createRun(dir, report = successReport(dir)) {
  await writeFile(path.join(dir, 'report.json'), JSON.stringify(report));
  await writeFile(path.join(dir, 'result.txt'), 'Computer Use MVP\n');
}

test('CLI verifies report and actual file without modifying either', async (t) => {
  const dir = await setup(t);
  await createRun(dir);
  const beforeReport = await readFile(path.join(dir, 'report.json'));
  const beforeResult = await readFile(path.join(dir, 'result.txt'));
  const proc = spawnSync(process.execPath, [cli, 'verify', '--workspace', dir], { encoding: 'utf8' });
  assert.equal(proc.status, 0);
  const output = JSON.parse(proc.stdout);
  assert.equal(output.status, 'success');
  assert.equal(output.verification.code, 'MATCH');
  assert.deepEqual(await readFile(path.join(dir, 'report.json')), beforeReport);
  assert.deepEqual(await readFile(path.join(dir, 'result.txt')), beforeResult);
});

test('detects a modified or missing actual result despite previous success', async (t) => {
  const dir = await setup(t);
  await createRun(dir);
  await writeFile(path.join(dir, 'result.txt'), 'wrong');
  assert.equal((await verifyRun(dir)).error_code, 'CONTENT_MISMATCH');
  await rm(path.join(dir, 'result.txt'));
  assert.equal((await verifyRun(dir)).error_code, 'RESULT_MISSING');
});

test('distinguishes missing, malformed, and prior failed reports', async (t) => {
  const dir = await setup(t);
  assert.equal((await verifyRun(dir)).error_code, 'REPORT_MISSING');
  await writeFile(path.join(dir, 'report.json'), '{invalid');
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
  const report = successReport(dir);
  report.status = 'failure';
  report.verification = { ok: false, code: 'NOT_RUN' };
  report.error_code = 'TIMEOUT';
  await writeFile(path.join(dir, 'report.json'), JSON.stringify(report));
  assert.equal((await verifyRun(dir)).error_code, 'PREVIOUS_RUN_FAILED');
});

test('rejects paths outside workspace and malformed success claims', async (t) => {
  const dir = await setup(t);
  await createRun(dir, { ...successReport(dir), artifact_path: '/tmp/result.txt' });
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
  await writeFile(path.join(dir, 'report.json'), JSON.stringify({ ...successReport(dir), verification: { ok: false, code: 'MATCH' } }));
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
  await writeFile(path.join(dir, 'report.json'), JSON.stringify({ ...successReport(dir), schema_version: 2 }));
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
});

test('rejects symlinked report, artifact, and workspace', async (t) => {
  const dir = await setup(t);
  const outside = await setup(t);
  await createRun(outside);
  await symlink(path.join(outside, 'report.json'), path.join(dir, 'report.json'));
  assert.equal((await verifyRun(dir)).error_code, 'REPORT_UNREADABLE');
  await rm(path.join(dir, 'report.json'));
  await writeFile(path.join(dir, 'report.json'), JSON.stringify(successReport(dir)));
  await symlink(path.join(outside, 'result.txt'), path.join(dir, 'result.txt'));
  assert.equal((await verifyRun(dir)).error_code, 'RESULT_UNREADABLE');
  await symlink(dir, path.join(outside, 'workspace-link'));
  assert.equal((await verifyRun(path.join(outside, 'workspace-link'))).error_code, 'INVALID_WORKSPACE');
});

test('rejects a FIFO report or result without blocking', async (t) => {
  if (process.platform === 'win32') return t.skip('requires POSIX mkfifo');
  const dir = await setup(t);
  let proc = spawnSync('mkfifo', [path.join(dir, 'report.json')]);
  assert.equal(proc.status, 0);
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_REPORT');
  await rm(path.join(dir, 'report.json'));
  await writeFile(path.join(dir, 'report.json'), JSON.stringify(successReport(dir)));
  proc = spawnSync('mkfifo', [path.join(dir, 'result.txt')]);
  assert.equal(proc.status, 0);
  assert.equal((await verifyRun(dir)).error_code, 'INVALID_RESULT');
});

test('CLI uses nonzero exit codes for failure and invalid arguments', async (t) => {
  const dir = await setup(t);
  const missing = spawnSync(process.execPath, [cli, 'verify', '--workspace', dir], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).error_code, 'REPORT_MISSING');
  const invalid = spawnSync(process.execPath, [cli, 'verify', '--workspace', dir, '--driver', 'foo'], { encoding: 'utf8' });
  assert.equal(invalid.status, 2);
});
