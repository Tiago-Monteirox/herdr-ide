import { extension } from "./text.js";

const JAVASCRIPT = /^(js|jsx|mjs|cjs)$/;
const TYPESCRIPT = /^(ts|tsx|mts|cts)$/;
const PYTHON = /^pyi?$/;
const JSON_EXT = /^json[5c]?$/;
const WEB =
  /^(css|scss|less|md|mdx|markdown|ya?ml|html?|vue|svelte|astro|graphql|gql)$/;

export function formatFamily(file) {
  const ext = extension(file);
  if (PYTHON.test(ext)) return "python";
  if (JAVASCRIPT.test(ext)) return "javascript";
  if (TYPESCRIPT.test(ext)) return "typescript";
  if (JSON_EXT.test(ext)) return "json";
  if (WEB.test(ext)) return "web";
  if (/^(sh|bash|zsh)$/.test(ext)) return "shell";
  return ext;
}

function formatterCandidates(file, family) {
  if (["javascript", "typescript", "json", "web"].includes(family)) {
    return [
      ["prettier", "--stdin-filepath", file],
      ["biome", "format", "--stdin-file-path=" + file],
    ];
  }
  const tools = new Map([
    [
      "python",
      [
        ["ruff", "format", "--stdin-filename", file, "-"],
        ["black", "-q", "--stdin-filename", file, "-"],
      ],
    ],
    ["go", [["gofmt"]]],
    ["rs", [["rustfmt", "--emit", "stdout", "--edition", "2021"]]],
    ["shell", [["shfmt", "-filename", file]]],
    ["swift", [["swift-format"]]],
    ["lua", [["stylua", "--stdin-filepath", file, "-"]]],
    ["toml", [["taplo", "fmt", "-"]]],
  ]);
  return tools.get(family) ?? [];
}

function readOptionList(value, validItem, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || !value.every(validItem)) {
    throw new Error(label + " must be a non-empty list of valid values.");
  }
  return value;
}

function lintStep(file, family, option) {
  if (!option || typeof option !== "object" || Array.isArray(option)) {
    throw new Error("lint must specify a supported tool.");
  }
  if (family === "python" && option.tool === "ruff") {
    const rules = readOptionList(
      option.rules,
      (rule) => typeof rule === "string" && /^(ALL|[A-Z][A-Z0-9]*)$/.test(rule),
      "Ruff rules",
    );
    const args = [
      "ruff",
      "check",
      "--fix-only",
      "--no-unsafe-fixes",
      "--stdin-filename",
      file,
    ];
    if (rules.length) args.push("--select", rules.join(","));
    return { candidates: [[...args, "-"]] };
  }
  if (["javascript", "typescript"].includes(family) && option.tool === "eslint") {
    const allowedTypes = ["problem", "suggestion", "layout", "directive"];
    const fixTypes = readOptionList(
      option.fixTypes,
      (type) => allowedTypes.includes(type),
      "ESLint fix types",
    );
    const args = [
      "eslint",
      "--fix-dry-run",
      "--stdin",
      "--stdin-filename",
      file,
      "--format",
      "json",
      "--exit-on-fatal-error",
    ];
    for (const type of fixTypes) args.push("--fix-type", type);
    return { candidates: [args], eslint: true };
  }
  throw new Error("Unsupported lint tool for " + (family || "this file type") + ".");
}

export function formatSteps(file, config = {}) {
  const family = formatFamily(file);
  const settings = config.format ?? {};
  if (typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("format must be an object keyed by language.");
  }
  const option = Object.hasOwn(settings, family) ? settings[family] : {};
  if (!option || typeof option !== "object" || Array.isArray(option)) {
    throw new Error("Format settings for " + family + " must be an object.");
  }
  const defaultFormatters = formatterCandidates(file, family);
  const formatter = option.formatter ?? "auto";
  const formatters =
    formatter === "auto"
      ? defaultFormatters
      : defaultFormatters.filter(([name]) => name === formatter);
  if (!formatters.length && formatter !== "auto" && formatter !== "none") {
    throw new Error(
      "Unsupported formatter for " + (family || "this file type") + ": " + formatter,
    );
  }

  const steps = [];
  if (option.lint != null) steps.push(lintStep(file, family, option.lint));
  if (formatters.length) steps.push({ candidates: formatters });
  if (!steps.length && formatter === "auto")
    throw new Error("No formatter is available for this file type.");
  return { family, steps };
}

export function toolOutput(step, result, input) {
  if (step.eslint && (result.code === 0 || result.code === 1)) {
    let data;
    try {
      data = JSON.parse(result.stdout)?.[0];
    } catch {}
    if (!data || typeof data.filePath !== "string" || !Array.isArray(data.messages)) {
      throw new Error("ESLint returned an invalid result.");
    }
    const fatal = data.messages.find((message) => message.fatal);
    if (fatal || data.fatalErrorCount)
      throw new Error(fatal?.message ?? "ESLint could not parse the file.");
    return typeof data.output === "string" ? data.output : input;
  }
  if (result.code !== 0)
    throw new Error(
      result.stderr.trim().slice(0, 800) || "The tool exited with an error.",
    );
  return result.stdout;
}
