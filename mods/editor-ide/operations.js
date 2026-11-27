import { appHome, exec, home, readTextFile, writeTextFile } from "herdr";
import { bytesUTF8, LIMIT, prepareText } from "./text.js";
import { formatSteps, toolOutput } from "./format.js";
import {
  SUGGESTION_SCHEMA,
  suggestionArgs,
  suggestionDraft,
  suggestionPrompt,
  suggestionResult,
} from "./suggestions.js";

export async function readDocument({ file, machine }, preview = true) {
  try {
    const original = await readTextFile(file, { on: machine });
    if (original === null)
      return { original, missing: true, error: "The file is no longer on disk." };
    if (original.includes("\0")) return { original: null, error: "Binary file." };
    const style = prepareText(original);
    const readOnlyReason = machine
      ? "Remote file · read-only"
      : style.mixed
        ? "Mixed line endings · read-only"
        : "";
    return { original, ...style, readOnlyReason };
  } catch (error) {
    const detail = errorMessage(error);
    if (/exceeds 1 MiB/i.test(detail)) {
      // A prévia nunca é usada como base de uma gravação.
      if (!machine && preview) {
        try {
          const chunk = await exec("/usr/bin/head", ["-c", "131072", file], {
            timeout: 2000,
          });
          if (chunk.code === 0 && !chunk.stdout.includes("\0")) {
            return {
              original: null,
              tooLarge: true,
              text: chunk.stdout,
              readOnlyReason: "128 KiB preview · file larger than 1 MiB",
            };
          }
        } catch {}
      }
      return { original: null, tooLarge: true, error: "File larger than 1 MiB." };
    }
    return { original: null, error: detail };
  }
}

const WITH_STDIN = 'input=$1; shift; exec "$@" < "$input"';

async function readConfig() {
  const raw = await readTextFile(appHome() + "/editor-ide.json");
  if (!raw) return {};
  try {
    const config = JSON.parse(raw);
    if (config && typeof config === "object" && !Array.isArray(config)) return config;
  } catch {}
  throw new Error("editor-ide.json must contain a valid JSON object.");
}

async function findTool(candidates, directory, localPaths) {
  for (const [command, ...args] of candidates) {
    for (const localPath of localPaths) {
      const executable = localPath + "/" + command;
      const result = await exec("/bin/test", ["-x", executable], { cwd: directory });
      if (result.code === 0) return [executable, ...args];
    }
  }
  for (const [command, ...args] of candidates) {
    const result = await exec(
      "/bin/sh",
      ["-c", 'command -v "$1"', "editor-ide", command],
      { cwd: directory },
    );
    if (result.code === 0) return [command, ...args];
  }
  throw new Error(
    "Tool not found: " + candidates.map(([command]) => command).join(" or ") + ".",
  );
}

async function projectToolPaths(directory, root, family) {
  if (!["python", "javascript", "typescript", "json", "web"].includes(family))
    return [];
  const repo = await exec("/usr/bin/git", ["rev-parse", "--show-toplevel"], {
    cwd: directory,
  }).catch(() => null);
  const rootDir =
    repo?.code === 0 ? repo.stdout.replace(/\r?\n$/, "") : root || directory;
  const boundary =
    directory === rootDir || directory.startsWith(rootDir === "/" ? "/" : rootDir + "/")
      ? rootDir
      : directory;
  const binPath = family === "python" ? ".venv/bin" : "node_modules/.bin";
  const paths = [];
  let current = directory;
  for (;;) {
    paths.push(current.replace(/\/$/, "") + "/" + binPath);
    if (current === boundary) return paths;
    current = current.slice(0, current.lastIndexOf("/")) || "/";
  }
}

export async function formatDocument({ file, root }, text) {
  const { family, steps } = formatSteps(file, await readConfig());
  if (!steps.length) return text;
  const directory = file.slice(0, file.lastIndexOf("/")) || "/";
  const localPaths = await projectToolPaths(directory, root, family);
  const commands = [];
  for (const step of steps)
    commands.push(await findTool(step.candidates, directory, localPaths));
  const temp = await exec("/usr/bin/mktemp", [
    "-d",
    appHome() + "/.editor-ide.XXXXXXXX",
  ]);
  if (temp.code !== 0)
    throw new Error(temp.stderr.trim() || "Could not create a temporary directory.");
  const dir = temp.stdout.replace(/\r?\n$/, "");
  const input = dir + "/input";
  try {
    let output = text,
      staged = null;
    for (const [index, step] of steps.entries()) {
      // Cada ferramenta lê o resultado da etapa anterior, sem gravar no arquivo aberto.
      await writeTextFile(input, output, staged);
      staged = output;
      const result = await exec(
        "/bin/sh",
        ["-c", WITH_STDIN, "editor-ide", input, ...commands[index]],
        { cwd: directory, timeout: 15000 },
      );
      output = toolOutput(step, result, staged);
      if (bytesUTF8(output) > LIMIT || output.includes("\0")) {
        throw new Error("The tool output exceeds 1 MiB or contains NUL characters.");
      }
    }
    return output;
  } finally {
    await exec("/bin/rm", ["-f", input]).catch(() => {});
    await exec("/bin/rmdir", [dir]).catch(() => {});
  }
}

const GIT = [
  "--no-pager",
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.fsmonitor=false",
];
const PATCH = ["--no-ext-diff", "--no-textconv", "--no-color"];

export async function generateSuggestion(file, snapshot, provider, instruction) {
  const { base, draft, range } = snapshot;
  const prompt = suggestionPrompt(file, draft, range, instruction);
  const temp = await exec("/usr/bin/mktemp", ["-d", "-t", "herdr-ide-ai"]);
  if (temp.code !== 0) throw new Error("Could not create a suggestion directory.");
  const cwd = temp.stdout.trim();
  const [input, schema, before, after] = [
    "input",
    "schema.json",
    "draft",
    "suggested",
  ].map((name) => `${cwd}/${name}`);
  try {
    const [command] = await findTool([[provider]], cwd, [
      `${home()}/.local/bin`,
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ]);
    await writeTextFile(input, prompt, null);
    if (provider === "codex") await writeTextFile(schema, SUGGESTION_SCHEMA, null);
    // O agente recebe o trecho por stdin e roda fora do diretório do projeto.
    const result = await exec(
      "/bin/sh",
      [
        "-c",
        WITH_STDIN,
        "herdr-ide-ai",
        input,
        command,
        ...suggestionArgs(provider, schema),
      ],
      { cwd, timeout: 90000 },
    );
    const replacement = suggestionResult(provider, result);
    if (replacement === draft.slice(range.start, range.end)) return null;
    const proposed = suggestionDraft(base, draft, range, replacement);
    await writeTextFile(before, draft, null);
    await writeTextFile(after, proposed, null);
    const diff = await exec(
      "/usr/bin/git",
      [...GIT, "diff", ...PATCH, "--no-index", "--text", "--", "draft", "suggested"],
      { cwd, timeout: 5000 },
    );
    const hunk = diff.stdout.indexOf("\n@@ ");
    if (diff.code !== 1 || hunk < 0) throw new Error("Could not preview the change.");
    const patch = diff.stdout.slice(hunk + 1);
    if (patch.length > 180000 || patch.split("\n").some((line) => line.length > 4000)) {
      throw new Error("The diff is too large to review. Try a smaller change.");
    }
    return { replacement, patch };
  } finally {
    await exec("/bin/rm", ["-f", input, schema, before, after]).catch(() => {});
    await exec("/bin/rmdir", [cwd]).catch(() => {});
  }
}

export async function gitDiff({ file, machine }) {
  const cwd = file.slice(0, file.lastIndexOf("/")) || "/";
  const relativePath = file.slice(file.lastIndexOf("/") + 1);
  const git = (args) =>
    exec(machine ? "git" : "/usr/bin/git", [...GIT, ...args], {
      cwd,
      on: machine,
      timeout: 5000,
    });
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"]);
  const base =
    head.code === 0 ? head : await git(["hash-object", "-t", "tree", "--stdin"]);
  if (base.code !== 0)
    throw new Error(base.stderr.trim() || "Could not determine the diff base.");
  const diff = await git([
    "diff",
    ...PATCH,
    "--no-relative",
    base.stdout.trim(),
    "--",
    relativePath,
  ]);
  if (diff.code !== 0)
    throw new Error(diff.stderr.trim() || "Could not read the diff.");
  if (diff.stdout) return diff.stdout;
  const tracked = await git(["ls-files", "-z", "--", relativePath]);
  if (tracked.code !== 0)
    throw new Error(tracked.stderr.trim() || "The file is outside a Git repository.");
  if (tracked.stdout) return "";
  const untracked = await git([
    "diff",
    "--no-index",
    ...PATCH,
    "--",
    "/dev/null",
    `./${relativePath}`,
  ]);
  if (untracked.code > 1)
    throw new Error(untracked.stderr.trim() || "Could not diff the new file.");
  return untracked.stdout;
}

export async function openExternal(file) {
  const { editor } = await readConfig();
  if (editor != null) {
    if (
      !Array.isArray(editor) ||
      !editor[0] ||
      !editor.every((arg) => typeof arg === "string" && !arg.includes("\0"))
    ) {
      throw new Error("editor-ide.json: editor must be a list of command arguments.");
    }
    const result = await exec(editor[0], [...editor.slice(1), file], { timeout: 5000 });
    if (result.code !== 0)
      throw new Error(result.stderr.trim() || "Could not open the external editor.");
    return;
  }
  const code = await exec("code", ["--reuse-window", file], { timeout: 5000 }).catch(
    () => null,
  );
  if (code?.code === 0) return;
  const app = await exec("/usr/bin/open", ["-b", "com.microsoft.VSCode", file], {
    timeout: 5000,
  });
  if (app.code !== 0) throw new Error(app.stderr.trim() || "Could not open VS Code.");
}

export const errorMessage = (error) => String(error?.message ?? error).slice(0, 800);
