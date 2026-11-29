import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';

export class RunDirectoryError extends Error {
  constructor(code) {
    super(code);
    this.name = 'RunDirectoryError';
    this.code = code;
  }
}

// The parent must already exist. Existing runs are never modified or removed.
// These checks protect against accidental symlink use, not a hostile process
// replacing directory entries between filesystem operations.
export async function createRunDirectory(parent) {
  // A trailing slash can make lstat follow a symlink on some systems.
  const parentPath = path.resolve(parent);
  let info;
  try {
    info = await lstat(parentPath);
  } catch (error) {
    if (error.code === 'ENOENT') throw new RunDirectoryError('WORKSPACE_PARENT_NOT_FOUND');
    throw new RunDirectoryError('WORKSPACE_PARENT_INACCESSIBLE');
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new RunDirectoryError('INVALID_WORKSPACE_PARENT');
  }

  let root;
  try {
    root = await realpath(parentPath);
  } catch {
    throw new RunDirectoryError('WORKSPACE_PARENT_INACCESSIBLE');
  }
  const runs = path.join(root, 'runs');
  try {
    await mkdir(runs, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw new RunDirectoryError('RUNS_DIRECTORY_CREATE_FAILED');
  }

  let runsInfo;
  try {
    runsInfo = await lstat(runs);
  } catch {
    throw new RunDirectoryError('RUNS_DIRECTORY_INACCESSIBLE');
  }
  if (runsInfo.isSymbolicLink() || !runsInfo.isDirectory()) {
    throw new RunDirectoryError('INVALID_RUNS_DIRECTORY');
  }

  // mkdir is atomic: a colliding UUID cannot overwrite or reuse a previous run.
  for (let attempt = 0; attempt < 4; attempt++) {
    const runId = randomUUID();
    const runPath = path.join(runs, runId);
    try {
      await mkdir(runPath, { mode: 0o700 });
      return { runId, path: runPath };
    } catch (error) {
      if (error.code !== 'EEXIST') throw new RunDirectoryError('RUN_DIRECTORY_CREATE_FAILED');
    }
  }
  throw new RunDirectoryError('RUN_ID_COLLISION');
}
