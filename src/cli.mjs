#!/usr/bin/env node
import { runTask, verifyRun } from './core.mjs';
import { AgentDesktop } from './driver.mjs';
import { createRunDirectory } from './run-directory.mjs';
import { defaultTask, getTask } from './tasks/index.mjs';
import { desktopInvocation, launchDesktop } from './desktop.mjs';

function usage() {
  console.error('Usage: node src/cli.mjs mcp [--driver PATH] [-- UPSTREAM_FLAGS...]');
  console.error('       node src/cli.mjs desktop [--driver PATH] -- COMMAND [ARGS...]');
  console.error('       node src/cli.mjs --workspace EMPTY_DIRECTORY [--task ID] [--input FILE] [--timeout-ms MILLISECONDS] [--driver PATH]');
  console.error('       node src/cli.mjs --runs-dir EXISTING_DIRECTORY [--task ID] [--input FILE] [--timeout-ms MILLISECONDS] [--driver PATH]');
  console.error('       node src/cli.mjs verify --workspace DIRECTORY');
  console.error('Tasks: textedit-copy (default), textedit-type, textedit-user-text (requires --input)');
}
const args = process.argv.slice(2);
if (args[0] === 'mcp' || args[0] === 'desktop') {
  const invocation = desktopInvocation(args[0], args.slice(1));
  if (!invocation) {
    usage(); process.exit(2);
  }
  process.exitCode = await launchDesktop(invocation);
} else if (args[0] === 'verify') {
  if (args.length !== 3 || args[1] !== '--workspace' || !args[2] || args[2].startsWith('--')) {
    usage(); process.exit(2);
  }
  const report = await verifyRun(args[2]);
  console.log(JSON.stringify(report));
  process.exitCode = report.status === 'success' ? 0 : 1;
} else {
const opts = {};
for (let i = 0; i < args.length; i++) {
  if (!['--workspace', '--runs-dir', '--task', '--input', '--timeout-ms', '--driver'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--')) {
    usage(); process.exit(2);
  }
  if (opts[args[i]] !== undefined) { usage(); process.exit(2); }
  opts[args[i]] = args[++i];
}
const task = opts['--task'] ? getTask(opts['--task']) : defaultTask;
if (!task || Boolean(task.prepareInput) !== Boolean(opts['--input'])) { usage(); process.exit(2); }
const timeoutMs = Number(opts['--timeout-ms'] ?? 60000);
if (Boolean(opts['--workspace']) === Boolean(opts['--runs-dir']) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3600000) {
  usage(); process.exit(2);
}
let workspace = opts['--workspace'];
if (opts['--runs-dir']) {
  try { workspace = (await createRunDirectory(opts['--runs-dir'])).path; }
  catch (error) {
    console.log(JSON.stringify({ schema_version: 1, status: 'failure', error_code: error.code || 'RUN_DIRECTORY_CREATE_FAILED' }));
    process.exit(1);
  }
}
const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
const report = await runTask({
  workspace,
  task,
  fixture: task.fixturePath,
  input: opts['--input'],
  timeoutMs,
  driver: new AgentDesktop(opts['--driver']),
  signal: controller.signal,
});
console.log(JSON.stringify(report));
process.exitCode = report.status === 'success' ? 0 : report.status === 'cancelled' ? 130 : 1;
}
