import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** The lock protects a single user's shared desktop across workspaces. */
export class DesktopLockError extends Error {
  constructor(code, cause) {
    super(code, cause ? { cause } : undefined);
    this.name = 'DesktopLockError';
    this.code = code;
  }
}

export function defaultDesktopLockDirectory() {
  return path.join(os.homedir(), '.computer-use');
}

async function validateDirectory(directory) {
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 ||
        (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
      throw new DesktopLockError('DESKTOP_LOCK_DIR_UNSAFE');
    }
  } catch (error) {
    if (error instanceof DesktopLockError) throw error;
    throw new DesktopLockError('DESKTOP_LOCK_DIR_UNAVAILABLE', error);
  }
}

/**
 * Atomically claim the desktop. A pre-existing lock, including a stale or
 * malformed one, is never removed automatically. `directory` is injectable so
 * tests can isolate locks without touching a user's real cache.
 *
 * This protects cooperating processes under a private, user-owned directory;
 * it is not an OS desktop lock or a defense against a hostile same-user process.
 */
export async function acquireDesktopLock({ directory = defaultDesktopLockDirectory() } = {}) {
  await validateDirectory(directory);
  const lockPath = path.join(directory, 'desktop.lock');
  const token = randomUUID();
  let handle;
  try {
    handle = await open(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      (constants.O_NOFOLLOW || 0), 0o600);
  } catch (error) {
    if (error.code === 'EEXIST' || error.code === 'ELOOP') {
      throw new DesktopLockError('DESKTOP_LOCK_HELD');
    }
    throw new DesktopLockError('DESKTOP_LOCK_ACQUIRE_FAILED', error);
  }

  let ownedStat;
  try {
    ownedStat = await handle.stat();
    await handle.writeFile(`${JSON.stringify({ token, pid: process.pid })}\n`);
  } catch (error) {
    // A partial lock is intentionally retained; removing an unverified path
    // could remove a replacement created by another process.
    throw new DesktopLockError('DESKTOP_LOCK_WRITE_FAILED', error);
  } finally {
    await handle.close();
  }

  let released = false;
  return {
    path: lockPath,
    async release() {
      if (released) return;
      let reader;
      try {
        reader = await open(lockPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        const openStat = await reader.stat();
        if (!openStat.isFile() || openStat.dev !== ownedStat.dev || openStat.ino !== ownedStat.ino ||
            openStat.nlink !== 1 || openStat.size > 4096) {
          throw new DesktopLockError('DESKTOP_LOCK_OWNERSHIP_LOST');
        }
        let data;
        try { data = JSON.parse(await reader.readFile('utf8')); }
        catch { throw new DesktopLockError('DESKTOP_LOCK_OWNERSHIP_LOST'); }
        const pathStat = await lstat(lockPath);
        if (data?.token !== token || !pathStat.isFile() || pathStat.isSymbolicLink() ||
            pathStat.dev !== ownedStat.dev || pathStat.ino !== ownedStat.ino || pathStat.nlink !== 1) {
          throw new DesktopLockError('DESKTOP_LOCK_OWNERSHIP_LOST');
        }
        await unlink(lockPath);
        released = true;
      } catch (error) {
        if (error instanceof DesktopLockError) throw error;
        if (error.code === 'ENOENT' || error.code === 'ELOOP') {
          throw new DesktopLockError('DESKTOP_LOCK_OWNERSHIP_LOST', error);
        }
        throw new DesktopLockError('DESKTOP_LOCK_RELEASE_FAILED', error);
      } finally {
        await reader?.close();
      }
    },
  };
}
