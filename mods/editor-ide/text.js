export const LIMIT = 1024 * 1024;
export const MAX_GROUPS = 3;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 40;

export function clampFontSize(size) {
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(size)));
}

export function editorFontSize(preferred, inherited) {
  if (Number.isFinite(preferred) && preferred > 0) return clampFontSize(preferred);
  return Number.isFinite(inherited) && inherited > 0 ? inherited : 14;
}

const GRAMMARS = new Map(
  Object.entries({
    ts: "js",
    tsx: "js",
    mts: "js",
    cts: "js",
    jsx: "js",
    mjs: "js",
    cjs: "js",
    jsonc: "json",
    json5: "json",
    toml: "yaml",
    vue: "html",
    svelte: "html",
    astro: "html",
    scss: "css",
    sass: "css",
    less: "css",
    mdx: "md",
    markdown: "md",
    fish: "sh",
    zsh: "sh",
    kt: "java",
    kts: "java",
    gradle: "groovy",
    pyi: "py",
  }),
);

export const basename = (path) => path.split(/[\\/]/).pop();
export const extension = (path) =>
  /\.([^.]+)$/.exec(basename(path).toLowerCase())?.[1] ?? "";

// Os painéis salvos pelo Herdr ainda podem carregar as propriedades da primeira versão.
export function normalizeRequest(data) {
  if (!data) return null;
  return {
    id: data.id,
    file: data.file ?? data.arquivo,
    root: data.root ?? data.raiz,
    machine: data.machine ?? data.maquina ?? null,
  };
}

export function normalizeSession(data) {
  if (!data) return null;
  const previousFiles = data.files ?? data.arquivos;
  const groups = Array.isArray(data.groups)
    ? data.groups
    : [{ active: data.active ?? data.ativo, files: previousFiles }];
  const normalized = groups
    .filter((group) => Array.isArray(group?.files))
    .slice(0, MAX_GROUPS)
    .map((group) => ({
      active: group.active ?? 0,
      files: group.files.map(normalizeRequest),
      weight: Number.isFinite(group.weight) && group.weight > 0 ? group.weight : 1,
    }));
  if (!normalized.length) return null;
  return {
    initialId: data.initialId ?? data.inicio ?? null,
    lastSeen: data.lastSeen ?? data.visto ?? 0,
    activeGroup: data.activeGroup ?? 0,
    groups: normalized,
  };
}

export function minimumColumnWidth(width, count) {
  return Math.max(1, Math.min(112, Math.floor(width / (count + 1))));
}

export function columnWidths(width, weights) {
  const minimum = minimumColumnWidth(width, weights.length);
  const sizes = Array(weights.length).fill(minimum);
  let available = width;
  let remaining = weights.map((weight, index) => ({ weight, index }));
  // Mantém a razão entre as colunas que ainda podem ceder espaço.
  while (remaining.length) {
    const total = remaining.reduce((sum, column) => sum + column.weight, 0);
    const flexible = remaining.filter(
      (column) => (available * column.weight) / total >= minimum,
    );
    if (flexible.length === remaining.length) {
      for (const column of flexible)
        sizes[column.index] = (available * column.weight) / total;
      break;
    }
    available -= minimum * (remaining.length - flexible.length);
    remaining = flexible;
  }
  return sizes;
}

export function diffLines(text) {
  let inHunk = false;
  return text.split("\n").map((line) => {
    if (line.startsWith("diff --git ")) inHunk = false;
    if (line.startsWith("@@")) {
      inHunk = true;
      return { text: line, kind: "meta" };
    }
    if (!inHunk) return { text: line, kind: "meta" };
    return {
      text: line,
      kind: line[0] === "+" ? "addition" : line[0] === "-" ? "removal" : "context",
    };
  });
}

export function language(path) {
  const file = basename(path).toLowerCase();
  if (/^(gnu)?makefile$/.test(file)) return "makefile";
  if (/^dockerfile(\.|$)/.test(file)) return "sh";
  const ext = extension(path);
  return GRAMMARS.get(ext) ?? (ext || "text");
}

export function bytesUTF8(text) {
  let bytes = 0;
  for (const character of text) {
    const value = character.codePointAt(0);
    bytes += value < 0x80 ? 1 : value < 0x800 ? 2 : value < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export function prepareText(original) {
  const hasCRLF = original.includes("\r\n");
  const text = original.replace(/\r\n/g, "\n");
  const mixed = text.includes("\r") || (hasCRLF && /(^|[^\r])\n/.test(original));
  return { text: mixed ? original : text, hasCRLF, mixed };
}

export function serializeText(doc, text) {
  return doc.hasCRLF ? text.replace(/\r?\n/g, "\r\n") : text;
}

export function lineOffset(text, input) {
  const parts = /^\s*(\d+)(?:\s*:\s*(\d+))?\s*$/.exec(input);
  if (!parts || Number(parts[1]) < 1 || Number(parts[2] ?? 1) < 1) return null;
  let start = 0;
  for (let line = 1; line < Number(parts[1]); line++) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) break;
    start = newline + 1;
  }
  const newline = text.indexOf("\n", start);
  const segment = text.slice(start, newline < 0 ? undefined : newline);
  let remaining = Number(parts[2] ?? 1) - 1;
  for (const character of segment) {
    if (remaining-- < 1) break;
    start += character.length;
  }
  return start;
}

export function findMatch(text, term, selection, previous = false) {
  if (!term) return null;
  const index = previous
    ? selection.start > 0
      ? text.lastIndexOf(term, selection.start - 1)
      : -1
    : text.indexOf(term, selection.end);
  const start =
    index >= 0 ? index : previous ? text.lastIndexOf(term) : text.indexOf(term);
  return start < 0 ? null : { start: start, end: start + term.length };
}

export function replaceLiteral(base, text, term, replacement, range = null) {
  if (!term) return { text, count: 0 };
  let count = 0;
  if (range) {
    count = Number(text.slice(range.start, range.end) === term);
  } else {
    for (let index = text.indexOf(term); index >= 0; ) {
      count++;
      index = text.indexOf(term, index + term.length);
    }
  }
  if (!count || term === replacement) return { text, count: 0 };
  const size = (value) => bytesUTF8(serializeText(base, value));
  const projected = size(text) + count * (size(replacement) - size(term));
  if (projected > LIMIT || replacement.includes("\0")) {
    throw new Error("Text must be 1 MiB or less and contain no NUL characters.");
  }
  const output = range
    ? text.slice(0, range.start) + replacement + text.slice(range.end)
    : text.replaceAll(term, () => replacement);
  return { text: output, count };
}

export function indentation(path, text) {
  const sample = text.slice(0, 20000);
  const pattern = /^(\t+| +)\S/gm;
  let tab = 0,
    two = 0,
    four = 0;
  for (const line of sample.matchAll(pattern)) {
    const start = line[1];
    if (start[0] === "\t") tab++;
    else if (start.length === 2) two++;
    else if (start.length === 4) four++;
  }
  const ext = extension(path);
  return {
    tab_size: four > two || (two === four && /^(py|pyi|rs)$/.test(ext)) ? 4 : 2,
    hard_tabs: tab > two + four || ext === "go",
  };
}
