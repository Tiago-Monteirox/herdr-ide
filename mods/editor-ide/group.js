import { div, svg } from "gpui-kit";
import {
  Button,
  Editor,
  EditorState,
  Input,
  InputState,
  Scrollbar,
  TextView,
  h_flex,
  v_flex,
  v_virtual_list,
} from "gpui-base";
import { notify, settings, theme, writeTextFile } from "herdr";
import {
  openExternal,
  generateSuggestion,
  gitDiff,
  formatDocument,
  readDocument,
  errorMessage,
} from "./operations.js";
import {
  LIMIT,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  basename,
  bytesUTF8,
  diffLines,
  extension,
  findMatch,
  indentation,
  language,
  lineOffset,
  replaceLiteral,
  serializeText,
} from "./text.js";
import { matchesSuggestion, PROVIDERS } from "./suggestions.js";

const SEARCH_ICON = "mods/workspace-chrome/search.svg";
const RELOAD_ICON = "frame/settings/refresh.svg";
const FORMAT_ICON = "mods/workspace-chrome/square-pen.svg";
const DIFF_ICON = "mods/workspace-chrome/git-compare.svg";
const isDirty = (doc) =>
  Boolean(
    doc?.state && !doc.base.readOnlyReason && doc.state.value() !== doc.base.text,
  );
const markdown = (doc) => /^(md|markdown|mdx)$/.test(extension(doc.file));
const isWritable = (disk) => typeof disk?.original === "string" && !disk.readOnlyReason;
const canReplace = (doc) =>
  Boolean(
    doc?.state &&
    !doc.base.readOnlyReason &&
    !doc.loading &&
    !doc.saving &&
    !doc.formatting,
  );
const sameDisk = (a, b) =>
  a?.original === b.original &&
  a?.readOnlyReason === b.readOnlyReason &&
  a?.error === b.error;
const canSuggest = (doc) =>
  Boolean(
    doc?.state &&
    !doc.base.readOnlyReason &&
    !doc.machine &&
    !doc.disk &&
    !doc.loading &&
    !doc.saving &&
    !doc.formatting &&
    !doc.suggesting,
  );

function setComparisonPatch(comparison, patch) {
  comparison.patch = patch;
  comparison.lines = diffLines(patch);
  comparison.maxColumns = comparison.lines.reduce(
    (max, line) => Math.max(max, line.text.length),
    0,
  );
}

export class EditorGroup {
  constructor(host, id, cx) {
    this.host = host;
    this.id = id;
    this.handle = cx.focus_handle();
    this.docs = [];
    this.sample = 0;
    this.weight = 1;
  }

  get wrap() {
    return this.host.wrap;
  }

  newDocument({ file, root, machine = null }) {
    const doc = { file, root, machine, group: this, revision: 0, mode: "code" };
    this.docs.push(doc);
    return doc;
  }

  snapshot() {
    return {
      active: this.docs.indexOf(this.doc),
      files: this.docs.map(({ file, root, machine }) => ({ file, root, machine })),
      weight: this.weight,
    };
  }

  remove(doc, cx) {
    const index = this.docs.indexOf(doc);
    if (index < 0) return;
    this.docs.splice(index, 1);
    if (this.doc === doc)
      this.select(this.docs[Math.min(index, this.docs.length - 1)], cx);
  }

  release() {
    this.closeField();
    this.closeComparison();
    this.handle.release();
  }

  select(doc, cx) {
    if (this.doc !== doc) {
      this.closeField();
      this.closeComparison();
      this.fontControls = false;
      this.confirmation = null;
      this.doc = doc;
    }
    if (doc && !doc.base && !doc.loading) this.reload(doc, cx);
    else this.focusLater(cx);
    this.host.persist();
    cx.notify();
  }

  focusEditor() {
    if (this.field && !this.field.selection) this.field.input.focus();
    else if (!this.comparison && this.doc?.state && this.doc.mode === "code")
      this.doc.state.focus();
    else this.handle.focus();
  }

  focusLater(cx) {
    cx.timer.after(16, () => {
      if (this.host.activeGroup === this && this.host.hasFocus()) this.focusEditor();
    });
  }

  createState(doc, text, readOnly = false, token = language(doc.file)) {
    const t = theme(),
      font = settings();
    const state = EditorState.new({
      language: token,
      value: text,
      readonly: readOnly,
      soft_wrap: this.wrap,
      font_family: font.font_family,
      font_size: font.font_size,
      ...indentation(doc.file, text),
      syntax: {
        keyword: t.ansi5,
        string: t.ansi2,
        comment: t.dim,
        function: t.ansi4,
        type: t.ansi3,
        number: t.ansi6,
        constant: t.ansi6,
        boolean: t.ansi6,
      },
    });
    state.on("focus", (_event, cx) => this.host.activateGroup(doc.group, cx));
    if (!readOnly)
      state.on("change", (_event, cx) => {
        const dirty = isDirty(doc);
        const field = doc.group.doc === doc ? doc.group.field : null;
        if (field?.replaceStatus && field.replaceStatus.draft !== state.value()) {
          field.replaceStatus = null;
          cx.notify();
        }
        if (dirty !== doc.dirty || doc.mode === "markdown") {
          doc.dirty = dirty;
          cx.notify();
        }
      });
    return state;
  }

  applyDisk(doc, disk) {
    const readonly = Boolean(disk.readOnlyReason);
    if (
      doc.state &&
      typeof disk.text === "string" &&
      Boolean(doc.base?.readOnlyReason) === readonly
    ) {
      const cursor = Math.min(doc.state.selected_range().start, disk.text.length);
      doc.state.set_value(disk.text);
      doc.state.set_selected_range({ start: cursor, end: cursor });
    } else {
      doc.state?.release();
      doc.state =
        typeof disk.text === "string"
          ? this.createState(doc, disk.text, readonly)
          : null;
    }
    doc.base = disk;
    if (!doc.state) doc.mode = "code";
    doc.disk = null;
    doc.dirty = false;
  }

  reload(doc, cx) {
    if (!doc || doc.loading || doc.saving || doc.formatting) return;
    const state = doc.state;
    const draft = state?.value();
    const revision = ++doc.revision;
    doc.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const disk = await readDocument(doc);
      doc.loading = false;
      if (!this.docs.includes(doc) || revision !== doc.revision) return;
      if (state && state.value() !== draft) {
        this.warn("The draft changed during reload and was kept.");
      } else if (disk.error && state && isDirty(doc)) {
        doc.disk = disk;
        this.warn(disk.error);
      } else {
        this.applyDisk(doc, disk);
        if (this.doc === doc && !state) this.focusLater(cx);
      }
      cx.notify();
    });
  }

  pollDocuments(cx) {
    const now = Date.now();
    if (this.doc && now - (this.doc.lastRead ?? 0) > (this.doc.machine ? 5000 : 1100)) {
      this.observe(this.doc, cx, now);
    }
    if (this.docs.length < 2 || this.sample++ % 4 !== 0) return;
    const otherDocs = this.docs.filter(
      (doc) => doc !== this.doc && doc.state && !doc.machine,
    );
    const doc = otherDocs[Math.floor(this.sample / 4) % otherDocs.length];
    if (doc) this.observe(doc, cx, now);
  }

  observe(doc, cx, now) {
    if (!doc.base || doc.observing || doc.loading || doc.saving || doc.formatting)
      return;
    doc.lastRead = now;
    doc.observing = true;
    const revision = doc.revision;
    cx.spawn(async (cx) => {
      const disk = await readDocument(doc, false);
      doc.observing = false;
      if (revision !== doc.revision || !this.docs.includes(doc)) return;
      this.receiveDisk(doc, disk, cx);
    });
  }

  receiveDisk(doc, disk, cx) {
    if (sameDisk(doc.base, disk)) {
      if (!doc.disk) return;
      doc.disk = null;
    } else if (isDirty(doc)) {
      if (sameDisk(doc.disk, disk)) return;
      doc.disk = disk;
    } else if (doc.base.tooLarge && disk.tooLarge && !disk.text) {
      return;
    } else if (disk.tooLarge && !disk.text) {
      this.reload(doc, cx);
      return;
    } else {
      this.applyDisk(doc, disk);
    }
    cx.notify();
  }

  save(doc, cx, overwrite = null) {
    if (
      !doc?.state ||
      doc.base.readOnlyReason ||
      doc.saving ||
      doc.loading ||
      doc.formatting
    )
      return;
    if (!isDirty(doc)) return;
    if (!overwrite && doc.disk)
      return this.warn("The file changed on disk. Review the conflict before saving.");
    const text = doc.state.value(),
      original = serializeText(doc.base, text);
    if (bytesUTF8(original) > LIMIT || original.includes("\0")) {
      return this.warn("Text must be 1 MiB or less and contain no NUL characters.");
    }
    const expected = overwrite ? overwrite.original : doc.base.original;
    ++doc.revision;
    doc.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(doc.file, original, expected);
        doc.base = { ...doc.base, original, text };
        doc.disk = null;
        doc.dirty = isDirty(doc);
      } catch (error) {
        const disk = await readDocument(doc, false);
        if (!sameDisk(doc.base, disk)) doc.disk = disk;
        this.warn(`File not saved. ${errorMessage(error)}`);
      } finally {
        doc.saving = false;
        cx.notify();
      }
    });
  }

  formatDocument(doc, cx) {
    if (
      !doc?.state ||
      doc.base.readOnlyReason ||
      doc.saving ||
      doc.formatting ||
      doc.loading
    )
      return;
    const state = doc.state,
      text = state.value();
    doc.formatting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const output = await formatDocument(doc, text);
        if (!this.docs.includes(doc) || doc.state !== state || state.value() !== text) {
          return this.warn("The draft changed during formatting. Run Format again.");
        }
        if (output !== text) {
          const cursor = Math.min(state.selected_range().start, output.length);
          state.set_selected_range({ start: 0, end: text.length });
          state.replace(output);
          state.set_selected_range({ start: cursor, end: cursor });
          doc.dirty = isDirty(doc);
        }
      } catch (error) {
        this.warn(errorMessage(error));
      } finally {
        doc.formatting = false;
        cx.notify();
      }
    });
  }

  warn(body) {
    notify({ title: "Code Editor", body, level: "warning" });
  }

  closeDocument(doc, cx, confirmed = false) {
    if (doc.saving || doc.formatting) return;
    if (isDirty(doc) && !confirmed) {
      this.select(doc, cx);
      return this.confirm(
        "Discard the draft and close this tab?",
        () => this.closeDocument(doc, cx, true),
        cx,
      );
    }
    doc.state?.release();
    this.remove(doc, cx);
    if (!this.docs.length && this.host.groups.length === 1) this.host.closePane();
    else this.host.persist();
    cx.notify();
  }

  confirm(text, action, cx) {
    this.confirmation = { text, action };
    cx.notify();
  }

  toggleMarkdown(doc, cx) {
    if (!doc?.state || !markdown(doc)) return;
    this.closeField();
    this.closeComparison();
    doc.mode = doc.mode === "markdown" ? "code" : "markdown";
    this.focusLater(cx);
    cx.notify();
  }

  openField(kind, cx) {
    if (!this.doc?.state) return;
    if (kind === "suggestion" && !canSuggest(this.doc)) return;
    if (this.field?.kind === kind) return this.field.input.focus();
    this.doc.mode = "code";
    this.closeComparison();
    this.closeField();
    const placeholder = {
      search: "Find in file",
      line: "Line or line:column",
      suggestion: "Describe the change",
    }[kind];
    const input = InputState.new({ placeholder });
    this.field = { kind, input, error: "", selection: null };
    if (kind === "suggestion") {
      const { state, base, revision } = this.doc;
      this.field.snapshot = {
        state,
        base,
        revision,
        draft: state.value(),
        range: state.selected_range(),
      };
    } else input.on("submit", (event, cx) => this.useField(cx, event.shift));
    input.on("change", (_event, cx) => {
      if (this.field?.input !== input) return;
      this.field.error = "";
      this.field.selection = null;
      this.field.replaceStatus = null;
      cx.notify();
    });
    this.focusLater(cx);
    cx.notify();
  }

  useField(cx, previous = false) {
    const field = this.field,
      state = this.doc?.state;
    if (!field || !state) return;
    const text = state.value(),
      input = field.input.value();
    if (field.kind === "line") {
      const at = lineOffset(text, input);
      if (at === null) field.error = "Use line or line:column.";
      else {
        state.set_selected_range({ start: at, end: at });
        this.closeField();
        state.focus();
      }
    } else {
      if (!input) return;
      field.replaceStatus = null;
      const cursor = state.selected_range();
      const origin = field.selection || { start: cursor.start, end: cursor.start };
      const result = findMatch(text, input, origin, previous);
      if (!result) field.error = "No matches";
      else {
        state.set_selected_range(result);
        state.focus();
        field.selection = result;
        field.error = "";
      }
    }
    cx.notify();
  }

  closeField() {
    this.field?.input.release();
    this.field?.replaceInput?.release();
    this.field = null;
  }

  showReplace(open, cx) {
    if (open && !canReplace(this.doc)) return;
    if (this.field?.kind !== "search") this.openField("search", cx);
    const field = this.field;
    if (!field) return;
    if (open) {
      if (!field.replaceInput) {
        field.replaceInput = InputState.new({ placeholder: "Replace with" });
        field.replaceInput.on("submit", (_event, cx) => this.replaceMatches(false, cx));
        field.replaceInput.on("change", (_event, cx) => {
          if (this.field !== field) return;
          field.error = "";
          field.replaceStatus = null;
          cx.notify();
        });
      }
    } else {
      field.replaceInput?.release();
      field.replaceInput = null;
    }
    field.error = "";
    field.replaceStatus = null;
    cx.timer.after(16, () => {
      if (this.field !== field || !this.host.hasFocus()) return;
      const input = field.input.value()
        ? (field.replaceInput ?? field.input)
        : field.input;
      input.focus();
    });
    cx.notify();
  }

  replaceMatches(all, cx) {
    const { doc, field } = this;
    if (!field?.replaceInput || !canReplace(doc)) return;
    const state = doc.state;
    const term = field.input.value();
    const replacement = field.replaceInput.value().replace(/\r\n?/g, "\n");
    field.error = "";
    field.replaceStatus = null;
    try {
      if (!term) throw new Error("Enter text to find.");
      if (term === replacement) throw new Error("Replacement matches the search text.");
      const text = state.value();
      const cursor = state.selected_range();
      let range = null;
      if (!all) {
        range =
          text.slice(cursor.start, cursor.end) === term
            ? cursor
            : findMatch(text, term, cursor);
        if (!range) throw new Error("No matches");
      }
      const { text: output, count } = replaceLiteral(
        doc.base,
        text,
        term,
        replacement,
        range,
      );
      if (!count) throw new Error("No matches");

      state.set_selected_range(range ?? { start: 0, end: text.length });
      state.replace(range ? replacement : output);
      const caret = range
        ? range.start + replacement.length
        : Math.min(cursor.start, output.length);
      const origin = { start: caret, end: caret };
      const next = range && findMatch(output, term, origin);
      field.selection =
        next && (next.start < range.start || next.start >= caret) ? next : null;
      state.set_selected_range(field.selection ?? origin);
      state.focus();
      doc.dirty = isDirty(doc);
      field.replaceStatus = { count, draft: output };
    } catch (error) {
      field.error = errorMessage(error);
    }
    cx.notify();
  }

  closeComparison() {
    this.comparison?.state?.release();
    this.comparison = null;
  }

  showDisk(doc, cx) {
    this.closeField();
    this.closeComparison();
    const disk = doc.disk;
    if (!disk) return;
    this.comparison = {
      title: "On-disk version",
      state:
        typeof disk.text === "string" ? this.createState(doc, disk.text, true) : null,
      message: disk.error || disk.readOnlyReason,
    };
    this.handle.focus();
    cx.notify();
  }

  showDiff(doc, cx) {
    this.closeField();
    this.closeComparison();
    const comparison = { title: "Git Diff · saved file", message: "Loading diff…" };
    this.comparison = comparison;
    this.handle.focus();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const diff = await gitDiff(doc);
        if (comparison !== this.comparison) return;
        if (diff) {
          setComparisonPatch(comparison, diff.slice(0, 180000));
          comparison.message = diff.length > 180000 ? "Diff truncated." : "";
        } else comparison.message = "No Git changes for this file.";
      } catch (error) {
        comparison.message = errorMessage(error);
      }
      cx.notify();
    });
  }

  requestSuggestion(provider, cx) {
    const { field, doc } = this;
    if (field?.kind !== "suggestion" || !canSuggest(doc)) return;
    const instruction = field.input.value().trim();
    if (!instruction) {
      field.error = "Describe the change first.";
      cx.notify();
      return;
    }
    const { snapshot } = field;
    if (!matchesSuggestion(doc, snapshot)) {
      this.closeField();
      this.focusLater(cx);
      cx.notify();
      return this.warn("The draft or file changed. Request a new suggestion.");
    }
    this.closeField();
    const comparison = {
      title: `${PROVIDERS[provider]} suggestion`,
      message: "Generating suggestion…",
      suggestion: true,
    };
    this.comparison = comparison;
    doc.suggesting = true;
    this.handle.focus();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await generateSuggestion(
          doc.file,
          snapshot,
          provider,
          instruction,
        );
        if (this.comparison !== comparison) return;
        if (!matchesSuggestion(doc, snapshot)) {
          comparison.message = "The draft or file changed. Request a new suggestion.";
        } else if (!result) comparison.message = "The agent suggested no changes.";
        else {
          setComparisonPatch(comparison, result.patch);
          comparison.edit = { doc, snapshot, replacement: result.replacement };
          comparison.message = "";
        }
      } catch (error) {
        comparison.message = errorMessage(error);
      } finally {
        doc.suggesting = false;
        cx.notify();
      }
    });
  }

  applySuggestion(comparison, cx) {
    if (this.comparison !== comparison || !comparison.edit) return;
    const { doc, snapshot, replacement } = comparison.edit;
    if (this.doc !== doc || !matchesSuggestion(doc, snapshot)) {
      comparison.edit = null;
      comparison.message = "The draft or file changed. Request a new suggestion.";
      return cx.notify();
    }
    snapshot.state.set_selected_range(snapshot.range);
    snapshot.state.replace(replacement);
    doc.dirty = isDirty(doc);
    this.closeComparison();
    this.focusLater(cx);
    cx.notify();
  }

  handleKey(event, cx) {
    const doc = this.doc;
    const { key, modifiers: m } = event;
    const shortcut = (m.platform || m.control) && !m.alt && !m.shift;
    if (
      m.platform &&
      !m.control &&
      !m.alt &&
      !m.shift &&
      (key === "\\" || key === "backslash")
    ) {
      this.host.splitGroup(this, cx);
    } else if (
      m.platform &&
      m.alt &&
      !m.control &&
      ["=", "+", "plus", "equal"].includes(key)
    ) {
      this.host.changeFontSize(1, cx);
    } else if (m.platform && m.alt && !m.control && ["-", "minus"].includes(key)) {
      this.host.changeFontSize(-1, cx);
    } else if (m.platform && m.alt && !m.control && !m.shift && key === "0") {
      this.host.resetFontSize(cx);
    } else if (shortcut && key === "s") this.save(doc, cx);
    else if (shortcut && key === "f") this.openField("search", cx);
    else if (m.platform && m.alt && !m.control && !m.shift && key === "f")
      this.showReplace(true, cx);
    else if (
      m.platform &&
      !m.alt &&
      !m.control &&
      key === "g" &&
      this.field?.kind === "search"
    ) {
      this.useField(cx, m.shift);
    } else if (m.control && !m.shift && !m.alt && !m.platform && key === "g")
      this.openField("line", cx);
    else if (m.platform && m.shift && !m.alt && !m.control && key === "v")
      this.toggleMarkdown(doc, cx);
    else if (m.platform && m.shift && !m.alt && !m.control && key === "i")
      this.openField("suggestion", cx);
    else if (m.alt && !m.control && !m.platform && !m.shift && key === "z")
      this.host.toggleWrap(cx);
    else if (m.alt && m.shift && !m.control && !m.platform && key === "f")
      this.formatDocument(doc, cx);
    else if (
      key === "escape" &&
      (this.field || this.comparison || this.confirmation || this.fontControls)
    ) {
      this.closeField();
      this.closeComparison();
      this.confirmation = null;
      this.fontControls = false;
      this.focusLater(cx);
      cx.notify();
    } else return;
    cx.stop_propagation();
  }

  button(id, label, handler, t, highlighted = false) {
    return div()
      .id(id)
      .h(25)
      .px(7)
      .flex_none()
      .flex()
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .bg(highlighted ? t.selected : t.raised)
      .text_color(highlighted ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        handler(cx);
      })
      .child(label);
  }

  editor(state) {
    // Troca apenas o estilo, sem recriar o estado nativo nem perder o histórico.
    return Editor.new(state)
      .text_size(this.host.fontSize)
      .pl(6)
      .flex_1()
      .min_h(0)
      .w_full();
  }

  iconButton(t, id, label, icon, handler, active = false) {
    return Button.new(id)
      .size(25)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .bg(active ? t.selected : t.background)
      .text_color(active ? t.foreground : t.muted)
      .hover((style) => style.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label)
      .tooltip(label)
      .cursor_pointer()
      .on_click((_event, cx) => handler(cx))
      .child(icon);
  }

  renderDiff(comparison, t) {
    const font = settings();
    const size = this.host.fontSize;
    const height = Math.ceil(size * 1.6);
    return div()
      .flex_1()
      .min_h(0)
      .relative()
      .font_family(font.font_family || "Menlo")
      .text_size(size)
      .child(
        div()
          .id("ide-diff-scroll")
          .size_full()
          .overflow_x_scrollbar()
          .child(
            div()
              .w_full()
              .min_w(
                Math.max(240, Math.min(comparison.maxColumns, 4000) * size * 0.68 + 20),
              )
              .h_full()
              .child(
                v_virtual_list(
                  "ide-diff-lines",
                  comparison.lines.length,
                  height,
                  (index) => String(index),
                  (range) =>
                    comparison.lines
                      .slice(range.start, range.end)
                      .map(({ text, kind }) => {
                        const color =
                          kind === "addition"
                            ? t.ansi2
                            : kind === "removal"
                              ? t.ansi1
                              : null;
                        return div()
                          .w_full()
                          .h(height)
                          .px(8)
                          .flex()
                          .items_center()
                          .truncate()
                          .text_color(color ?? (kind === "meta" ? t.dim : t.foreground))
                          .when(Boolean(color), (element) => element.bg(color + "18"))
                          .child(text.slice(0, 4000));
                      }),
                ).size_full(),
              ),
          ),
      )
      .child(
        Scrollbar.vertical("ide-diff-lines")
          .viewport_from_layout()
          .absolute()
          .inset_0(),
      );
  }

  toolbar(t, doc) {
    const button = (id, text, action, active) =>
      this.button(id, text, action, t, active);
    const buttons = [];
    if (doc.state) {
      if (doc.dirty && !doc.saving && !doc.formatting) {
        buttons.push(button("ide-save", "Save ⌘S", (cx) => this.save(doc, cx), true));
      }
      buttons.push(
        this.iconButton(
          t,
          "ide-find",
          "Find in file (⌘F)",
          svg(SEARCH_ICON).size(14),
          (cx) => this.openField("search", cx),
          this.field?.kind === "search",
        ),
      );
      buttons.push(
        this.iconButton(
          t,
          "ide-font-size",
          "Editor text size",
          div().font_semibold().child("Aa"),
          (cx) => {
            this.fontControls = !this.fontControls;
            cx.notify();
          },
          this.fontControls,
        ),
      );
      if (!doc.base.readOnlyReason && !doc.formatting && !doc.saving) {
        buttons.push(
          this.iconButton(
            t,
            "ide-format",
            "Format document (⇧⌥F)",
            svg(FORMAT_ICON).size(14),
            (cx) => this.formatDocument(doc, cx),
          ),
        );
      }
      if (!doc.base.readOnlyReason && !doc.machine) {
        buttons.push(
          this.iconButton(
            t,
            "ide-suggest",
            "AI suggestion (⇧⌘I)",
            div().text_size(16).child("✦"),
            (cx) => this.openField("suggestion", cx),
            this.field?.kind === "suggestion" || this.comparison?.suggestion,
          ).disabled(!canSuggest(doc)),
        );
      }
      if (markdown(doc))
        buttons.push(
          button(
            "ide-md",
            "Markdown",
            (cx) => this.toggleMarkdown(doc, cx),
            doc.mode === "markdown",
          ),
        );
    }
    if (!doc.base?.tooLarge)
      buttons.push(
        this.iconButton(
          t,
          "ide-git",
          "Git Diff",
          svg(DIFF_ICON).size(14),
          (cx) => this.showDiff(doc, cx),
          Boolean(this.comparison?.lines && !this.comparison.suggestion),
        ),
      );
    buttons.push(
      this.iconButton(
        t,
        "ide-reload",
        "Reload from disk",
        svg(RELOAD_ICON).size(14),
        (cx) => {
          if (isDirty(doc))
            this.confirm(
              "Discard the draft and reload the file?",
              (cx) => this.reload(doc, cx),
              cx,
            );
          else this.reload(doc, cx);
        },
      ),
    );
    if (!doc.machine)
      buttons.push(
        this.iconButton(
          t,
          "ide-external",
          "Open in VS Code",
          div().text_size(16).child("↗"),
          (cx) => {
            cx.spawn(async () => {
              try {
                await openExternal(doc.file);
              } catch (error) {
                this.warn(errorMessage(error));
              }
            });
          },
        ),
      );
    return h_flex().flex_none().flex_wrap().gap(4).px(8).py(6).children(buttons);
  }

  renderFontControls(t) {
    const size = this.host.fontSize;
    const adjust = (id, label, glyph, delta, disabled) =>
      this.iconButton(t, id, label, div().child(glyph), (cx) =>
        this.host.changeFontSize(delta, cx),
      ).disabled(disabled);
    return h_flex()
      .flex_none()
      .flex_wrap()
      .items_center()
      .gap(4)
      .px(8)
      .pb(6)
      .child(
        adjust(
          "ide-font-smaller",
          "Decrease editor text size",
          "−",
          -1,
          size <= MIN_FONT_SIZE,
        ),
      )
      .child(
        div()
          .px(3)
          .text_color(t.muted)
          .child(size + " px"),
      )
      .child(
        adjust(
          "ide-font-larger",
          "Increase editor text size",
          "+",
          1,
          size >= MAX_FONT_SIZE,
        ),
      )
      .child(
        this.button("ide-font-reset", "Reset", (cx) => this.host.resetFontSize(cx), t),
      );
  }

  fieldInput(input, t) {
    return Input.new(input)
      .flex_1()
      .min_w(100)
      .h(27)
      .px(7)
      .bg(t.background)
      .text_color(t.foreground);
  }

  renderReplace(field, doc, t) {
    const row = h_flex()
      .flex_wrap()
      .gap(4)
      .px(8)
      .pb(5)
      .items_center()
      .flex_none()
      .bg(t.raised)
      .child(this.fieldInput(field.replaceInput, t));
    if (!canReplace(doc)) return row;
    return row
      .child(
        this.button(
          "ide-replace",
          "Replace",
          (cx) => this.replaceMatches(false, cx),
          t,
        ),
      )
      .child(
        this.button(
          "ide-replace-all",
          "Replace All",
          (cx) => this.replaceMatches(true, cx),
          t,
        ),
      );
  }

  renderTabs(t) {
    const active = this.host.activeGroup === this;
    return h_flex()
      .id("ide-group-header")
      .h(36)
      .flex_none()
      .px(5)
      .gap(3)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(active && this.host.groups.length > 1 ? t.accent : t.border)
      .child(
        h_flex()
          .id("ide-tabs")
          .flex_1()
          .min_w(0)
          .h_full()
          .gap(4)
          .items_center()
          .overflow_x_scroll()
          .children(
            this.docs.map((item, index) =>
              h_flex()
                .id("ide-tab-" + index)
                .h(28)
                .flex_none()
                .items_center()
                .gap(2)
                .rounded(6)
                .bg(item === this.doc ? t.selected : t.chrome)
                .text_color(item === this.doc ? t.foreground : t.muted)
                .on_mouse_down("right", (event, cx) =>
                  this.host.showMoveMenu(this, item, event, cx),
                )
                .child(
                  div()
                    .id("ide-select-" + index)
                    .px(7)
                    .max_w(155)
                    .truncate()
                    .cursor_pointer()
                    .on_click((_event, cx) => {
                      this.host.activateGroup(this, cx);
                      this.select(item, cx);
                    })
                    .child(
                      (item.disk
                        ? "! "
                        : item.dirty
                          ? "• "
                          : item.base?.readOnlyReason
                            ? "◈ "
                            : "") + basename(item.file),
                    ),
                )
                .child(
                  this.button(
                    "ide-close-" + index,
                    "×",
                    (cx) => this.closeDocument(item, cx),
                    t,
                  ),
                ),
            ),
          ),
      )
      .when(this.host.canSplit(), (el) =>
        el.child(
          this.iconButton(
            t,
            "ide-split",
            "Split editor right (⌘\\)",
            svg("mods/pane/split-right.svg").size(14),
            (cx) => this.host.splitGroup(this, cx),
          ),
        ),
      )
      .when(this.host.groups.length > 1, (el) =>
        el.child(
          this.iconButton(
            t,
            "ide-join",
            "Close group and move its tabs",
            svg("mods/pane/close.svg").size(14),
            (cx) => this.host.joinGroup(this, cx),
          ),
        ),
      );
  }

  render(t) {
    const { doc, field, comparison, confirmation } = this;
    const panel = v_flex()
      .id("editor-group-" + this.id)
      .h_full()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(12)
      .overflow_hidden()
      .track_focus(this.handle)
      .on_mouse_down("left", (_event, cx) => this.host.activateGroup(this, cx))
      .on_key_down((event, cx) => this.handleKey(event, cx))
      .child(this.renderTabs(t));
    if (!doc)
      return panel.child(
        div()
          .id("ide-empty-group")
          .flex_1()
          .p(12)
          .text_color(t.muted)
          .on_click((_event, cx) => {
            this.host.activateGroup(this, cx);
            this.handle.focus();
          })
          .child("Open a file from Files."),
      );
    const relative =
      doc.root && doc.file.startsWith(`${doc.root}/`)
        ? doc.file.slice(doc.root.length + 1)
        : doc.file;
    const status = doc.saving
      ? "Saving…"
      : doc.formatting
        ? "Formatting…"
        : doc.loading
          ? "Loading…"
          : doc.dirty
            ? "Unsaved changes"
            : doc.base?.readOnlyReason || "";
    panel.child(
      h_flex()
        .px(9)
        .pt(5)
        .gap(8)
        .min_w(0)
        .flex_none()
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(relative))
        .when(Boolean(status), (el) =>
          el.child(div().text_color(t.muted).child(status)),
        ),
    );
    panel.child(this.toolbar(t, doc));
    if (this.fontControls) panel.child(this.renderFontControls(t));
    if (doc.disk) {
      const disk = doc.disk;
      panel.child(
        h_flex()
          .flex_wrap()
          .gap(5)
          .px(8)
          .py(6)
          .flex_none()
          .items_center()
          .bg(t.raised)
          .child(
            div()
              .text_color(t.ansi3)
              .child(disk.missing ? "File removed from disk" : "File changed on disk"),
          )
          .child(
            this.button("ide-disk", "View disk", (cx) => this.showDisk(doc, cx), t),
          )
          .when(typeof disk.text === "string", (el) =>
            el.child(
              this.button(
                "ide-use-disk",
                "Use disk version",
                (cx) =>
                  this.confirm(
                    "Discard the draft and use the on-disk version?",
                    (cx) => this.reload(doc, cx),
                    cx,
                  ),
                t,
              ),
            ),
          )
          .when(isWritable(disk) || disk.missing, (el) =>
            el.child(
              this.button(
                "ide-overwrite",
                disk.missing ? "Recreate" : "Overwrite",
                (cx) =>
                  this.confirm(
                    disk.missing
                      ? "Recreate the file from your draft?"
                      : "Replace the detected on-disk version with your draft?",
                    (cx) => this.save(doc, cx, disk),
                    cx,
                  ),
                t,
              ),
            ),
          ),
      );
    }
    if (confirmation)
      panel.child(
        h_flex()
          .flex_wrap()
          .flex_none()
          .gap(6)
          .px(8)
          .py(6)
          .items_center()
          .bg(t.selected)
          .child(confirmation.text)
          .child(
            this.button(
              "ide-confirm",
              "Confirm",
              (cx) => {
                this.confirmation = null;
                confirmation.action(cx);
                cx.notify();
              },
              t,
              true,
            ),
          )
          .child(
            this.button(
              "ide-cancel",
              "Cancel",
              (cx) => {
                this.confirmation = null;
                cx.notify();
              },
              t,
            ),
          ),
      );
    if (field)
      panel.child(
        h_flex()
          .flex_wrap()
          .gap(4)
          .px(8)
          .py(5)
          .items_center()
          .flex_none()
          .bg(t.raised)
          .when(field.kind === "search" && !doc.base?.readOnlyReason, (el) =>
            el.child(
              this.iconButton(
                t,
                "ide-toggle-replace",
                field.replaceInput ? "Hide Replace" : "Show Replace (⌥⌘F)",
                svg(
                  field.replaceInput
                    ? "mods/workspace-chrome/chevron-down.svg"
                    : "mods/workspace-chrome/chevron-right.svg",
                ).size(14),
                (cx) => this.showReplace(!field.replaceInput, cx),
                Boolean(field.replaceInput),
              ).disabled(!field.replaceInput && !canReplace(doc)),
            ),
          )
          .child(this.fieldInput(field.input, t))
          .when(field.kind === "search", (el) =>
            el.child(
              this.button(
                "ide-search-previous",
                "↑",
                (cx) => this.useField(cx, true),
                t,
              ),
            ),
          )
          .when(field.kind !== "suggestion", (el) =>
            el.child(
              this.button(
                "ide-field-submit",
                field.kind === "search" ? "↓" : "Go",
                (cx) => this.useField(cx),
                t,
              ),
            ),
          )
          .child(
            this.button(
              "ide-close-field",
              "×",
              (cx) => {
                this.closeField();
                this.focusLater(cx);
                cx.notify();
              },
              t,
            ),
          )
          .when(Boolean(field.error), (el) =>
            el.child(div().text_color(t.ansi3).child(field.error)),
          ),
      );
    if (field?.replaceInput && !doc.base?.readOnlyReason) {
      panel.child(this.renderReplace(field, doc, t));
      if (field.replaceStatus) {
        const { count } = field.replaceStatus;
        panel.child(
          div()
            .px(8)
            .pb(5)
            .bg(t.raised)
            .text_color(t.muted)
            .child(count === 1 ? "Replaced 1 match." : `Replaced ${count} matches.`),
        );
      }
    }
    if (field?.kind === "suggestion") {
      panel.child(
        v_flex()
          .flex_none()
          .gap(6)
          .px(8)
          .pb(8)
          .bg(t.raised)
          .child(
            div()
              .text_color(t.muted)
              .child("Sends the request and nearby code to the chosen provider."),
          )
          .child(
            h_flex()
              .flex_wrap()
              .gap(4)
              .children(
                Object.entries(PROVIDERS).map(([provider, label]) =>
                  this.button(
                    `ide-ask-${provider}`,
                    `Ask ${label}`,
                    (cx) => this.requestSuggestion(provider, cx),
                    t,
                    true,
                  ),
                ),
              ),
          ),
      );
    }
    if (comparison)
      return panel
        .child(
          h_flex()
            .px(8)
            .py(4)
            .gap(8)
            .flex_wrap()
            .items_center()
            .bg(t.chrome)
            .flex_none()
            .child(div().flex_1().child(comparison.title))
            .when(Boolean(comparison.edit), (el) =>
              el.child(
                this.button(
                  "ide-apply-suggestion",
                  "Apply to draft",
                  (cx) => this.applySuggestion(comparison, cx),
                  t,
                  true,
                ),
              ),
            )
            .when(Boolean(comparison.patch) && !comparison.suggestion, (el) =>
              el.child(
                this.button(
                  "ide-copy-diff",
                  "Copy diff",
                  (cx) => cx.write_to_clipboard(comparison.patch),
                  t,
                ),
              ),
            )
            .child(
              this.button(
                "ide-close-comparison",
                comparison.suggestion ? "Discard" : "Back to code",
                (cx) => {
                  this.closeComparison();
                  this.focusLater(cx);
                  cx.notify();
                },
                t,
              ),
            ),
        )
        .when(Boolean(comparison.message), (el) =>
          el.child(div().p(8).child(comparison.message)),
        )
        .when(Boolean(comparison.state), (el) =>
          el.child(this.editor(comparison.state)),
        )
        .when(Boolean(comparison.lines), (el) =>
          el.child(this.renderDiff(comparison, t)),
        );
    if (!doc.state)
      return panel.child(
        div()
          .p(12)
          .text_color(t.muted)
          .child(doc.base?.error || "Reading file…"),
      );
    if (doc.mode === "markdown")
      return panel.child(
        TextView.markdown("ide-markdown", doc.state.value())
          .raw_html(false)
          .scrollable(true)
          .selectable(true)
          .flex_1()
          .min_h(0)
          .p(12),
      );
    return panel.child(this.editor(doc.state));
  }
}
