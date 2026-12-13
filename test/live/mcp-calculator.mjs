import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Run explicitly on an unlocked Mac with Calculator closed.
const cli = fileURLToPath(new URL('../../src/cli.mjs', import.meta.url));
const client = spawn(process.execPath, [cli, 'mcp', ...process.argv.slice(2)], { stdio: ['pipe', 'pipe', 'inherit'] });
const closed = once(client, 'close');
const replies = new Map();
const app = 'com.apple.calculator';
let nextId = 0;
let launchedPid;

const lines = createInterface({ input: client.stdout });
lines.on('line', (line) => {
  try {
    const response = JSON.parse(line);
    replies.get(response.id)?.resolve(response);
  } catch {
    client.kill('SIGTERM');
  }
});
client.once('close', () => {
  for (const reply of replies.values()) reply.reject(new Error('MCP server closed'));
});

function notify(method, params) {
  client.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
}

async function request(method, params) {
  const id = ++nextId;
  const timeout = setTimeout(() => client.kill('SIGTERM'), 30_000);
  try {
    const response = await new Promise((resolve, reject) => {
      replies.set(id, { resolve, reject });
      client.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    assert.ok(!response.error, JSON.stringify(response.error));
    return response.result;
  } finally {
    clearTimeout(timeout);
    replies.delete(id);
  }
}

async function tool(name, args) {
  const result = await request('tools/call', { name: `desktop_${name}`, arguments: args });
  const envelope = JSON.parse(result.content[0].text);
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  return envelope.data;
}

function* elements(node) {
  yield node;
  for (const child of node.children ?? []) yield* elements(child);
}

async function snapshot() {
  const data = await tool('snapshot', { app, timeout_ms: 8000 });
  assert.notEqual(data.complete, false);
  return [...elements(data.tree)];
}

function displayedNumber(nodes) {
  const values = nodes.filter(node => node.role === 'statictext').map(node => (node.value ?? '').replace(/\p{Cf}/gu, ''));
  return values.find(value => /^\d+$/.test(value));
}

try {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'computer-use-live', version: '0.3.0' },
  });
  notify('notifications/initialized');
  const { tools } = await request('tools/list', {});
  const names = new Set(tools.map(tool => tool.name));
  for (const name of ['snapshot', 'click', 'press', 'drag', 'screenshot', 'list_windows']) assert.ok(names.has(`desktop_${name}`));
  const initial = await tool('list_apps', { app });
  assert.notEqual(initial.complete, false);
  assert.equal(initial.apps.length, 0, 'Close Calculator before running this live test');
  const launched = await tool('launch', { app, activate: true });
  launchedPid = launched.pid;
  assert.ok(launchedPid, 'Calculator launch did not identify a process');
  assert.equal(displayedNumber(await snapshot()), '0');
  for (const label of [/^7$/, /^(加|Add|Plus)$/i, /^5$/, /^(等于|Equals)$/i]) {
    const matches = (await snapshot()).filter(node => node.role === 'button' && label.test(node.name));
    assert.equal(matches.length, 1, `Expected one Calculator button for ${label}`);
    await tool('click', { ref_id: matches[0].ref_id });
  }
  assert.equal(displayedNumber(await snapshot()), '12');
  const finder = await tool('list_apps', { app: 'Finder' });
  assert.ok(finder.apps.some(item => item.bundle_id === 'com.apple.finder'));
  console.log(JSON.stringify({ server: init.serverInfo, toolCount: tools.length, calculator: '7 + 5 = 12', finder: 'detected' }));
} finally {
  try {
    if (launchedPid && client.exitCode === null && client.signalCode === null) {
      const current = await tool('list_apps', { app });
      if (current.complete !== false && current.apps.length === 1 && current.apps[0].pid === launchedPid) {
        await tool('close_app', { app });
      }
    }
  } finally {
    client.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  }
}
