import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { adaptFiles, adaptLayout, install } from "../scripts/install.js";
import {
  MAX_GROUPS,
  bytesUTF8,
  clampFontSize,
  columnWidths,
  diffLines,
  editorFontSize,
  findMatch,
  language,
  lineOffset,
  minimumColumnWidth,
  normalizeRequest,
  normalizeSession,
  prepareText,
  replaceLiteral,
  serializeText,
} from "../mods/editor-ide/text.js";
import { formatSteps, toolOutput } from "../mods/editor-ide/format.js";
import {
  matchesSuggestion,
  suggestionDraft,
  suggestionPrompt,
  suggestionResult,
} from "../mods/editor-ide/suggestions.js";
import { fileIcon } from "../mods/files-ide/icons.js";

const STOCK_FILE_ICON =
  '.child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`)' +
  ".size(14).flex_none().text_color(t.muted))";

const STOCK_FILES = `
  export default class Files extends View
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ?
  .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
  ${STOCK_FILE_ICON}
  .child(div().font_semibold().child("Files"))
  .when(!this.file, el => el.child(v_flex().id("files-tree")
`;

test("maps file extensions to native editor grammars", () => {
  for (const [file, token] of [
    ["/repo/main.py", "py"],
    ["/repo/componente.TSX", "js"],
    ["/repo/main.mjs", "js"],
    ["C:\\repo\\data.json", "json"],
    ["/repo/Makefile", "makefile"],
    ["/repo/README", "text"],
  ])
    assert.equal(language(file), token);
});

test("chooses colored icons for extensions, dotfiles, and special names", () => {
  assert.equal(fileIcon("api.py").asset, "icons/python.svg");
  assert.equal(fileIcon("APP.TSX").asset, "icons/tsc.svg");
  assert.notEqual(fileIcon("app.js").tone, fileIcon("app.ts").tone);
  assert.equal(fileIcon("config.JSONC").glyph, "{}");
  assert.equal(fileIcon(".pre-commit-config.yaml").glyph, "!");
  assert.equal(fileIcon(".env.example").asset, "mods/workspace-chrome/settings.svg");
  assert.equal(fileIcon(".gitignore").asset, "icons/git.svg");
  assert.equal(fileIcon("compose.dev.yml").asset, "icons/docker.svg");
  assert.equal(fileIcon("GNUmakefile").asset, "icons/make.svg");
  assert.equal(fileIcon("AGENTS.md").asset, "mods/workspace-chrome/file-text.svg");
  assert.equal(fileIcon("archive.unknown").asset, "mods/files/file.svg");
  assert.equal(fileIcon("looks-like-a-file.py", true).asset, "mods/files/folder.svg");
});

test("preserves uniform CRLF and detects mixed line endings", () => {
  const data = prepareText("primeira\r\n\r\nsegunda\r\n");
  assert.deepEqual(data, {
    hasCRLF: true,
    text: "primeira\n\nsegunda\n",
    mixed: false,
  });
  assert.equal(serializeText(data, "primeira\nalterada\n"), "primeira\r\nalterada\r\n");
  assert.equal(prepareText("a\r\nb\n").mixed, true);
  assert.equal(prepareText("a\nb\r\n").mixed, true);
  assert.equal(prepareText("a\rb").mixed, true);
});

test("counts UTF-8 bytes and navigates UTF-16 offsets", () => {
  const text = "á 🐕\n";
  assert.equal(bytesUTF8(text), Buffer.byteLength(text));
  assert.equal(lineOffset(text, "1:4"), 4);
  assert.equal(lineOffset(text, "2:1"), 5);
  assert.equal(lineOffset(text, "999"), 5);
  assert.equal(lineOffset(text, "0"), null);
  assert.equal(lineOffset(text, "1:0"), null);
});

test("uses the editor font override and inherits Herdr's font after reset", () => {
  assert.equal(editorFontSize(19, 14), 19);
  assert.equal(editorFontSize(19, 16), 19);
  assert.equal(editorFontSize(null, 16), 16);
  assert.equal(editorFontSize(undefined, undefined), 14);
  assert.equal(clampFontSize(7), 8);
  assert.equal(clampFontSize(41), 40);
});

test("wraps literal search at both ends", () => {
  const text = "🐕. 🐕.";
  const first = findMatch(text, "🐕.", { start: 0, end: 0 });
  const second = findMatch(text, "🐕.", first);
  assert.deepEqual(first, { start: 0, end: 3 });
  assert.deepEqual(second, { start: 4, end: 7 });
  assert.deepEqual(findMatch(text, "🐕.", second), first);
  assert.deepEqual(findMatch(text, "🐕.", first, true), second);
  assert.equal(findMatch(text, "Fido", second), null);
});

test("replaces a selected occurrence or every literal case-sensitive match", () => {
  const base = prepareText("🐕. 🐕. . a A aa\r\n");
  assert.deepEqual(replaceLiteral(base, base.text, "🐕.", "$&", { start: 4, end: 7 }), {
    text: "🐕. $& . a A aa\n",
    count: 1,
  });
  assert.deepEqual(replaceLiteral(base, "aaaaa", "aa", "-"), { text: "--a", count: 2 });
  assert.deepEqual(replaceLiteral(base, "foo FOO foo", "foo", ""), {
    text: " FOO ",
    count: 2,
  });
  assert.deepEqual(replaceLiteral(base, "abc", "", "x"), { text: "abc", count: 0 });
  assert.deepEqual(replaceLiteral(base, "abc", "a", "x", { start: 1, end: 2 }), {
    text: "abc",
    count: 0,
  });
});

test("bounds Replace All by the saved byte size without expanding the draft", () => {
  const base = prepareText("a\r\na\r\n");
  const { text } = replaceLiteral(base, base.text, "a", "🐕");
  assert.equal(serializeText(base, text), "🐕\r\n🐕\r\n");
  assert.throws(() => replaceLiteral(base, "xx", "x", "\n".repeat(300000)), /1 MiB/);
  assert.throws(() => replaceLiteral(base, "xx", "x", "\0"), /NUL/);
});

test("retains other layout blocks and the original Files panel", () => {
  const base = {
    children: [
      {
        children: [
          { id: "files", content: { mod: "files" } },
          { id: "changes", content: { mod: "changes", props: { option: true } } },
        ],
      },
    ],
  };
  const copy = adaptLayout(base);
  assert.equal(copy.children[0].children[0].content.mod, "files-ide");
  assert.equal(base.children[0].children[0].content.mod, "files");
  assert.deepEqual(copy.children[0].children[1], base.children[0].children[1]);
  assert.throws(() => adaptLayout({ children: [] }), /does not contain a Files panel/);
});

test("adapts the official Files panel and rejects incompatible source", () => {
  const result = adaptFiles(STOCK_FILES);
  assert.match(result, /this\.activateEntry\(path, entry\.dir, cx\)/);
  assert.match(result, /this\.showContextMenu\(path, entry\.dir, e, cx\)/);
  assert.match(result, /this\.entryIcon\(entry\.name, entry\.dir, t\)/);
  assert.match(result, /this\.renderSearch\(t\)/);
  assert.match(result, /this\.headerActions\(t\)/);
  assert.match(result, /withFileActions\(Files\)/);
  assert.throws(
    () => adaptFiles("different API version"),
    /release changed the stock Files panel/,
  );
  assert.throws(
    () => adaptFiles(`${STOCK_FILES}\n${STOCK_FILES}`),
    /release changed the stock Files panel/,
  );
});

test("upgrades the mods with a backup and preserves a customized layout", async () => {
  const home = await mkdtemp(join(tmpdir(), "editor-ide-test-"));
  try {
    const stockFiles = join(home, "mods", "files");
    const layout = join(home, "layouts");
    await mkdir(stockFiles, { recursive: true });
    await mkdir(layout);
    await writeFile(join(stockFiles, "main.js"), STOCK_FILES);
    await writeFile(
      join(layout, "main.json"),
      JSON.stringify({ content: { mod: "files" } }),
    );
    const args = { home, bin: "/usr/bin/true" };
    const { layoutTarget } = await install(args);
    const customized = '{"content":{"mod":"files-ide"},"background":"chrome"}';
    const previous = join(home, "mods", "editor-ide", "main.js");
    await writeFile(layoutTarget, customized);
    await writeFile(previous, "// previous version\n");
    await assert.rejects(install(args), /--upgrade/);
    const { backup } = await install({ ...args, upgrade: true });
    assert.equal(
      await readFile(join(backup, "editor-ide", "main.js"), "utf8"),
      "// previous version\n",
    );
    assert.equal(await readFile(layoutTarget, "utf8"), customized);
    assert.equal(await readFile(join(stockFiles, "main.js"), "utf8"), STOCK_FILES);
    assert.match(await readFile(previous, "utf8"), /class EditorIDE/);
    assert.match(
      await readFile(join(home, "mods", "editor-ide", "suggestions.js"), "utf8"),
      /export function suggestionPrompt/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("limits suggestion context to the selection and nearby draft text", () => {
  const prefix = "x".repeat(4500);
  const request = suggestionPrompt(
    "/workspace/private/example.py",
    `${prefix}old${prefix}`,
    { start: 4500, end: 4503 },
    "Replace the selection",
  );
  assert.deepEqual(JSON.parse(request.split("\n").at(-1)), {
    file: "example.py",
    instruction: "Replace the selection",
    before: "x".repeat(4000),
    selection: "old",
    after: "x".repeat(4000),
  });
  assert.throws(
    () => suggestionPrompt("x.js", "é".repeat(8100), { start: 0, end: 8100 }, "Edit"),
    /Select a smaller section/,
  );
});

test("accepts completed proposals from both CLIs and rejects failed turns", () => {
  const event = {
    type: "item.completed",
    item: {
      type: "agent_message",
      text: JSON.stringify({ replacement: "let n = 2;" }),
    },
  };
  const codex = (type) => ({
    code: 0,
    stdout: JSON.stringify(event) + "\n" + JSON.stringify({ type }) + "\n",
  });
  assert.equal(suggestionResult("codex", codex("turn.completed")), "let n = 2;");
  assert.throws(() => suggestionResult("codex", codex("turn.failed")), /invalid/);
  assert.equal(
    suggestionResult("claude", {
      code: 0,
      stdout: JSON.stringify({ structured_output: { replacement: "a\r\nb" } }),
    }),
    "a\nb",
  );
  assert.throws(
    () => suggestionResult("claude", { code: 0, stdout: '{"is_error":true}' }),
    /invalid/,
  );
  assert.throws(() => suggestionResult("codex", { code: 1, stdout: "" }), /failed/);
});

test("replaces only the captured range and rejects stale suggestions", () => {
  const base = prepareText("😀before\r\nold\r\nafter\r\n");
  let current = base.text;
  const state = { value: () => current };
  const doc = { state, base, revision: 1 };
  const start = base.text.indexOf("old");
  const range = { start, end: start + 3 };
  const snapshot = { ...doc, range, draft: current };
  assert.ok(matchesSuggestion(doc, snapshot));
  assert.equal(
    serializeText(base, suggestionDraft(base, current, range, "new\nline")),
    "😀before\r\nnew\r\nline\r\nafter\r\n",
  );
  assert.equal(
    suggestionDraft(base, current, { start, end: start }, "new "),
    "😀before\nnew old\nafter\n",
  );
  assert.throws(() => suggestionDraft(base, current, range, "\0"), /NUL/);
  assert.equal(
    matchesSuggestion({ ...doc, disk: { original: "changed" } }, snapshot),
    false,
  );
  current += "local edit";
  assert.equal(matchesSuggestion(doc, snapshot), false);
});

test("migrates editor panes and tabs persisted by the previous version", () => {
  const first = { id: 42, arquivo: "/repo/main.py", raiz: "/repo", maquina: null };
  const second = { arquivo: "/repo/main.ts", raiz: "/repo", maquina: "remote" };
  assert.deepEqual(normalizeRequest(first), {
    id: 42,
    file: "/repo/main.py",
    root: "/repo",
    machine: null,
  });
  assert.deepEqual(
    normalizeSession({ inicio: 42, visto: 43, ativo: 1, arquivos: [first, second] }),
    {
      initialId: 42,
      lastSeen: 43,
      activeGroup: 0,
      groups: [
        {
          active: 1,
          files: [normalizeRequest(first), normalizeRequest(second)],
          weight: 1,
        },
      ],
    },
  );
});

test("restores the selected split and limits restored editor groups to three", () => {
  const files = [{ file: "/repo/main.js" }];
  const saved = Array.from({ length: MAX_GROUPS + 2 }, (_, index) => ({
    active: 0,
    files,
    weight: index,
  }));
  const restored = normalizeSession({ groups: saved, activeGroup: 2 });
  assert.equal(restored.groups.length, 3);
  assert.equal(restored.activeGroup, 2);
  assert.equal(restored.groups[2].files[0].file, files[0].file);
  assert.equal(restored.groups[2].weight, 2);
});

test("fits resized groups and leaves space to drag in narrow panes", () => {
  assert.deepEqual(columnWidths(640, [3, 1]), [480, 160]);
  assert.deepEqual(columnWidths(600, [10, 2, 1]), [376, 112, 112]);
  const width = 240;
  const widths = columnWidths(width, [8, 1, 1]);
  assert.equal(
    widths.reduce((sum, px) => sum + px),
    width,
  );
  assert.deepEqual(widths, [120, 60, 60]);
  assert.ok(minimumColumnWidth(width, 3) * 3 < width);
});

test("colors only hunk additions and removals, including literal patch markers", () => {
  const patch = [
    "--- a/file",
    "+++ b/file",
    "@@ -1,3 +1,3 @@",
    " keep",
    "---literal",
    "+++literal",
  ].join("\n");
  assert.deepEqual(
    diffLines(patch).map((line) => line.kind),
    ["meta", "meta", "meta", "context", "removal", "addition"],
  );
});

test("formatting is the default and lint is configured before the formatter", () => {
  const file = "/repo/name with spaces.py";
  assert.deepEqual(
    formatSteps(file).steps[0].candidates.map(([tool]) => tool),
    ["ruff", "black"],
  );
  assert.equal(formatSteps(file).steps.length, 1);
  const config = {
    format: {
      python: { formatter: "black", lint: { tool: "ruff", rules: ["I", "F401"] } },
    },
  };
  const [lint, format] = formatSteps(file, config).steps;
  assert.deepEqual(lint.candidates[0], [
    "ruff",
    "check",
    "--fix-only",
    "--no-unsafe-fixes",
    "--stdin-filename",
    file,
    "--select",
    "I,F401",
    "-",
  ]);
  assert.equal(format.candidates[0][0], "black");
  assert.throws(
    () => formatSteps(file, { format: { python: { formatter: "eslint" } } }),
    /Unsupported formatter/,
  );
});

test("ESLint uses dry-run fixes and preserves text when a fix made no changes", () => {
  const file = "/repo/example.ts";
  const options = {
    format: {
      typescript: {
        formatter: "none",
        lint: { tool: "eslint", fixTypes: ["problem"] },
      },
    },
  };
  const [step] = formatSteps(file, options).steps;
  assert.ok(step.candidates[0].includes("--fix-dry-run"));
  assert.deepEqual(step.candidates[0].slice(-2), ["--fix-type", "problem"]);
  const result = (code, data) => ({
    code,
    stdout: JSON.stringify([{ filePath: file, messages: [], ...data }]),
  });
  assert.equal(toolOutput(step, result(1, { output: "fixed" }), "draft"), "fixed");
  assert.equal(toolOutput(step, result(0, {}), "draft"), "draft");
  assert.throws(
    () =>
      toolOutput(
        step,
        result(1, { messages: [{ fatal: true, message: "Cannot parse" }] }),
        "draft",
      ),
    /Cannot parse/,
  );
});
