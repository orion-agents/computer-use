import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runTask, TaskError, verifyRun } from '../src/core.mjs';
import { AgentDesktop } from '../src/driver.mjs';
import { getTask } from '../src/tasks/index.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const task = getTask('textedit-user-text');
const source = 'Synthetic text: "引号", café and 👋\n\nLast line\n';
const noLock = async () => ({ release: async () => {} });
const savingDriver = {
  check: async () => 'fake',
  async executeStep(name, context) {
    if (name === 'save_user_text') await writeFile(context.result, context.expected, { flag: 'wx' });
  },
};

async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'computer-use-input-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'original.txt');
  const workspace = path.join(root, 'run');
  await mkdir(workspace);
  return { root, input, workspace };
}

function run(paths, overrides = {}) {
  return runTask({ ...paths, task, driver: savingDriver, lockFactory: noLock, timeoutMs: 1000, ...overrides });
}

test('run preserves input bytes, redacts text, and verifies without the original', async (t) => {
  const paths = await setup(t);
  await writeFile(paths.input, source);
  const report = await run(paths);
  assert.equal(report.status, 'success');
  assert.equal(report.schema_version, 2);
  const snapshot = path.join(paths.workspace, 'input.txt');
  assert.deepEqual(await readFile(snapshot), Buffer.from(source));
  assert.deepEqual(await readFile(report.artifact_path), Buffer.from(source));
  assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
  const reportPath = path.join(paths.workspace, 'report.json');
  const before = await readFile(reportPath, 'utf8');
  assert.ok(!before.includes('Synthetic text'));
  assert.ok(!before.includes(paths.input));
  await writeFile(paths.input, 'original changed');
  const verified = spawnSync(process.execPath, [cli, 'verify', '--workspace', paths.workspace], { encoding: 'utf8' });
  assert.equal(verified.status, 0);
  assert.equal(JSON.parse(verified.stdout).verification.code, 'MATCH');
  assert.equal(await readFile(reportPath, 'utf8'), before);
});

test('verify rejects changed artifacts, changed or missing snapshots, and unsupported versions', async (t) => {
  const paths = await setup(t);
  await writeFile(paths.input, source);
  const report = await run(paths);
  assert.equal(report.status, 'success');
  const snapshot = path.join(paths.workspace, 'input.txt');
  await writeFile(report.artifact_path, source.trimEnd());
  assert.equal((await verifyRun(paths.workspace)).error_code, 'CONTENT_MISMATCH');
  await writeFile(snapshot, source.trimEnd());
  assert.equal((await verifyRun(paths.workspace)).error_code, 'INPUT_SNAPSHOT_MISMATCH');
  await rm(snapshot);
  assert.equal((await verifyRun(paths.workspace)).error_code, 'INPUT_SNAPSHOT_MISSING');
  await symlink(paths.input, snapshot);
  assert.equal((await verifyRun(paths.workspace)).error_code, 'INVALID_INPUT_SNAPSHOT');
  await rm(snapshot);
  await writeFile(snapshot, source);
  const reportPath = path.join(paths.workspace, 'report.json');
  for (const invalid of [
    { ...report, schema_version: 1 },
    { ...report, schema_version: 3 },
    { ...report, task: undefined },
    { ...report, task: { ...report.task, version: 2 } },
    { ...report, input_snapshot: { ...report.input_snapshot, version: 2 } },
    { ...report, input_snapshot: undefined },
    { ...report, artifact_path: paths.input },
  ]) {
    await writeFile(reportPath, JSON.stringify(invalid));
    assert.equal((await verifyRun(paths.workspace)).error_code, 'INVALID_REPORT');
  }
});

test('invalid input fails before acquiring the desktop or calling the driver', async (t) => {
  for (const [name, bytes, code] of [
    ['invalid UTF-8', Buffer.from([0xc3, 0x28]), 'INVALID_INPUT'],
    ['UTF-8 BOM', '\uFEFFhello', 'INPUT_UNSUPPORTED_BOM'],
    ['too large', Buffer.alloc(16 * 1024 + 1, 97), 'INPUT_TOO_LARGE'],
    ['NUL', 'x\0y', 'INVALID_INPUT'],
    ['CRLF', 'x\r\ny', 'INVALID_INPUT'],
    ['directory', null, 'INVALID_INPUT'],
    ['symlink', null, 'INVALID_INPUT'],
    ['missing', null, 'INPUT_MISSING'],
  ]) await t.test(name, async (sub) => {
    const paths = await setup(sub);
    if (bytes !== null) await writeFile(paths.input, bytes);
    if (name === 'directory') await mkdir(paths.input);
    if (name === 'symlink') {
      const target = path.join(paths.root, 'target.txt');
      await writeFile(target, source);
      await symlink(target, paths.input);
    }
    const lock = sub.mock.fn(noLock);
    const check = sub.mock.fn(savingDriver.check);
    const report = await run(paths, { lockFactory: lock, driver: { ...savingDriver, check } });
    assert.equal(report.error_code, code);
    assert.equal(report.error_category, 'invocation');
    assert.equal(lock.mock.callCount(), 0);
    assert.equal(check.mock.callCount(), 0);
  });
});

test('accepts the maximum size and refuses a workspace with an existing result', async (t) => {
  const paths = await setup(t);
  await writeFile(paths.input, Buffer.alloc(16 * 1024, 97));
  const report = await run(paths);
  assert.equal(report.status, 'success');
  assert.equal((await verifyRun(paths.workspace)).status, 'success');
  const before = await readFile(report.artifact_path);
  assert.equal((await run(paths)).error_code, 'WORKSPACE_NOT_EMPTY');
  assert.deepEqual(await readFile(report.artifact_path), before);
});

test('runner verification rejects an extra newline or a symlink output', async (t) => {
  for (const [name, expected] of [['new line', 'CONTENT_MISMATCH'], ['symlink', 'INVALID_RESULT']]) {
    await t.test(name, async (sub) => {
      const paths = await setup(sub);
      await writeFile(paths.input, 'exact text');
      const driver = {
        ...savingDriver,
        async executeStep(step, context) {
          if (step !== 'save_user_text') return;
          if (name === 'symlink') await symlink(paths.input, context.result);
          else await writeFile(context.result, 'exact text\n');
        },
      };
      const report = await run(paths, { driver });
      assert.equal(report.status, 'failure');
      assert.equal(report.error_code, expected);
    });
  }
});

test('CLI requires --input for the new task and rejects it for existing tasks', async (t) => {
  const paths = await setup(t);
  const runCli = options => spawnSync(process.execPath, [cli, '--workspace', paths.workspace, ...options], { encoding: 'utf8' });
  assert.equal(runCli(['--task', task.id]).status, 2);
  assert.equal(runCli(['--input', paths.input]).status, 2);
  assert.equal(runCli(['--task', 'textedit-type', '--input', paths.input]).status, 2);
  const missing = runCli(['--task', task.id, '--input', paths.input]);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).error_code, 'INPUT_MISSING');
});

test('new task reports permission, desktop, lock, timeout and cancellation failures', async (t) => {
  for (const [code, status] of [
    ['PERMISSION_DENIED', 'permission_denied'],
    ['DESKTOP_SESSION_UNAVAILABLE', 'failure'],
    ['DESKTOP_LOCK_HELD', 'failure'],
    ['TIMEOUT', 'timeout'],
    ['CANCELLED', 'cancelled'],
  ]) await t.test(code, async (sub) => {
    const paths = await setup(sub);
    await writeFile(paths.input, source);
    const controller = new AbortController();
    const overrides = { signal: controller.signal };
    const fail = async () => { throw new TaskError(code); };
    if (code === 'DESKTOP_LOCK_HELD') overrides.lockFactory = fail;
    else if (code === 'TIMEOUT' || code === 'CANCELLED') {
      overrides.timeoutMs = code === 'TIMEOUT' ? 30 : 1000;
      overrides.driver = {
        ...savingDriver,
        async executeStep(name, { signal }) {
          if (code === 'CANCELLED') controller.abort();
          await sleep(150, undefined, { signal });
        },
      };
    } else overrides.driver = { ...savingDriver, check: fail };
    const report = await run(paths, overrides);
    assert.equal(report.status, status);
    assert.equal(report.error_code, code);
    assert.equal((await verifyRun(paths.workspace)).error_code, 'PREVIOUS_RUN_FAILED');
  });
});

test('driver guards the bound document before delivering literal text', async (t) => {
  const paths = await setup(t);
  const result = path.join(paths.workspace, 'result.txt');
  await writeFile(result, '');
  const target = { id: 1, pid: 2, accessible: true };
  const badWindows = [{ ...target, id: 3 }];
  const driver = new AgentDesktop();
  const context = {
    result, targetWindow: target, targetField: '@snapshot:e1', boundResult: true,
    expected: '--synthetic "quotes"\n', signal: new AbortController().signal,
  };
  const guard = t.mock.method(driver, 'system', async () => {});
  const call = t.mock.method(driver, 'call', async ([action]) => action === 'list-windows' ? badWindows : undefined);
  await assert.rejects(driver.executeStep('type_user_text', context), { code: 'UNEXPECTED_TEXTEDIT_WINDOWS' });
  assert.equal(guard.mock.callCount(), 0);
  badWindows[0] = target;
  await driver.executeStep('type_user_text', context);
  assert.ok(!guard.mock.calls[0].arguments[3].includes(context.expected));
  assert.deepEqual(call.mock.calls.at(-1).arguments, [['type', '--stdin', context.targetField], context, context.expected]);
  context.expected = 'A'.repeat(10_001);
  await driver.executeStep('type_user_text', context);
  assert.deepEqual(guard.mock.calls.at(-1).arguments[1], ['-', result, 'insert-text', context.expected]);
  assert.ok(!guard.mock.calls.at(-1).arguments[3].includes(context.expected));
  assert.deepEqual(call.mock.calls.at(-1).arguments[0], ['list-windows', '--app', 'com.apple.TextEdit']);
});
