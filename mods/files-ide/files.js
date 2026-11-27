import { exec, writeTextFile } from "herdr";

const LIMIT = 150;
const EXCLUDED = [".git", "node_modules", ".venv"];

export const parentPath = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const basename = (path) => path.slice(path.lastIndexOf("/") + 1);
export const joinPath = (root, path) => root.replace(/\/+$/, "") + "/" + path;

export function validateFilename(name) {
  if (!name.trim() || name === "." || name === ".." || /[\/\x00-\x1f]/.test(name)) {
    throw new Error("Enter a valid file name without slashes.");
  }
  return name;
}

export async function searchFiles({ root, machine }, term) {
  if (!root?.startsWith("/"))
    throw new Error("Recursive search requires a Unix directory.");
  const pattern = "*" + term.replace(/[\\*?[\]]/g, "\\$&") + "*";
  const args = ["-H", root, "("];
  for (const name of EXCLUDED) {
    if (args.at(-1) !== "(") args.push("-o");
    args.push("-name", name);
  }
  args.push(")", "-prune", "-o", "-type", "f", "-iname", pattern, "-print0");
  const r = await exec(machine ? "find" : "/usr/bin/find", args, {
    on: machine,
    timeout: 7000,
  });
  const prefix = joinPath(root, "");
  const paths = r.stdout
    .split("\0")
    .slice(0, -1)
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length));
  if (r.code !== 0 && !paths.length)
    throw new Error(
      r.stderr.trim().slice(0, 400) || "Could not search this directory.",
    );
  paths.sort((a, b) => basename(a).localeCompare(basename(b)) || a.localeCompare(b));
  return {
    paths: paths.slice(0, LIMIT),
    limited: paths.length > LIMIT || r.code !== 0,
  };
}

async function localDirectory({ root, machine }, relative) {
  if (machine || !root?.startsWith("/"))
    throw new Error("This action is available for local files on macOS.");
  if (
    relative &&
    relative.split("/").some((p) => !p || p === "." || p === ".." || p.includes("\0"))
  ) {
    throw new Error("Invalid directory.");
  }
  const real = async (directory) => {
    const r = await exec("/bin/pwd", ["-P"], { cwd: directory, timeout: 3000 });
    if (r.code !== 0) throw new Error("Could not access the directory.");
    return r.stdout.replace(/\n$/, "");
  };
  const origin = await real(root);
  const directory = relative ? await real(joinPath(origin, relative)) : origin;
  if (directory !== origin && !directory.startsWith(joinPath(origin, ""))) {
    throw new Error("The directory points outside the root opened in Files.");
  }
  return directory;
}

export async function createFile(target, name) {
  validateFilename(name);
  const directory = await localDirectory(target, target.path);
  await writeTextFile(joinPath(directory, name), "", null);
  // Retorna a grafia do Files para reusar uma aba que já tenha este caminho.
  return joinPath(target.root, target.path ? target.path + "/" + name : name);
}

const TRASH_FILE = [
  'if [ -f "$1" ] || [ -L "$1" ]; then',
  '  exec /usr/bin/trash -s "$1";',
  "fi",
  'printf "%s\n" "The file is no longer available." >&2',
  "exit 1",
].join("\n");

export async function trashFile(target) {
  const name = validateFilename(basename(target.path));
  const directory = await localDirectory(target, parentPath(target.path));
  const r = await exec(
    "/bin/sh",
    ["-c", TRASH_FILE, "files-ide", joinPath(directory, name)],
    { timeout: 5000 },
  );
  if (r.code !== 0)
    throw new Error(
      r.stderr.trim().slice(0, 400) || "Could not move the file to Trash.",
    );
}
