import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { TaskError } from './task-error.mjs';

export async function readBoundedFile(file, maxBytes, kind) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) throw new TaskError(`INVALID_${kind}`);
    if (stat.size > maxBytes) throw new TaskError(`${kind}_TOO_LARGE`);
    // Bound the read even if the file grows after stat().
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes) throw new TaskError(`${kind}_TOO_LARGE`);
    return buffer.subarray(0, length);
  } catch (error) {
    if (error instanceof TaskError) throw error;
    const code = error.code === 'ENOENT' ? `${kind}_MISSING` : `${kind}_UNREADABLE`;
    throw new TaskError(error.code === 'ELOOP' ? `INVALID_${kind}` : code);
  } finally {
    await handle?.close();
  }
}

// Hardened read of a small text artifact: refuses symlinks and non-regular
// files, caps the size, and maps missing files to stable error codes. Task
// definitions supply the expected content; this module owns the file safety.
export async function verifyFileContent(file, expected) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1024) return { ok: false, code: 'INVALID_RESULT' };
    const content = await handle.readFile('utf8');
    return content === expected || content === `${expected}\n`
      ? { ok: true, code: 'MATCH' }
      : { ok: false, code: 'CONTENT_MISMATCH' };
  } catch (error) {
    return { ok: false, code: error.code === 'ENOENT' ? 'RESULT_MISSING' : 'RESULT_UNREADABLE' };
  } finally {
    await handle?.close();
  }
}
