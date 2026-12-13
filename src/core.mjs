import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acquireDesktopLock } from './desktop-lock.mjs';
import { defaultTask, getTask } from './tasks/index.mjs';
import { TaskError } from './task-error.mjs';

export { TaskError };

// Compatibility helper bound to the default task's artifact rule. The engine
// and verifyRun take a task definition and call its checkFixture/verifyArtifact
// instead; tests and external callers may keep using this single-argument form.
export const verifyResult = (file) => defaultTask.verifyArtifact(file);

// Coarse failure taxonomy for cross-task comparison. Codes are mapped once,
// by exact match for engine-level codes and by prefix for driver-side codes.
const ERROR_CATEGORIES = [
  ['interruption', ['TIMEOUT', 'CANCELLED']],
  ['environment', ['PERMISSION_DENIED', 'UNSUPPORTED_PLATFORM', 'UNSUPPORTED_DRIVER_VERSION']],
  ['invocation', ['INVALID_WORKSPACE', 'WORKSPACE_NOT_EMPTY', 'INVALID_FIXTURE', 'INVALID_REPORT', 'REPORT_MISSING', 'REPORT_UNREADABLE', 'PREVIOUS_RUN_FAILED', 'DESKTOP_LOCK_HELD', 'DESKTOP_LOCK_RELEASE_FAILED', 'REPORT_WRITE_FAILED']],
  ['verification', ['CONTENT_MISMATCH', 'RESULT_MISSING', 'RESULT_UNREADABLE', 'INVALID_RESULT']],
];
const DESKTOP_CATEGORY = /^(DRIVER|CLIPBOARD|WINDOW|APP|TEXTEDIT|COPY|FIXTURE|SYSTEM|RESULT_NOT)_/;

export function errorCategory(code) {
  if (!code) return null;
  for (const [category, codes] of ERROR_CATEGORIES) {
    if (codes.includes(code)) return category;
  }
  if (/^(INPUT_SNAPSHOT_|INVALID_INPUT_SNAPSHOT$|RESULT_TOO_LARGE$)/.test(code) &&
      code !== 'INPUT_SNAPSHOT_WRITE_FAILED') return 'verification';
  if (/^(INPUT_|INVALID_INPUT$|OUTPUT_RESERVATION_FAILED$)/.test(code)) return 'invocation';
  if (code === 'DESKTOP_SESSION_UNAVAILABLE') return 'environment';
  if (DESKTOP_CATEGORY.test(code)) return 'desktop';
  return 'unknown';
}

// Verify the saved record and the current artifact independently. This is a
// read-only check of a recorded run, not proof of who produced the file. The
// task definition is resolved from the report's task identity; v0.1.1 reports
// carry none and are verified against the default task.
export async function verifyRun(workspace) {
  const output = {
    schema_version: 1,
    operation: 'verify',
    status: 'failure',
    task_id: null,
    verification: { ok: false, code: 'NOT_RUN' },
    error_code: null,
    error_category: null,
  };
  let handle;
  try {
    let root;
    try {
      const workspacePath = path.resolve(workspace);
      const info = await lstat(workspacePath);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error();
      root = await realpath(workspacePath);
    } catch {
      throw new TaskError('INVALID_WORKSPACE');
    }
    try {
      handle = await open(path.join(root, 'report.json'), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new TaskError('INVALID_REPORT');
    } catch (error) {
      if (error instanceof TaskError) throw error;
      throw new TaskError(error.code === 'ENOENT' ? 'REPORT_MISSING' : 'REPORT_UNREADABLE');
    }
    let report;
    try { report = JSON.parse(await handle.readFile('utf8')); }
    catch { throw new TaskError('INVALID_REPORT'); }
    const validStatus = ['success', 'failure', 'timeout', 'cancelled', 'permission_denied'];
    const validId = typeof report?.task_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(report.task_id);
    let task = defaultTask;
    if (report.task !== undefined) {
      const validTask = report.task && typeof report.task === 'object' && !Array.isArray(report.task) &&
        typeof report.task.id === 'string' && Number.isFinite(report.task.version);
      const resolved = validTask ? getTask(report.task.id) : null;
      if (!resolved || resolved.version !== report.task.version) throw new TaskError('INVALID_REPORT');
      task = resolved;
    }
    if (!report || typeof report !== 'object' || Array.isArray(report) ||
        report.schema_version !== (task.reportSchemaVersion ?? 1) ||
        !validId || !validStatus.includes(report.status) ||
        typeof report.verification?.ok !== 'boolean' || typeof report.verification?.code !== 'string' ||
        typeof report.artifact_path !== 'string' || report.artifact_path !== path.join(root, task.artifactName)) {
      throw new TaskError('INVALID_REPORT');
    }
    output.task_id = report.task_id;
    if (report.status !== 'success') throw new TaskError('PREVIOUS_RUN_FAILED');
    if (report.verification.ok !== true || report.verification.code !== 'MATCH' || report.error_code !== null) {
      throw new TaskError('INVALID_REPORT');
    }
    output.verification = await task.verifyArtifact(path.join(root, task.artifactName), report.input_snapshot);
    if (!output.verification.ok) throw new TaskError(output.verification.code);
    output.status = 'success';
  } catch (error) {
    output.error_code = error instanceof TaskError ? error.code : 'UNEXPECTED_ERROR';
    output.error_category = errorCategory(output.error_code);
  } finally {
    await handle?.close();
  }
  return output;
}

async function prepareWorkspace(workspace) {
  const workspacePath = path.resolve(workspace);
  const info = await lstat(workspacePath);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new TaskError('INVALID_WORKSPACE');
  const resolved = await realpath(workspacePath);
  if ((await readdir(resolved)).length !== 0) throw new TaskError('WORKSPACE_NOT_EMPTY');
  return resolved;
}

function statusFor(error) {
  if (error?.code === 'CANCELLED') return 'cancelled';
  if (error?.code === 'TIMEOUT') return 'timeout';
  if (error?.code === 'PERMISSION_DENIED') return 'permission_denied';
  return 'failure';
}

// driver.executeStep(name, context) operates the real application; no text is
// returned in reports. Injecting the driver is useful for testing orchestration.
// The task definition supplies the artifact name, the fixture and artifact
// content rules, and the desktop step sequence; the engine schedules them.
export async function runTask({ workspace, task = defaultTask, fixture, input, timeoutMs, driver, signal, lockFactory = acquireDesktopLock }) {
  const start = Date.now();
  const report = {
    schema_version: task.reportSchemaVersion ?? 1,
    task: { id: task.id, version: task.version },
    task_id: randomUUID(),
    status: 'running',
    started_at: new Date(start).toISOString(),
    ended_at: null,
    elapsed_ms: null,
    environment: { platform: process.platform, release: os.release(), arch: process.arch, driver_version: null },
    steps: [],
    verification: { ok: false, code: 'NOT_RUN' },
    artifact_path: null,
    error_code: null,
    error_category: null,
  };
  let root;
  let desktopLock;
  const controller = new AbortController();
  const cancel = () => controller.abort(new TaskError('CANCELLED'));
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new TaskError('TIMEOUT')), timeoutMs);
  timer.unref();
  const context = { fixture, signal: controller.signal, deadline: start + timeoutMs, expected: task.expectedContent };
  const checkAbort = () => { if (controller.signal.aborted) throw controller.signal.reason; };
  async function step(name, fn) {
    checkAbort();
    const item = { name, status: 'running', elapsed_ms: null };
    report.steps.push(item);
    const t = Date.now();
    try {
      await fn();
      checkAbort();
      item.status = 'success';
    } catch (error) {
      item.status = statusFor(error);
      throw error;
    } finally {
      item.elapsed_ms = Date.now() - t;
    }
  }
  try {
    root = await prepareWorkspace(workspace);
    context.workspace = root;
    context.result = path.join(root, task.artifactName);
    report.artifact_path = context.result;
    if (task.prepareInput) {
      await step('snapshot_input', async () => {
        const { text, snapshot } = await task.prepareInput(root, input);
        context.expected = text;
        context.checkDesktopSession = true;
        report.input_snapshot = snapshot;
      });
    }
    if (task.checkFixture) {
      await step('check_fixture', async () => {
        const check = await task.checkFixture(fixture);
        if (!check.ok) throw new TaskError('INVALID_FIXTURE');
      });
    }
    await step('acquire_desktop', async () => {
      desktopLock = await lockFactory();
    });
    await step('check_permissions', async () => {
      const version = await driver.check(context);
      report.environment.driver_version = version || null;
    });
    for (const name of task.steps) {
      await step(name, () => driver.executeStep(name, context));
    }
    await step('verify_result', async () => {
      report.verification = await task.verifyArtifact(context.result, report.input_snapshot);
      if (!report.verification.ok) throw new TaskError(report.verification.code);
    });
    report.status = 'success';
  } catch (error) {
    const e = controller.signal.aborted ? controller.signal.reason : error;
    report.status = statusFor(e);
    report.error_code = e?.code && /^[A-Z_]+$/.test(e.code) ? e.code : 'UNEXPECTED_ERROR';
    report.error_category = errorCategory(report.error_code);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    if (desktopLock) {
      try { await desktopLock.release(); }
      catch (error) {
        report.status = 'failure';
        report.error_code = error?.code && /^[A-Z_]+$/.test(error.code) ? error.code : 'DESKTOP_LOCK_RELEASE_FAILED';
        report.error_category = errorCategory(report.error_code);
      }
    }
    report.ended_at = new Date().toISOString();
    report.elapsed_ms = Date.now() - start;
    if (root) {
      try {
        await writeFile(path.join(root, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      } catch {
        report.status = 'failure';
        report.error_code = 'REPORT_WRITE_FAILED';
        report.error_category = errorCategory(report.error_code);
      }
    }
  }
  return report;
}
