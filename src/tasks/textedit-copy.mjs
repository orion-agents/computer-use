import { fileURLToPath } from 'node:url';
import { verifyFileContent } from '../file-check.mjs';

// The fixed v0.1 task: copy the one-line fixture into a new TextEdit document
// saved as result.txt. This module describes what to do and what counts as
// success; the engine schedules steps, and the driver performs desktop work.
// Driver actions are still dispatched by step name to agent-desktop 1.3.1.
const EXPECTED = 'Computer Use MVP';
const check = (file) => verifyFileContent(file, EXPECTED);

export default {
  id: 'textedit-copy',
  version: 1,
  artifactName: 'result.txt',
  fixturePath: fileURLToPath(new URL('../../fixtures/input.txt', import.meta.url)),
  expectedContent: EXPECTED,
  steps: ['open_fixture', 'copy_to_new_document', 'save_result'],
  checkFixture: check,
  verifyArtifact: check,
};
