import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { acquireDesktopLock } from './desktop-lock.mjs';

const bundledDriver = fileURLToPath(new URL('../.local/driver/node_modules/.bin/agent-desktop', import.meta.url));

export function desktopInvocation(mode, options) {
  const args = [...options];
  let driver = existsSync(bundledDriver) ? bundledDriver : 'agent-desktop';
  if (args[0] === '--driver') {
    args.shift();
    driver = args.shift();
    if (!driver || driver.startsWith('--')) return null;
  }
  if (args.length > 0 && args.shift() !== '--') return null;
  if (mode === 'desktop' && args.length === 0) return null;
  return { driver, args: mode === 'mcp' ? ['mcp', ...args] : args };
}

// Inherit all streams so upstream owns the CLI envelopes and MCP framing.
// The launcher reports its own errors on stderr only.
export async function launchDesktop({ driver, args }, { lockFactory = acquireDesktopLock } = {}) {
  const detached = process.platform !== 'win32';
  let child;
  let lock;
  let signal;
  let escalation;
  const stop = (name) => {
    try {
      if (!child?.pid) return;
      if (detached) process.kill(-child.pid, name);
      else child.kill(name);
    } catch {
      // The process group may have already exited.
    }
  };
  const onSignal = (name) => {
    if (signal) return;
    signal = name;
    stop(name);
    escalation = setTimeout(() => stop('SIGKILL'), 3000);
    escalation.unref();
  };
  const interrupted = () => signal === 'SIGINT' ? 130 : 143;
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  let exitCode = 1;
  try {
    lock = await lockFactory();
    if (signal) exitCode = interrupted();
    else {
      exitCode = await new Promise((resolve) => {
        let spawnFailed = false;
        child = spawn(driver, args, { stdio: 'inherit', detached, shell: false });
        child.on('error', () => { spawnFailed = true; });
        child.on('close', (code, childSignal) => {
          if (spawnFailed) console.error('computer-use: DRIVER_UNAVAILABLE');
          if (signal) resolve(interrupted());
          else if (childSignal === 'SIGINT') resolve(130);
          else if (childSignal === 'SIGTERM') resolve(143);
          else resolve(code ?? 1);
        });
      });
    }
  } catch (error) {
    console.error(`computer-use: ${typeof error?.code === 'string' ? error.code : 'DRIVER_UNAVAILABLE'}`);
  } finally {
    clearTimeout(escalation);
    // Cancel any helpers that survived a forwarded interrupt.
    if (signal) stop('SIGKILL');
    try { await lock?.release(); }
    catch (error) {
      console.error(`computer-use: ${error.code ?? 'DESKTOP_LOCK_RELEASE_FAILED'}`);
      exitCode = 1;
    }
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
  return exitCode;
}
