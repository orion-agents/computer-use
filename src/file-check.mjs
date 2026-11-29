import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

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
