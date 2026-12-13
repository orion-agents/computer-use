import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { desktopInvocation } from '../src/desktop.mjs';

const launcher = new URL('../src/desktop.mjs', import.meta.url).href;
const lock = new URL('../src/desktop-lock.mjs', import.meta.url).href;
const worker = `
import { launchDesktop } from ${JSON.stringify(launcher)};
import { acquireDesktopLock } from ${JSON.stringify(lock)};
const [directory, driver, ...args] = process.argv.slice(1);
process.exitCode = await launchDesktop({ driver, args }, { lockFactory: () => acquireDesktopLock({ directory }) });`;

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'computer-use-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = path.join(root, 'fake-driver');
  await writeFile(driver, `#!/usr/bin/env node
const { createInterface } = require('node:readline');
const args = process.argv.slice(2);
if (args[0] === 'mcp') {
  createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line);
    console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { args, method: request.method } }));
  });
} else {
  console.log(JSON.stringify(args));
  process.exitCode = 17;
}
`, { mode: 0o700 });
  return { root, driver };
}

function start(t, { root, driver }, args) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', worker, path.join(root, 'lock'), driver, ...args]);
  const done = once(child, 'close');
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await done;
  });
  return { child, done, out: () => out, err: () => err };
}

test('entry parser forwards upstream arguments without interpreting them', () => {
  assert.deepEqual(desktopInvocation('desktop', ['--driver', '/custom driver', '--', 'type', '@ref', 'a; b']),
    { driver: '/custom driver', args: ['type', '@ref', 'a; b'] });
  assert.deepEqual(desktopInvocation('mcp', ['--driver', '/custom driver', '--', '--headed']),
    { driver: '/custom driver', args: ['mcp', '--headed'] });
  assert.equal(desktopInvocation('desktop', []), null);
  assert.equal(desktopInvocation('mcp', ['--driver']), null);
  assert.equal(desktopInvocation('mcp', ['--headed']), null);
});

test('CLI forwarding preserves arguments and failure exit codes', { timeout: 7000, skip: process.platform === 'win32' }, async (t) => {
  const paths = await fixture(t);
  const args = ['type', '@ref', 'line one\nline two $(ignored)'];
  const execution = start(t, paths, args);
  execution.child.stdin.end();
  assert.deepEqual(await execution.done, [17, null]);
  assert.deepEqual(JSON.parse(execution.out()), args);
  assert.equal(execution.err(), '');
});

test('MCP forwarding preserves protocol output and releases the lock on EOF and interruption', {
  timeout: 10000, skip: process.platform === 'win32',
}, async (t) => {
  const paths = await fixture(t);
  const connect = async () => {
    const server = start(t, paths, ['mcp', '--headed']);
    const lines = createInterface({ input: server.child.stdout });
    const reply = once(lines, 'line');
    server.child.stdin.write('{"jsonrpc":"2.0","id":12,"method":"tools/list"}\n');
    assert.deepEqual(JSON.parse((await reply)[0]), {
      jsonrpc: '2.0', id: 12, result: { args: ['mcp', '--headed'], method: 'tools/list' },
    });
    return server;
  };
  const first = await connect();
  const competing = start(t, paths, ['snapshot']);
  competing.child.stdin.end();
  assert.deepEqual(await competing.done, [1, null]);
  assert.equal(competing.out(), '');
  assert.match(competing.err(), /DESKTOP_LOCK_HELD/);
  first.child.stdin.end();
  assert.deepEqual(await first.done, [0, null]);
  assert.equal(first.err(), '');

  const second = await connect();
  second.child.kill('SIGINT');
  assert.deepEqual(await second.done, [130, null]);
  const next = start(t, paths, ['version']);
  next.child.stdin.end();
  assert.deepEqual(await next.done, [17, null]);
});
