# Computer Use

An open-source project exploring verifiable computer use for AI agents.

Computer Use aims to help an AI worker operate desktop applications and report **what actually happened**, with evidence that a manager or human can inspect. Its first milestone is a small, local macOS workflow—not a general-purpose autonomous desktop agent.

> **Status: v0.2.0.** Run a bounded TextEdit task with your own local text file and independently verify the saved output against the input captured at run time.

## Why

Agents can plan tasks, but a click or a successful tool call does not prove a task was completed. We want to explore how a worker can perform a bounded desktop task, check its actual result, and return a clear success or failure report. Over time, this may support the Manager/Worker workflows developed in the [Orion Agents](https://github.com/orion-agents) ecosystem.

## v0.1.0: the first milestone

The planned MVP targets a single local worker on macOS. It will perform one repeatable, non-sensitive task using TextEdit and a project-owned workspace, verify the resulting file, and produce a structured report. See the [v0.1.0 plan](docs/plan/v0.1.0.md) for the precise task, boundaries, and acceptance criteria.

The runner executes deterministic task definitions against a shared engine. It does **not** require a model API, a trained model, or an NVIDIA GPU. It uses [agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.3.1 for desktop observation and input, plus macOS `open` and AppleScript to open and save the test documents. An independent file check decides success.

## Run on macOS

Requirements: macOS, Node.js 20 or newer, TextEdit, and `agent-desktop` 1.3.1. Grant Accessibility to the host application launching the process when needed; macOS may also require Automation permission for TextEdit. Screen Recording is not required for this task. The first launch may show system permission dialogs.

Install the pinned driver in this project's ignored local directory:

```bash
npm install --prefix .local/driver --no-save --ignore-scripts --no-package-lock agent-desktop@1.3.1
.local/driver/node_modules/.bin/agent-desktop permissions
```

The install uses the package's Node launcher with lifecycle scripts disabled. It is a separately licensed Apache-2.0 dependency; see [baseline research](docs/research/computer-use-baseline.md). Run the following from the repository root with a **new, empty, existing directory**:

```bash
mkdir -p /tmp/computer-use-demo
node src/cli.mjs --workspace /tmp/computer-use-demo \
  --driver .local/driver/node_modules/.bin/agent-desktop --timeout-ms 60000
```

Select a task with `--task ID`. The default is `textedit-copy`.

- **`textedit-copy`**: opens the fixed fixture, reserves an empty `result.txt`, opens it in TextEdit, copies and pastes the fixture, and saves it. Overwrites the system clipboard.
- **`textedit-type`**: reserves an empty `typed.txt`, opens it in TextEdit, types a fixed line directly into the document through its accessibility text field, and saves it. Does not touch the clipboard.
- **`textedit-user-text`**: takes a local file via `--input`, captures its bytes in `input.txt`, and uses TextEdit to save `result.txt`. It compares both files byte for byte.

TextEdit must not already be running: the command refuses to operate on a pre-existing instance. The run reports `report.json` and prints the same report as JSON to stdout; exit codes are 0 for success, 130 for cancellation, and 1 for other task failures (2 for invalid CLI arguments). When the directory cannot be accepted, the failure is printed but no report file is written there. Use a new empty workspace for every run. The program leaves its TextEdit instance open; close it before the next run after confirming it contains only the task's documents.

For multiple runs, use an existing parent directory instead of `--workspace`:

```bash
mkdir -p /tmp/computer-use-history
node src/cli.mjs --runs-dir /tmp/computer-use-history \
  --driver .local/driver/node_modules/.bin/agent-desktop --timeout-ms 60000
```

Each attempt gets a new `runs/<UUID>/` directory. Find its path in the JSON `artifact_path`; accepted attempts retain their own `report.json` and result. The previous `--workspace` interface remains available. An invalid parent or unsafe `runs` directory fails without starting the desktop task.

To run with your own text, create an input file outside the run workspace:

```bash
printf 'Hello, TextEdit!\n你好，TextEdit！\n' > example.txt
mkdir -p /tmp/computer-use-history
node src/cli.mjs --task textedit-user-text --input ./example.txt \
  --runs-dir /tmp/computer-use-history \
  --driver .local/driver/node_modules/.bin/agent-desktop
```

The task accepts a regular file of up to 16 KiB with valid UTF-8, LF line endings, no leading byte order mark (BOM), and no NUL bytes. It requires an unlocked desktop. It uses the accessibility driver to insert text up to 10,000 bytes, and uses TextEdit scripting when the input exceeds the driver's limit. Both paths act on the new document and leave the clipboard alone.

Recheck an existing run without using the desktop or changing the files:

```bash
node src/cli.mjs verify --workspace /path/to/a/run/directory
```

Verification requires a valid successful report and rereads the task's artifact file for the expected content; it detects a missing or changed result and refuses symlinked reports or results. The task definition is resolved from the task identity recorded in the report, so reports from v0.1.1 and earlier are verified against the default task. It does not establish who created the files or prove a desktop operation happened. A report records an absolute artifact path, so moving the run directory makes verification fail.

For `textedit-user-text`, verification checks the captured `input.txt` against the SHA-256 recorded at run time and compares the captured bytes with `result.txt`. You can edit or remove the original input after the run. The report and files remain local and should be kept together.

Runs coordinate through `~/.computer-use/desktop.lock`. A held lock fails with `DESKTOP_LOCK_HELD`; locks left by a crash are not automatically removed. Inspect the lock and confirm no Computer Use process is active before manually removing a stale lock. This lock only coordinates cooperating Computer Use processes; it does not prevent a user or unrelated app from interacting with the desktop.

The tasks can move focus. The copy task overwrites the system clipboard. Avoid interacting with TextEdit while a task runs. OS permission grants apply to the launching app, and the runner has the permissions of your local user account. Reports retain paths, timestamps and, for user input, a content hash. The input snapshot and result are plaintext, TextEdit displays the content, and larger inputs appear in the local `osascript` process arguments during insertion. Use non-sensitive input.

Run automated tests with `npm test`. Unit tests use a fake driver and do not replace real desktop verification. The tested machine and limitations are recorded in [macOS evidence](docs/evidence/v0.1.0-macos.md).

## Documentation

- [Project goals](docs/goal.md) — motivation, users, principles, and long-term direction.
- [v0.1.0 MVP plan](docs/plan/v0.1.0.md) — scope, implementation sequence, and measurable acceptance criteria.
- [Open-source baseline research](docs/research/computer-use-baseline.md) — comparison, selection, licensing, and validation plan.
- [macOS verification evidence](docs/evidence/v0.1.0-macos.md) — real runs, checks, and limitations.
- [v0.1.1 plan](docs/plan/v0.1.1.md) — run history, independent verification, and desktop coordination.
- [v0.1.1 verification status](docs/evidence/v0.1.1-macos.md) — automated checks and outstanding desktop validation.
- [v0.1.2 plan](docs/plan/v0.1.2.md) — task definitions separated from the engine, a second fixed task, and comparable reports.
- [v0.1.2 verification status](docs/evidence/v0.1.2-macos.md) — dual-task live validation and limitations.
- [v0.2.0 plan](docs/plan/v0.2.0.md) — a bounded TextEdit task using user-provided text and independently verified results.
- [v0.2.0 macOS evidence](docs/evidence/v0.2.0-macos.md) — byte comparisons, failure checks, and tested environment.

## 中文简介

Computer Use 是一个探索 **AI Worker 可靠操作电脑并提供可验证结果** 的开源项目。v0.2.0 可接收用户提供的本地文本，由 TextEdit 写入新文件，再用运行时保存的输入快照逐字节复核结果。

## Contributing

Issues and pull requests are welcome. During the planning phase, useful contributions include concrete use cases, corrections, and comparisons with existing desktop automation tools. Please discuss substantial design changes in an issue before implementing them. Do not include secrets, private screenshots, or personal files in examples or reports.

## License

[MIT](LICENSE)
