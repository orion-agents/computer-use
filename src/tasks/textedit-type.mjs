import { verifyFileContent } from '../file-check.mjs';

// The fixed v0.1.2 task: type a fixed line into a new TextEdit document saved
// as typed.txt. It exercises a different driver capability than the copy task
// (direct text insertion via an accessibility element ref instead of clipboard
// transfer) and leaves the system clipboard untouched.
const EXPECTED = 'Computer Use typed task';
const check = (file) => verifyFileContent(file, EXPECTED);

export default {
  id: 'textedit-type',
  version: 1,
  artifactName: 'typed.txt',
  fixturePath: null,
  expectedContent: EXPECTED,
  steps: ['open_target', 'type_content', 'save_typed_result'],
  checkFixture: null,
  verifyArtifact: check,
};
