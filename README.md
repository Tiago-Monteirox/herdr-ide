# Herdr IDE Editor

A native code editor that opens files beside your terminal in Herdr Desktop. It uses
JavaScript mods and Herdr's built-in GPUI editor. Node.js runs the installer and tests.

## Install on macOS

Tested with Herdr Desktop **0.1.18** and Node.js 20 or later.

```sh
npm test
npm run install:herdr
herdr-app do layout.switch --name herdr-ide
```

Open **Files** and select a file. To start from a different layout containing a stock
Files panel, run `npm run install:herdr -- <source-layout>`. The installer checks both
mods with `herdr-app check` and creates `mods/editor-ide`, `mods/files-ide`, and
`layouts/herdr-ide.json` in the Herdr configuration directory.

Save open drafts before running `npm run install:herdr -- --upgrade`. The upgrade backs
up the mod files it replaces and keeps your existing layout and key bindings. To switch
back to the stock layout, run `herdr-app do layout.switch --name main`.

## Files panel

- Colored icons identify source languages, configuration formats, and special names such
  as `.gitignore`, `Dockerfile`, and `Makefile` in the tree and search.
- Click the **Files** heading and press `Ctrl+F` or `⌘F`, or click the magnifying glass.
  Search matches names case-insensitively, including in collapsed subfolders. It shows
  up to 150 results and skips `.git`, `node_modules`, and `.venv`.
- Use the **Collapse Files** icon in the header to free the sidebar's width. The
  **Files** button in Herdr's top bar reopens the tree.
- Right-click the panel, a folder, or a file and choose **New file…**. Choosing the
  action from a file's menu places the new file in the same directory. The file opens in
  the editor.
- Right-click a local file and confirm **Move to Trash…** to remove it. This uses the
  macOS Trash utility available on macOS 15 and later.

## Editor

| Shortcut  | Action                                                     |
| --------- | ---------------------------------------------------------- |
| ⌘S        | Save                                                       |
| ⌘F        | Find text in the file. Press Enter to select the match     |
| ⌥⌘F       | Find and replace in the current file                       |
| ⌘G / ⇧⌘G  | Find the next or previous match with the search field open |
| ⌃G        | Go to a line or a line and column, such as `42:7`          |
| ⌘\        | Split the editor to the right                              |
| ⌥Z        | Fit long lines to the panel width                          |
| ⌘⌥= / ⌘⌥− | Increase or decrease the editor text size                  |
| ⌘⌥0       | Reset the editor text size to the Herdr default            |
| ⇧⌥F       | Run the configured formatting steps on the draft           |
| ⇧⌘V       | Toggle Markdown preview                                    |
| ⇧⌘I       | Open the AI suggestion prompt                              |

The toolbar has icons for **Find**, **Format document**, **Git Diff**, **Reload from
disk**, and **Open in VS Code**. Open file tabs are restored with their editor pane.
Drafts live in memory, and closing an unsaved editor tab asks for confirmation.

Open the arrow beside **Find in file** or press `⌥⌘F` to show **Replace with**. Use
**Replace** to change the selected or next match, or **Replace All** to change every
match in the current file. Find and replace use literal, case-sensitive text. An empty
replacement removes the match. Each action is one undo step (`⌘Z`). Use `⌘S` to save.

Use **Aa** in an editor toolbar to increase, decrease, or reset the text size. The
preference applies to code and diffs in all editor groups. The terminal and agent panes
keep their own font setting.

Click **Split editor right** in the tab bar or press `⌘\` to open another editor group.
A Herdr tab can hold up to three side-by-side groups, each with its own file tabs. Drag
the separator between two groups to adjust their widths. Files opens a new file in the
active group and switches to a file's existing group if it is already open. Right-click
a file tab to move it to another group. Closing a group moves its tabs and drafts to a
neighboring group. Herdr restores the groups, their file tabs, and their relative widths
on restart.

The editor reloads clean tabs when files change on disk. If a tab has a draft, **View
disk**, **Use disk version**, and **Overwrite** let you inspect or resolve the conflict.
**Recreate** is available when the file disappeared. Overwrite and recreate require
confirmation.

**Git Diff** shows saved changes against `HEAD`, including staged changes. Additions are
green, removals are red, and **Copy diff** copies the patch. New files appear as
additions.

### AI suggestions

Select code to replace, or place the cursor where you want to insert code. Click **✦**
or press `⇧⌘I`, describe the change, then choose **Ask Codex** or **Ask Claude Code**.
The chosen CLI receives your request, the filename, and the selection with nearby draft
text. Both CLIs use their existing sign-in and need to be installed separately. This
workflow was tested with Codex CLI `0.172.0` and Claude Code `2.1.326`.

Review the red and green diff, then choose **Apply to draft** or **Discard**. Applying
is one undo step. Use `⌘S` to save. Generate another suggestion if the draft or the file
on disk changes before you apply. Suggestions are available in writable local files.

### File formats

The native editor highlights Python, JavaScript, JSON, and other available grammars.
TypeScript uses the JavaScript grammar. Uniform CRLF is preserved. Remote files and
files with mixed line endings are read-only. Local text files over 1 MiB can show a
limited read-only preview.

## Formatting and lint fixes

**Format** applies a formatter by default. Enable lint fixes by language in
`editor-ide.json` inside the Herdr configuration directory
(`~/.config/herdr-app/editor-ide.json` by default). Herdr reads the file when you run
the action.

```json
{
  "format": {
    "python": {
      "formatter": "ruff",
      "lint": { "tool": "ruff", "rules": ["I", "F401"] }
    },
    "javascript": {
      "formatter": "prettier",
      "lint": { "tool": "eslint", "fixTypes": ["problem", "suggestion"] }
    },
    "typescript": {
      "formatter": "none",
      "lint": { "tool": "eslint" }
    },
    "json": {
      "formatter": "biome"
    }
  },
  "editor": ["code", "--reuse-window"]
}
```

- **Python** supports Ruff or Black. Ruff's opt-in lint step applies safe fixes. Omit
  `rules` to use the project's Ruff configuration.
  [Ruff linter](https://docs.astral.sh/ruff/linter/)
- **JavaScript and TypeScript** support Prettier or Biome, with optional ESLint fixes.
  ESLint uses the project's rules. `fixTypes` can include `problem`, `suggestion`,
  `layout`, and `directive`.
  [ESLint CLI](https://eslint.org/docs/latest/use/command-line-interface#--fix-dry-run)
- **JSON and other web formats** can use Prettier or Biome where the tool supports the
  file. Other defaults include gofmt, rustfmt, shfmt, swift-format, StyLua, and Taplo.
- Use `"formatter": "auto"` for automatic selection or `"formatter": "none"` for
  lint-only workflows. Omit `lint` to use formatting alone. Each configured lint step
  runs before formatting. Review the result and use `⌘S` to save.

Tools must already be installed. The editor looks in the project's `.venv/bin` or
`node_modules/.bin` before Herdr's `PATH`. The external editor defaults to VS Code and
can be customized with the `editor` argument array.

## Implementation notes

Project sources and documentation use an 88-character line limit. Run
`npm run check:lines` to check it directly. The same check runs with `npm test`.

The reference mod was inspected statically at commit `9a6190a`. This project's editor is
implemented locally, and its installer adapts the stock Files panel shipped with Herdr.
[Reference source](https://github.com/ReidenXerx/herdr-editor/tree/9a6190a/mods) ·
[Herdr mod API](https://github.com/herdrdev/herdr-app/blob/v0.1.18/defaults/AGENTS.md) ·
[Herdr license](https://github.com/herdrdev/herdr-app/blob/v0.1.18/LICENSE)

The editor supplies the expected disk text when saving through Herdr. Herdr checks that
text again before an atomic rename. An external write exactly between the final check
and rename can still race.
[File source](https://github.com/herdrdev/herdr-app/blob/v0.1.18/src/mod_files.rs)

Mods run with Herdr's permissions. Formatters and linters can load project configuration
and plugins when you request formatting. Markdown preview uses Herdr's native renderer
with raw HTML disabled and can load referenced images. The Files panel uses `find` for
search, Herdr's guarded write for file creation, and macOS `trash` for confirmed
removal.
[Herdr security policy](https://github.com/herdrdev/herdr-app/blob/v0.1.18/SECURITY.md)
