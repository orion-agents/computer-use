import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { lstat, open, realpath } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { TaskError } from './task-error.mjs';

const runCommand = promisify(execFile);
const TYPE_STDIN_MAX_BYTES = 10_000;

async function requireDesktopSession(signal) {
  try {
    const { stdout } = await runCommand('/usr/sbin/ioreg', ['-n', 'Root', '-d1'], { signal, maxBuffer: 1024 * 1024 });
    if (/"IOConsoleLocked"\s*=\s*Yes/.test(stdout) || !/"kCGSSessionOnConsoleKey"\s*=\s*Yes/.test(stdout)) {
      throw new TaskError('DESKTOP_SESSION_UNAVAILABLE');
    }
  } catch {
    if (signal.aborted) throw signal.reason;
    throw new TaskError('DESKTOP_SESSION_UNAVAILABLE');
  }
}

const guardTextDocument = `on run argv
set targetPath to item 1 of argv
set actionName to item 2 of argv
if application id "com.apple.TextEdit" is not running then error "TextEdit is not running"
tell application id "com.apple.TextEdit"
  if (count of documents) is not 1 then error "unexpected document count"
  set targetDoc to front document
  if path of targetDoc is not targetPath then error "unexpected target document"
  if actionName is "check-empty" or actionName is "insert-text" then
    if (text of targetDoc as text) is not "" then error "target document is not empty"
    if actionName is "insert-text" then
      set text of targetDoc to item 3 of argv
    end if
  else
    save targetDoc
    if path of targetDoc is not targetPath then error "unexpected saved path"
  end if
end tell
end run`;

// A child process is isolated in a process group so cancellation also stops the
// upstream Node launcher and its native child. Raw GUI output is never logged.
export class AgentDesktop {
  constructor(command = 'agent-desktop') {
    this.command = command;
  }

  async call(args, context, stdin = null) {
    if (context.signal.aborted) throw context.signal.reason;
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      let stdout = '';
      let overflow = false;
      let spawnError = false;
      const abort = () => {
        try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
      };
      context.signal.addEventListener('abort', abort, { once: true });
      child.on('error', () => { spawnError = true; });
      child.stdout.on('data', chunk => {
        if (stdout.length + chunk.length > 1024 * 1024) { overflow = true; abort(); }
        else stdout += chunk;
      });
      child.stderr.resume();
      child.on('close', code => {
        context.signal.removeEventListener('abort', abort);
        if (context.signal.aborted) return reject(context.signal.reason);
        if (spawnError) return reject(new TaskError('DRIVER_UNAVAILABLE'));
        if (overflow) return reject(new TaskError('DRIVER_OUTPUT_TOO_LARGE'));
        let result;
        try { result = JSON.parse(stdout); } catch { return reject(new TaskError('DRIVER_INVALID_RESPONSE')); }
        if (code !== 0 || result.ok !== true) {
          const upstreamCode = result.error?.code;
          const safeCode = typeof upstreamCode === 'string' && /^[A-Z_]{1,50}$/.test(upstreamCode) ? upstreamCode : 'UNKNOWN';
          const failure = new TaskError(safeCode === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : `DRIVER_${safeCode}`);
          failure.safeRetry = result.error?.disposition?.retry === 'safe';
          return reject(failure);
        }
        resolve(result.data);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(stdin ?? undefined);
    });
  }

  async check(context) {
    if (process.platform !== 'darwin') throw new TaskError('UNSUPPORTED_PLATFORM');
    if (context.checkDesktopSession) await requireDesktopSession(context.signal);
    const version = await this.call(['version'], context);
    if (version?.version !== '1.3.1') throw new TaskError('UNSUPPORTED_DRIVER_VERSION');
    const permissions = await this.call(['permissions'], context);
    if (permissions?.accessibility?.state !== 'granted') throw new TaskError('PERMISSION_DENIED');
    return version.version;
  }

  async system(command, args, context, input = null) {
    if (context.signal.aborted) throw context.signal.reason;
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'] });
      const abort = () => child.kill('SIGKILL');
      context.signal.addEventListener('abort', abort, { once: true });
      child.on('error', () => reject(new TaskError('SYSTEM_COMMAND_FAILED')));
      child.on('close', code => {
        context.signal.removeEventListener('abort', abort);
        if (context.signal.aborted) reject(context.signal.reason);
        else if (code !== 0) reject(new TaskError('SYSTEM_COMMAND_FAILED'));
        else resolve();
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input ?? undefined);
    });
  }

  async clipboardMatches(context) {
    if (context.signal.aborted) throw context.signal.reason;
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/pbpaste', [], { stdio: ['ignore', 'pipe', 'ignore'] });
      let content = '';
      let oversized = false;
      const abort = () => child.kill('SIGKILL');
      context.signal.addEventListener('abort', abort, { once: true });
      child.on('error', () => reject(new TaskError('CLIPBOARD_READ_FAILED')));
      child.stdout.on('data', chunk => {
        if (content.length + chunk.length > 4096) { oversized = true; child.kill('SIGKILL'); }
        else content += chunk.toString('utf8');
      });
      child.on('close', code => {
        context.signal.removeEventListener('abort', abort);
        if (context.signal.aborted) reject(context.signal.reason);
        else if (oversized) resolve(false);
        else if (code !== 0) reject(new TaskError('CLIPBOARD_READ_FAILED'));
        else resolve(content === context.expected || content === `${context.expected}\n`);
      });
    });
  }

  async executeStep(name, context) {
    const app = 'com.apple.TextEdit';
    const windows = async () => {
      const data = await this.call(['list-windows', '--app', app], context);
      if (!Array.isArray(data)) throw new TaskError('WINDOW_INVENTORY_INVALID');
      return data;
    };
    const waitWindow = async (predicate) => {
      while (true) {
        if (context.signal.aborted) throw context.signal.reason;
        let inventory;
        try { inventory = await windows(); }
        catch (error) {
          // These are read-only observations while a just-launched app settles.
          if (!error.safeRetry || !['DRIVER_APP_NOT_FOUND', 'DRIVER_WINDOW_NOT_FOUND', 'DRIVER_TIMEOUT'].includes(error.code)) throw error;
          try { await sleep(250, undefined, { signal: context.signal }); }
          catch { throw context.signal.reason; }
          continue;
        }
        const found = inventory.filter(predicate);
        if (found.length > 1) throw new TaskError('AMBIGUOUS_WINDOW');
        if (found.length === 1) return found[0];
        try { await sleep(250, undefined, { signal: context.signal }); }
        catch { throw context.signal.reason; }
      }
    };
    const press = (window, key) => this.call(['press', key, '--app', app, '--window-id', window.id], context);
    const findField = (node) => {
      if (!node || typeof node !== 'object') return null;
      if (node.role === 'textfield' && node.ref_id) return node;
      for (const child of node.children ?? []) {
        const found = findField(child);
        if (found) return found;
      }
      return null;
    };
    if (name === 'open_fixture') {
      // Do not send shortcuts to a previously running user instance.
      const data = await this.call(['list-apps', '--app', 'TextEdit'], context);
      if (!Array.isArray(data?.apps) || data.complete === false) throw new TaskError('APP_INVENTORY_INVALID');
      if (data.apps.length) throw new TaskError('TEXTEDIT_ALREADY_RUNNING');
      await this.system('/usr/bin/open', ['-n', '-a', 'TextEdit', '--args', '-ApplePersistenceIgnoreState', 'YES'], context);
      await this.system('/usr/bin/open', ['-a', 'TextEdit', context.fixture], context);
      context.sourceWindow = await waitWindow(w => w.accessible && w.title === path.basename(context.fixture));
      const initial = (await windows()).filter(w => w.accessible);
      if (initial.length !== 1 || initial[0].id !== context.sourceWindow.id) {
        throw new TaskError('UNEXPECTED_TEXTEDIT_WINDOWS');
      }
      const snap = await this.call(['snapshot', '--app', app, '--window-id', context.sourceWindow.id], context);
      if (!JSON.stringify(snap).includes(context.expected)) throw new TaskError('FIXTURE_NOT_VISIBLE');
      return;
    }
    if (name === 'copy_to_new_document') {
      const before = new Set((await windows()).map(w => w.id));
      if (!before.has(context.sourceWindow.id)) throw new TaskError('FIXTURE_WINDOW_LOST');
      // Sentinel prevents an old clipboard value from masquerading as a copy.
      await this.system('/usr/bin/pbcopy', [], context, `computer-use-${randomUUID()}`);
      await this.call(['focus-window', '--app', app, '--window-id', context.sourceWindow.id], context);
      await press(context.sourceWindow, 'cmd+a');
      await press(context.sourceWindow, 'cmd+c');
      const copyDeadline = Math.min(context.deadline, Date.now() + 3000);
      let copied = false;
      while (Date.now() < copyDeadline) {
        if (await this.clipboardMatches(context)) { copied = true; break; }
        try { await sleep(150, undefined, { signal: context.signal }); }
        catch { throw context.signal.reason; }
      }
      if (!copied) throw new TaskError('COPY_NOT_CONFIRMED');
      // Reserve an empty output file exclusively before opening it in the app;
      // untitled TextEdit documents can auto-save to iCloud immediately.
      const reserved = await open(context.result, 'wx', 0o600);
      await reserved.close();
      context.boundResult = true;
      await this.system('/usr/bin/open', ['-a', 'TextEdit', context.result], context);
      context.newWindow = await waitWindow(w => w.accessible && w.pid === context.sourceWindow.pid && !before.has(w.id) && w.title === 'result.txt');
      const current = (await windows()).filter(w => w.accessible);
      if (current.length !== 2 || !current.some(w => w.id === context.sourceWindow.id) || !current.some(w => w.id === context.newWindow.id)) {
        throw new TaskError('UNEXPECTED_TEXTEDIT_WINDOWS');
      }
      await this.call(['focus-window', '--app', app, '--window-id', context.newWindow.id], context);
      const snapshot = await this.call(['snapshot', '--app', app, '--window-id', context.newWindow.id], context);
      if (!snapshot?.tree || snapshot.complete === false) throw new TaskError('INCOMPLETE_SNAPSHOT');
      const roles = [];
      const walk = node => { if (!node || typeof node !== 'object') return; if (node.role) roles.push(node.role); for (const child of node.children ?? []) walk(child); };
      walk(snapshot.tree);
      if (!roles.includes('textfield')) throw new TaskError('TEXT_FIELD_NOT_FOUND');
      const sourcePath = await realpath(context.fixture);
      const bindScript = `on run argv
set resultPath to item 1 of argv
set sourcePath to item 2 of argv
tell application id "com.apple.TextEdit"
  if (count of documents) is not 2 then error "unexpected document count"
  set targetDoc to front document
  if path of targetDoc is not resultPath then error "unexpected target document"
  if path of document 2 is not sourcePath then error "unexpected source document"
  if (text of targetDoc as text) is not "" then error "new document is not empty"
end tell
end run`;
      await this.system('/usr/bin/osascript', ['-', context.result, sourcePath], context, bindScript);
      await this.call(['focus-window', '--app', app, '--window-id', context.newWindow.id], context);
      await press(context.newWindow, 'cmd+v');
      const pasteDeadline = Math.min(context.deadline, Date.now() + 3000);
      let visible = false;
      while (Date.now() < pasteDeadline) {
        const snap = await this.call(['snapshot', '--app', app, '--window-id', context.newWindow.id], context);
        if (JSON.stringify(snap).includes(context.expected)) { visible = true; break; }
        try { await sleep(150, undefined, { signal: context.signal }); }
        catch { throw context.signal.reason; }
      }
      if (!visible) throw new TaskError('COPY_NOT_VISIBLE');
      return;
    }
    if (name === 'open_target') {
      // Do not send text into a previously running user instance.
      const data = await this.call(['list-apps', '--app', 'TextEdit'], context);
      if (!Array.isArray(data?.apps) || data.complete === false) throw new TaskError('APP_INVENTORY_INVALID');
      if (data.apps.length) throw new TaskError('TEXTEDIT_ALREADY_RUNNING');
      // Reserve the empty output file exclusively before opening it in the
      // app; untitled documents can auto-save to iCloud immediately.
      try {
        const reserved = await open(context.result, 'wx', 0o600);
        await reserved.close();
      } catch {
        throw new TaskError('OUTPUT_RESERVATION_FAILED');
      }
      context.boundResult = true;
      await this.system('/usr/bin/open', ['-n', '-a', 'TextEdit', '--args', '-ApplePersistenceIgnoreState', 'YES'], context);
      await this.system('/usr/bin/open', ['-a', 'TextEdit', context.result], context);
      context.targetWindow = await waitWindow(w => w.accessible && w.title === path.basename(context.result));
      const current = (await windows()).filter(w => w.accessible);
      if (current.length !== 1 || current[0].id !== context.targetWindow.id) {
        throw new TaskError('UNEXPECTED_TEXTEDIT_WINDOWS');
      }
      const snap = await this.call(['snapshot', '--app', app, '--window-id', context.targetWindow.id], context);
      if (!snap?.tree || snap.complete === false) throw new TaskError('INCOMPLETE_SNAPSHOT');
      const field = findField(snap.tree);
      if (!field) throw new TaskError('TEXT_FIELD_NOT_FOUND');
      context.targetField = field.ref_id;
      return;
    }
    if (name === 'type_user_text' || name === 'save_user_text') {
      if (!context.boundResult || !context.targetField) throw new TaskError('RESULT_NOT_BOUND');
      const current = (await windows()).filter(w => w.accessible);
      const target = context.targetWindow;
      if (current.length !== 1 || current[0].id !== target.id || current[0].pid !== target.pid) {
        throw new TaskError('UNEXPECTED_TEXTEDIT_WINDOWS');
      }
      const info = await lstat(context.result).catch(() => null);
      if (!info?.isFile()) throw new TaskError('INVALID_RESULT');
      const scriptArgs = ['-', context.result];
      if (name === 'save_user_text') {
        await this.system('/usr/bin/osascript', [...scriptArgs, 'save'], context, guardTextDocument);
        return;
      }
      // The native driver rejects inputs beyond its limit. Pass that text to
      // TextEdit scripting as a data argument.
      if (Buffer.byteLength(context.expected) > TYPE_STDIN_MAX_BYTES) {
        await this.system('/usr/bin/osascript', [...scriptArgs, 'insert-text', context.expected], context, guardTextDocument);
        return;
      }
      await this.system('/usr/bin/osascript', [...scriptArgs, 'check-empty'], context, guardTextDocument);
      if (context.expected.length > 0) await this.call(['type', '--stdin', context.targetField], context, context.expected);
      return;
    }
    if (name === 'type_content') {
      if (!context.boundResult || !context.targetField) throw new TaskError('RESULT_NOT_BOUND');
      const current = (await windows()).filter(w => w.accessible);
      if (current.length !== 1 || current[0].id !== context.targetWindow.id) {
        throw new TaskError('UNEXPECTED_TEXTEDIT_WINDOWS');
      }
      await this.call(['focus-window', '--app', app, '--window-id', context.targetWindow.id], context);
      await this.call(['type', context.targetField, context.expected], context);
      const snap = await this.call(['snapshot', '--app', app, '--window-id', context.targetWindow.id], context);
      if (!JSON.stringify(snap).includes(context.expected)) throw new TaskError('TYPED_CONTENT_NOT_VISIBLE');
      return;
    }
    if (name === 'save_typed_result') {
      const current = (await windows()).filter(w => w.accessible);
      if (current.length !== 1 || current[0].id !== context.targetWindow.id) {
        throw new TaskError('UNEXPECTED_TEXTEDIT_WINDOWS');
      }
      if (!context.boundResult) throw new TaskError('RESULT_NOT_BOUND');
      const info = await lstat(context.result);
      if (!info.isFile() || info.isSymbolicLink()) throw new TaskError('INVALID_RESULT');
      await this.call(['focus-window', '--app', app, '--window-id', context.targetWindow.id], context);
      // The expected content is a fixed ASCII line from our own task
      // definitions, not user input, so embedding it in the script is safe.
      const expected = context.expected;
      const script = `on run argv
set resultPath to item 1 of argv
tell application id "com.apple.TextEdit"
  if (count of documents) is not 1 then error "unexpected document count"
  set targetDoc to front document
  if path of targetDoc is not resultPath then error "unexpected target document"
  set currentText to text of targetDoc as text
  if currentText is not "${expected}" and currentText is not "${expected}" & linefeed then error "unexpected content"
  save targetDoc
  if path of targetDoc is not resultPath then error "unexpected saved path"
end tell
end run`;
      await this.system('/usr/bin/osascript', ['-', context.result], context, script);
      return;
    }
    if (name === 'save_result') {
      const current = (await windows()).filter(w => w.accessible);
      if (current.length !== 2 || !current.some(w => w.id === context.sourceWindow.id) || !current.some(w => w.id === context.newWindow.id)) {
        throw new TaskError('UNEXPECTED_TEXTEDIT_WINDOWS');
      }
      if (!context.boundResult) throw new TaskError('RESULT_NOT_BOUND');
      const info = await lstat(context.result);
      if (!info.isFile() || info.isSymbolicLink()) throw new TaskError('INVALID_RESULT');
      await this.call(['focus-window', '--app', app, '--window-id', context.newWindow.id], context);
      const sourcePath = await realpath(context.fixture);
      const script = `on run argv
set resultPath to item 1 of argv
set sourcePath to item 2 of argv
tell application id "com.apple.TextEdit"
  if (count of documents) is not 2 then error "unexpected document count"
  set targetDoc to front document
  if path of targetDoc is not resultPath then error "unexpected target document"
  if path of document 2 is not sourcePath then error "unexpected source document"
  set currentText to text of targetDoc as text
  if currentText is not "${context.expected}" and currentText is not "${context.expected}" & linefeed then error "unexpected content"
  save targetDoc
  if path of targetDoc is not resultPath then error "unexpected saved path"
end tell
end run`;
      await this.system('/usr/bin/osascript', ['-', context.result, sourcePath], context, script);
      return;
    }
    throw new TaskError('DESKTOP_WORKFLOW_UNVERIFIED');
  }
}
