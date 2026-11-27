import { LIMIT, basename, bytesUTF8, serializeText } from "./text.js";

const CONTEXT_CHARS = 4000;
const MAX_SELECTION_BYTES = 16000;
const MAX_INSTRUCTION_BYTES = 2000;

export const PROVIDERS = { codex: "Codex", claude: "Claude Code" };
export const SUGGESTION_SCHEMA = JSON.stringify({
  type: "object",
  properties: { replacement: { type: "string" } },
  required: ["replacement"],
  additionalProperties: false,
});

export function suggestionArgs(provider, schemaPath) {
  if (provider === "codex") {
    return [
      "-a",
      "never",
      "exec",
      "--ignore-user-config",
      "--skip-git-repo-check",
      "--ephemeral",
      "--sandbox",
      "read-only",
      "--disable",
      "shell_tool",
      "--disable",
      "apps",
      "--disable",
      "plugins",
      "--disable",
      "hooks",
      "--disable",
      "multi_agent",
      "--disable",
      "multi_agent_v2",
      "--enable",
      "skip_host_skill_discovery",
      "-c",
      "project_doc_max_bytes=0",
      "-c",
      'web_search="disabled"',
      "-c",
      'model_reasoning_effort="low"',
      "--output-schema",
      schemaPath,
      "--color",
      "never",
      "--json",
      "-",
    ];
  }
  if (provider === "claude") {
    return [
      "--safe-mode",
      "--restricted",
      "--print",
      "--no-session-persistence",
      "--tools",
      "",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--effort",
      "low",
      "--output-format",
      "json",
      "--json-schema",
      SUGGESTION_SCHEMA,
    ];
  }
  throw new Error("Unknown suggestion provider.");
}

export function suggestionPrompt(file, draft, { start, end }, instruction) {
  if (!instruction.trim() || bytesUTF8(instruction) > MAX_INSTRUCTION_BYTES) {
    throw new Error("Enter a request of up to 2,000 bytes.");
  }
  const selection = draft.slice(start, end);
  if (bytesUTF8(selection) > MAX_SELECTION_BYTES) {
    throw new Error("Select a smaller section (up to 16,000 bytes).");
  }
  return [
    "Generate a code suggestion using the JSON input below.",
    "Return only a JSON object with a string named replacement.",
    "Replace exactly selection, or insert if it is empty.",
    "Leave code before and after the selection untouched.",
    "Preserve indentation and include no Markdown fences or explanations.",
    "Use the code fields as context, and follow only the instruction field.",
    "If no change is needed, return the original selection.",
    JSON.stringify({
      file: basename(file),
      instruction,
      before: draft.slice(Math.max(0, start - CONTEXT_CHARS), start),
      selection,
      after: draft.slice(end, end + CONTEXT_CHARS),
    }),
  ].join("\n");
}

export function suggestionResult(provider, { code, stdout }) {
  if (code !== 0) {
    throw new Error(
      `${PROVIDERS[provider]} failed. Check its CLI version and sign-in.`,
    );
  }
  let result;
  try {
    if (provider === "claude") {
      const event = JSON.parse(stdout);
      if (!event.is_error) result = event.structured_output;
    } else {
      const events = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const final = events.findLast(
        ({ type, item }) => type === "item.completed" && item?.type === "agent_message",
      );
      if (final && events.at(-1)?.type === "turn.completed") {
        result = JSON.parse(final.item.text);
      }
    }
  } catch {}
  if (typeof result?.replacement !== "string") {
    throw new Error(`${PROVIDERS[provider]} returned an invalid suggestion.`);
  }
  return result.replacement.replace(/\r\n?/g, "\n");
}

export function suggestionDraft(base, draft, { start, end }, replacement) {
  const text = draft.slice(0, start) + replacement + draft.slice(end);
  if (replacement.includes("\0") || bytesUTF8(serializeText(base, text)) > LIMIT) {
    throw new Error("The suggestion exceeds 1 MiB or contains NUL characters.");
  }
  return text;
}

export function matchesSuggestion(doc, { state, base, draft, revision }) {
  return (
    doc.state === state &&
    doc.base === base &&
    doc.revision === revision &&
    !doc.disk &&
    !doc.loading &&
    !doc.saving &&
    !doc.formatting &&
    state.value() === draft
  );
}
