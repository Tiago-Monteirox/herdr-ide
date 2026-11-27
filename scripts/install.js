import { execFileSync } from "node:child_process";
import {
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PROJECT = fileURLToPath(new URL("../", import.meta.url));
const EDITOR = "editor-ide";
const FILES = "files-ide";
const LAYOUT = "herdr-ide";
const EDITOR_FILES = [
  "open.js",
  "main.js",
  "mod.json",
  "operations.js",
  "text.js",
  "format.js",
  "group.js",
  "suggestions.js",
];
const FILES_FILES = [
  "open.js",
  "files.js",
  "icons.js",
  "main.js",
  "mod.json",
  "panel.js",
];

export function adaptFiles(source) {
  const edits = [
    ["export default class Files extends View", "class Files extends View"],
    [
      "const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;",
      `let pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  if (!pane?.terminal && f?.tab) {
    const tabPanes = panes();
    const previousPane = origins.get(f.tab);
    pane = tabPanes.find(p => p.tab === f.tab && p.pane === previousPane && p.terminal)
      ?? tabPanes.find(p => p.tab === f.tab && p.terminal);
  } else if (pane?.terminal && f?.tab) {
    origins.set(f.tab, pane.pane);
  }`,
    ],
    ["const on = f?.pane === null ?", "const on = f?.pane === null && f?.terminal ?"],
    [
      ".on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))",
      `.on_mouse_down("right", (e, cx) => this.showContextMenu(path, entry.dir, e, cx))
        .on_click((_e, cx) => this.activateEntry(path, entry.dir, cx))`,
    ],
    [
      '.child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`)' +
        ".size(14).flex_none().text_color(t.muted))",
      ".child(this.entryIcon(entry.name, entry.dir, t))",
    ],
    [
      '.child(div().font_semibold().child("Files"))',
      `.child(div().id("files-ide-title").font_semibold().cursor_pointer()
          .on_click(() => this.handle.focus()).child("Files"))
        .child(this.headerActions(t))`,
    ],
    [
      '.when(!this.file, el => el.child(v_flex().id("files-tree")',
      `.when(Boolean(this.search), el => el.child(this.renderSearch(t)))
      .when(!this.file && !this.search, el => el.child(v_flex().id("files-tree")`,
    ],
  ];
  for (const [original, replacement] of edits) {
    if (source.split(original).length !== 2) {
      throw new Error(
        "This release changed the stock Files panel. Review it before installing.",
      );
    }
    source = source.replace(original, replacement);
  }
  return `// Adaptado do Herdr Desktop (Apache-2.0).
// https://github.com/herdrdev/herdr-app
import { withFileActions } from "./panel.js";
const origins = new Map();
${source}
export default withFileActions(Files);
`;
}

export function adaptLayout(base) {
  let replacements = 0;
  function visit(node) {
    if (node?.content?.mod === "files") {
      node.content.mod = FILES;
      replacements++;
    }
    if (Array.isArray(node?.children)) node.children.forEach(visit);
  }
  const copy = structuredClone(base);
  visit(copy);
  if (!replacements)
    throw new Error("The source layout does not contain a Files panel.");
  return copy;
}

async function exists(path) {
  try {
    return await stat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

async function sameFile(a, b) {
  return (await readFile(a)).equals(await readFile(b));
}

export async function install({
  home,
  base = "main",
  bin = "herdr-app",
  upgrade = false,
}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(base) || base === LAYOUT) {
    throw new Error("Choose a different source layout name.");
  }
  const stockFiles = join(home, "mods", "files", "main.js");
  const baseLayout = join(home, "layouts", `${base}.json`);
  const editorTarget = join(home, "mods", EDITOR);
  const filesTarget = join(home, "mods", FILES);
  const layoutTarget = join(home, "layouts", `${LAYOUT}.json`);
  const [source, layout] = await Promise.all([
    readFile(stockFiles, "utf8"),
    readFile(baseLayout, "utf8"),
  ]);
  const integrated = adaptFiles(source);
  const customLayout = adaptLayout(JSON.parse(layout));
  const stage = await mkdtemp(join(home, ".editor-ide-install-"));
  const created = [];
  const replaced = [];
  let backup;
  try {
    const editor = join(stage, EDITOR),
      files = join(stage, FILES),
      layoutStage = join(stage, `${LAYOUT}.json`);
    await cp(join(PROJECT, "mods", EDITOR), editor, {
      recursive: true,
      filter: (path) =>
        basename(path) === EDITOR || EDITOR_FILES.includes(basename(path)),
    });
    await mkdir(files);
    await Promise.all([
      cp(join(editor, "open.js"), join(files, "open.js")),
      cp(join(PROJECT, "mods", FILES, "files.js"), join(files, "files.js")),
      cp(join(PROJECT, "mods", FILES, "icons.js"), join(files, "icons.js")),
      cp(join(PROJECT, "mods", FILES, "panel.js"), join(files, "panel.js")),
      writeFile(join(files, "main.js"), integrated),
      writeFile(join(files, "mod.json"), '{ "place": "none", "focusable": true }\n'),
      writeFile(layoutStage, `${JSON.stringify(customLayout, null, 2)}\n`),
    ]);

    const targets = [
      { from: editor, to: editorTarget, files: EDITOR_FILES },
      { from: files, to: filesTarget, files: FILES_FILES },
      { from: layoutStage, to: layoutTarget },
    ];
    for (const target of targets) {
      target.exists = Boolean(await exists(target.to));
      if (!target.exists) continue;
      const names = target.files ?? [""];
      for (const name of names) {
        const to = join(target.to, name),
          from = join(target.from, name);
        const previous = Boolean(await exists(to));
        if (previous && (await sameFile(from, to))) continue;
        if (!upgrade)
          throw new Error(
            `A different version already exists at ${target.to}. ` +
              "Use --upgrade to back it up and install the new version.",
          );
        if (target.files) (target.changes ??= []).push({ from, to, previous });
      }
    }

    for (const directory of [editor, files]) {
      execFileSync(bin, ["check", directory], {
        env: { ...process.env, HERDR_APP_HOME: home },
        stdio: "inherit",
      });
    }
    const changes = targets
      .flatMap((target) => target.changes ?? [])
      .sort((a, b) => Number(a.previous) - Number(b.previous));
    if (changes.some((change) => change.previous)) {
      backup = await mkdtemp(join(home, ".editor-ide-backup-"));
      for (const change of changes.filter((change) => change.previous)) {
        const directory = join(backup, basename(dirname(change.to)));
        await mkdir(directory, { recursive: true });
        change.backup = join(directory, basename(change.to));
        await cp(change.to, change.backup);
      }
    }
    for (const { from, to, previous, backup: original } of changes) {
      if (previous) {
        await rename(from, to);
        replaced.push({ to, original });
      } else {
        await link(from, to);
        created.push(to);
      }
    }
    for (const target of targets) {
      if (target.exists) continue;
      if (target.files) await rename(target.from, target.to);
      else await link(target.from, target.to);
      created.push(target.to);
    }
    return { layoutTarget, backup };
  } catch (error) {
    for (const { to, original } of replaced.reverse()) await cp(original, to);
    for (const path of created.reverse())
      await rm(path, { force: true, recursive: true });
    throw error;
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
}

async function main() {
  const flags = process.argv.slice(2);
  const args = flags.filter((arg) => arg !== "--upgrade" && arg !== "--atualizar");
  if (args.length > 1 || args[0]?.startsWith("-"))
    throw new Error("Usage: npm run install:herdr -- [source-layout] [--upgrade]");
  const home = resolve(
    process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app"),
  );
  const upgrade = flags.includes("--upgrade") || flags.includes("--atualizar");
  const { layoutTarget, backup } = await install({
    home,
    base: args[0],
    bin: process.env.HERDR_APP_BIN || undefined,
    upgrade,
  });
  console.log(`Layout available at ${layoutTarget}`);
  console.log(`To activate it, run herdr-app do layout.switch --name ${LAYOUT}`);
  if (backup) console.log(`Previous version backed up at ${backup}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
