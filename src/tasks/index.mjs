import texteditCopy from './textedit-copy.mjs';
import texteditType from './textedit-type.mjs';
import texteditUserText from './textedit-user-text.mjs';

const registry = new Map([texteditCopy, texteditType, texteditUserText].map(task => [task.id, task]));

export const defaultTask = texteditCopy;

// Unknown identifiers return undefined; the CLI turns that into a usage error
// rather than a runtime task failure.
export function getTask(id) {
  return registry.get(id);
}
