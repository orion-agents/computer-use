import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentDesktop } from '../src/driver.mjs';
import { TaskError } from '../src/core.mjs';

async function executable(t, text) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'desktop-driver-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const command = path.join(dir, 'driver');
  await writeFile(command, `#!/bin/sh\n${text}\n`);
  await chmod(command, 0o700);
  return command;
}

test('parses upstream envelopes without persisting GUI output', async t => {
  const command = await executable(t, `printf '{"ok":true,"data":{"value":"private"}}'`);
  const result = await new AgentDesktop(command).call(['status'], { signal: new AbortController().signal });
  assert.equal(result.value, 'private');
});

test('does not leak upstream error content into the reported error', async t => {
  const command = await executable(t, `printf '{"ok":false,"error":{"code":"SOME_ERROR","message":"secret"}}'; exit 1`);
  await assert.rejects(new AgentDesktop(command).call(['status'], { signal: new AbortController().signal }), e => {
    assert.equal(e.code, 'DRIVER_SOME_ERROR');
    assert.equal(e.message.includes('secret'), false);
    return true;
  });
});

test('aborts the child process on cancellation', async t => {
  const command = await executable(t, 'sleep 10');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new TaskError('CANCELLED')), 20);
  await assert.rejects(new AgentDesktop(command).call(['status'], { signal: controller.signal }), e => e.code === 'CANCELLED');
  clearTimeout(timer);
});

test('exposes only a safe structured retry flag from the upstream error', async t => {
  const command = await executable(t, `printf '{"ok":false,"error":{"code":"APP_NOT_FOUND","message":"private","disposition":{"retry":"safe"}}}'; exit 1`);
  await assert.rejects(new AgentDesktop(command).call(['list-windows'], { signal: new AbortController().signal }), e => {
    assert.equal(e.code, 'DRIVER_APP_NOT_FOUND');
    assert.equal(e.safeRetry, true);
    assert.equal(e.message.includes('private'), false);
    return true;
  });
});
