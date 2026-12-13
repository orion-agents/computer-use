# Computer Use

General desktop tools for Agents, with a focus on verifiable task results.

Computer Use exposes [agent-desktop](https://github.com/vercel-labs/agent-desktop) through MCP and the CLI. Your Agent can observe an application, act on what it sees, and check the result. Computer Use coordinates access for cooperating local processes and keeps earlier verification workflows available.

> **Status: v0.3.0.** The general MCP and CLI entry points use the upstream tool set. The project's live validation is on macOS.

## Connect an Agent

Install Node.js 20 or newer, then run this from the repository root:

```bash
npm install --prefix .local/driver --no-save --ignore-scripts --no-package-lock agent-desktop@1.3.1
node src/cli.mjs desktop -- permissions
```

Grant the launching host the system permissions needed for the intended actions. On macOS, accessibility-based observation and interaction need Accessibility permission. Screenshots may require Screen Recording. Check the [upstream macOS guide](https://agent-browser.dev/desktop/macos) for details.

Add a local stdio MCP server to your Agent client. Replace the two absolute paths with your installed Node executable and checkout:

```json
{
  "mcpServers": {
    "computer-use": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/computer-use/src/cli.mjs", "mcp"]
    }
  }
}
```

The client discovers the native `desktop_*` tools through MCP. Start with `desktop_snapshot`, use a reference from that snapshot with `desktop_click` or `desktop_type`, and observe again to verify the intended change. On macOS, the live example uses Calculator to compute `7 + 5` and checks that the screen reports `12`. See the [upstream command reference](https://agent-browser.dev/desktop/commands) for the action set.

You can use the same driver from a shell:

```bash
node src/cli.mjs desktop -- list-apps
node src/cli.mjs desktop -- snapshot --app Finder
```

The launcher prefers the checkout's installed driver and falls back to `agent-desktop` on PATH. Add `--driver /path/to/agent-desktop` immediately after `mcp` or `desktop` to specify another executable. Pass upstream flags after `--`, for example `mcp -- --headed` to allow physical input.

An MCP connection holds the cooperative desktop lock until the server exits. Disconnect it before starting another Computer Use connection or running a separate CLI command. CLI commands hold it only while they run. A conflicting launch exits with `DESKTOP_LOCK_HELD` on stderr. The lock applies to Computer Use processes that use the same local lock directory.

Only connect an Agent client you trust with desktop access. Tool responses can include private screen or clipboard data. The launcher's streams go directly to the calling client. Use the client's configuration to control which actions it can call and where it sends or stores the responses.

## Earlier verification examples

The following example runs an existing deterministic Mac workflow. It uses TextEdit and may require macOS Automation permission. Run from the repository root with a **new, empty, existing directory**:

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

Run automated tests with `npm test`. On an unlocked Mac with Calculator closed, run `node test/live/mcp-calculator.mjs` for the live MCP test.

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
- [v0.3.0 plan](docs/plan/v0.3.0.md) — general desktop tools for Agents via MCP and CLI.
- [v0.3.0 macOS evidence](docs/evidence/v0.3.0-macos.md) — upstream tool discovery, Calculator interaction and regression checks.

## 中文简介

Computer Use 通过 MCP 和 CLI 开放 `agent-desktop` 的通用桌面能力。Agent 可以观察应用、选择操作并复查界面。项目保留早期可验证的 TextEdit 工作流作为示例。

## Contributing

Issues and pull requests are welcome. Useful contributions include reproducible desktop scenarios, corrections, and verification improvements. Please discuss substantial design changes in an issue before implementing them. Use synthetic inputs in examples and reports.

## License

[MIT](LICENSE)
