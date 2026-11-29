# Computer Use

An open-source project exploring verifiable computer use for AI agents.

Computer Use aims to help an AI worker operate desktop applications and report **what actually happened**, with evidence that a manager or human can inspect. Its first milestone is a small, local macOS workflow—not a general-purpose autonomous desktop agent.

> **Status: v0.1.2.** v0.1.0 exercised the fixed local macOS task; v0.1.1 added separate run directories, a cooperative desktop lock, and read-only verification; v0.1.2 separates task definitions from the execution engine and adds a second fixed task. This is not a general-purpose autonomous agent, MCP server, or sandbox.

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

Select a task with `--task ID`; the default is `textedit-copy`. Available fixed tasks:

- **`textedit-copy`**: opens the fixed fixture, reserves an empty `result.txt`, opens it in TextEdit, copies and pastes the fixture, and saves it. Overwrites the system clipboard.
- **`textedit-type`**: reserves an empty `typed.txt`, opens it in TextEdit, types a fixed line directly into the document through its accessibility text field, and saves it. Does not touch the clipboard.

TextEdit must not already be running: the command refuses to operate on a pre-existing instance. The run reports `report.json` and prints the same report as JSON to stdout; exit codes are 0 for success, 130 for cancellation, and 1 for other task failures (2 for invalid CLI arguments). When the directory cannot be accepted, the failure is printed but no report file is written there. Use a new empty workspace for every run. The program leaves its TextEdit instance open; close it before the next run after confirming it contains only the task's documents.

For multiple runs, use an existing parent directory instead of `--workspace`:

```bash
mkdir -p /tmp/computer-use-history
node src/cli.mjs --runs-dir /tmp/computer-use-history \
  --driver .local/driver/node_modules/.bin/agent-desktop --timeout-ms 60000
```

Each attempt gets a new `runs/<UUID>/` directory. Find its path in the JSON `artifact_path`; accepted attempts retain their own `report.json` and result. The previous `--workspace` interface remains available. An invalid parent or unsafe `runs` directory fails without starting the desktop task.

Recheck an existing run without using the desktop or changing the files:

```bash
node src/cli.mjs verify --workspace /path/to/a/run/directory
```

Verification requires a valid successful report and rereads the task's artifact file for the expected content; it detects a missing or changed result and refuses symlinked reports or results. The task definition is resolved from the task identity recorded in the report, so reports from v0.1.1 and earlier are verified against the default task. It does not establish who created the files or prove a desktop operation happened. A report records an absolute artifact path, so moving the run directory makes verification fail.

Runs coordinate through `~/.computer-use/desktop.lock`. A held lock fails with `DESKTOP_LOCK_HELD`; locks left by a crash are not automatically removed. Inspect the lock and confirm no Computer Use process is active before manually removing a stale lock. This lock only coordinates cooperating Computer Use processes; it does not prevent a user or unrelated app from interacting with the desktop.

The copy task changes the system clipboard and may move focus; the type task does not use the clipboard but still moves focus. Neither restores the previous clipboard. They send fixed keyboard shortcuts and text to TextEdit and refuse unexpected window/document states; use a non-sensitive environment and do not interact with TextEdit during a run. OS permission grants apply to the launching app and are not a sandbox. Reports omit document contents and screenshots, but paths and timestamps are retained.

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

## 中文简介

Computer Use 是一个探索 **AI Worker 可靠操作电脑并提供可验证结果** 的开源项目。v0.1.2 将任务定义与执行引擎分离，新增第二个固定任务（直接经辅助功能文本域键入，不触碰剪贴板），报告补充任务标识、步骤耗时与统一错误类别。尚不支持自然语言任务或多 Worker。

## Contributing

Issues and pull requests are welcome. During the planning phase, useful contributions include concrete use cases, corrections, and comparisons with existing desktop automation tools. Please discuss substantial design changes in an issue before implementing them. Do not include secrets, private screenshots, or personal files in examples or reports.

## License

[MIT](LICENSE)
