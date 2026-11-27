const program = (name, tone) => ({ asset: "icons/" + name + ".svg", tone });
const chrome = (name, tone) => ({
  asset: "mods/workspace-chrome/" + name + ".svg",
  tone,
});
const symbol = (glyph, tone) => ({ glyph, tone });

const ICONS = {
  folder: { asset: "mods/files/folder.svg", tone: "muted" },
  file: { asset: "mods/files/file.svg", tone: "muted" },
  python: program("python", "ansi4"),
  javascript: program("node", "ansi3"),
  typescript: program("tsc", "ansi4"),
  go: program("go", "ansi6"),
  rust: program("cargo", "ansi1"),
  ruby: program("ruby", "ansi1"),
  java: program("java", "ansi3"),
  lua: program("lua", "ansi5"),
  swift: program("swift", "ansi1"),
  zig: program("zig", "ansi3"),
  git: program("git", "ansi1"),
  docker: program("docker", "ansi6"),
  make: program("make", "ansi3"),
  npm: program("npm", "ansi1"),
  pnpm: program("pnpm", "ansi3"),
  yarn: program("yarn", "ansi4"),
  bun: program("bun", "ansi3"),
  uv: program("uv", "ansi5"),
  poetry: program("poetry", "ansi5"),
  shell: program("shell", "ansi2"),
  markdown: chrome("file-text", "ansi6"),
  config: chrome("settings", "ansi4"),
  sql: chrome("server", "ansi5"),
  archive: chrome("archive", "ansi3"),
  media: chrome("layers", "ansi5"),
  json: symbol("{}", "ansi3"),
  yaml: symbol("!", "ansi5"),
  markup: symbol("<>", "ansi1"),
  style: symbol("#", "ansi6"),
};

const EXTENSIONS = new Map(
  [
    ["python", "py pyi pyw"],
    ["javascript", "js jsx mjs cjs"],
    ["typescript", "ts tsx mts cts"],
    ["go", "go"],
    ["rust", "rs"],
    ["ruby", "rb"],
    ["java", "java class jar"],
    ["lua", "lua"],
    ["swift", "swift"],
    ["zig", "zig"],
    ["shell", "sh bash zsh fish"],
    ["markdown", "md markdown mdx rst adoc"],
    ["config", "toml ini cfg conf properties"],
    ["json", "json jsonc json5"],
    ["yaml", "yaml yml"],
    ["markup", "html htm xml"],
    ["style", "css scss sass less"],
    ["sql", "sql sqlite sqlite3"],
    ["archive", "zip tar gz bz2 xz 7z rar"],
    ["media", "svg png jpg jpeg gif webp avif ico bmp tiff"],
  ].flatMap(([kind, extensions]) => extensions.split(" ").map((ext) => [ext, kind])),
);

const SPECIAL_NAMES = new Map([
  [".flake8", "config"],
  [".editorconfig", "config"],
  [".bashrc", "shell"],
  [".bash_profile", "shell"],
  [".zshrc", "shell"],
  [".zprofile", "shell"],
  ["pyproject.toml", "python"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
  ["package.json", "npm"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["pnpm-workspace.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["readme", "markdown"],
  ["changelog", "markdown"],
  ["license", "markdown"],
]);

export function fileIcon(name, isDirectory = false) {
  if (isDirectory) return ICONS.folder;
  const lower = name.toLowerCase();
  const special = SPECIAL_NAMES.get(lower);
  if (special) return ICONS[special];
  if (/^\.git(ignore|attributes|modules|config|keep)$/.test(lower)) return ICONS.git;
  if (/^\.env(\.|$)/.test(lower)) return ICONS.config;
  if (/^(gnu)?makefile(\.|$)/.test(lower)) return ICONS.make;
  if (/^requirements([.-].*)?\.(txt|in)$/.test(lower)) return ICONS.python;

  const containerFile = /^(dockerfile|containerfile)(\.|$)/;
  const composeFile = /^(docker-compose|compose)([.-].+)?\.ya?ml$/;
  if (
    containerFile.test(lower) ||
    composeFile.test(lower) ||
    lower === ".dockerignore"
  ) {
    return ICONS.docker;
  }
  const extension = /\.([^.]+)$/.exec(lower)?.[1];
  return ICONS[EXTENSIONS.get(extension)] ?? ICONS.file;
}
