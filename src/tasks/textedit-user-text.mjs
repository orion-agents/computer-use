import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TaskError } from '../task-error.mjs';
import { readBoundedFile } from '../file-check.mjs';

const MAX_TEXT_BYTES = 16 * 1024;
const SNAPSHOT_NAME = 'input.txt';
const SNAPSHOT_VERSION = 1;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function readText(file, kind) {
  const bytes = await readBoundedFile(file, MAX_TEXT_BYTES, kind);
  let text;
  try { text = utf8.decode(bytes); }
  catch { throw new TaskError(`INVALID_${kind}`); }
  if (text.includes('\0') || text.includes('\r')) throw new TaskError(`INVALID_${kind}`);
  // TextEdit removes the leading UTF-8 BOM when saving a plain text document.
  if (text.startsWith('\uFEFF')) throw new TaskError(`${kind}_UNSUPPORTED_BOM`);
  return { bytes, text };
}

export default {
  id: 'textedit-user-text',
  version: 1,
  reportSchemaVersion: 2,
  artifactName: 'result.txt',
  steps: ['open_target', 'type_user_text', 'save_user_text'],

  async prepareInput(workspace, input) {
    if (!input) throw new TaskError('INPUT_MISSING');
    const { bytes, text } = await readText(input, 'INPUT');
    try {
      await writeFile(path.join(workspace, SNAPSHOT_NAME), bytes, { flag: 'wx', mode: 0o600 });
    } catch {
      throw new TaskError('INPUT_SNAPSHOT_WRITE_FAILED');
    }
    return { text, snapshot: { version: SNAPSHOT_VERSION, sha256: sha256(bytes) } };
  },

  async verifyArtifact(result, snapshot) {
    try {
      if (snapshot?.version !== SNAPSHOT_VERSION || typeof snapshot.sha256 !== 'string' ||
          !/^[a-f0-9]{64}$/.test(snapshot.sha256)) {
        throw new TaskError('INVALID_REPORT');
      }
      const { bytes } = await readText(path.join(path.dirname(result), SNAPSHOT_NAME), 'INPUT_SNAPSHOT');
      if (sha256(bytes) !== snapshot.sha256) throw new TaskError('INPUT_SNAPSHOT_MISMATCH');
      const actual = await readBoundedFile(result, MAX_TEXT_BYTES, 'RESULT');
      if (!actual.equals(bytes)) throw new TaskError('CONTENT_MISMATCH');
      return { ok: true, code: 'MATCH' };
    } catch (error) {
      return { ok: false, code: error instanceof TaskError ? error.code : 'UNEXPECTED_ERROR' };
    }
  },
};
