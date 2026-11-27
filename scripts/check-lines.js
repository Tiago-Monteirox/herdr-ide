import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(await readFile(join(root, ".prettierrc.json"), "utf8"));
const limit = config.printWidth;
const generated = new Set(["gpui-kit.d.ts", "jsconfig.json"]);
const skippedDirectories = new Set([".git", "node_modules"]);

async function sourceFiles(directory) {
  const entries = await readdir(join(root, directory), { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && !skippedDirectories.has(entry.name)) {
        return sourceFiles(path);
      }
      const supported = /\.(js|json|md)$/.test(path) || entry.name === ".gitignore";
      if (entry.isFile() && supported && !generated.has(entry.name)) {
        return [path];
      }
      return [];
    }),
  );
  return files.flat();
}

const files = await sourceFiles("");
for (const path of files.sort()) {
  const text = await readFile(join(root, path), "utf8");
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const length = [...line].length;
    if (length > limit) {
      console.error(`${path}:${index + 1}: ${length} characters (limit: ${limit})`);
      process.exitCode = 1;
    }
  }
}
