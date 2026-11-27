import { div, svg } from "gpui-kit";
import { Button, Input, InputState, h_flex, v_flex } from "gpui-base";
import {
  checking,
  closeOverlay,
  focused,
  layout,
  nextCommand,
  notify,
  openOverlay,
  panes,
  props,
  run,
  setShared,
  shared,
  theme,
  window,
} from "herdr";
import { MOD, openInEditor } from "./open.js";
import { fileIcon } from "./icons.js";
import {
  searchFiles,
  createFile,
  joinPath,
  trashFile,
  basename,
  parentPath,
} from "./files.js";

const REFRESH_KEY = "files-ide.refresh";

function button(t, id, label, action, active = false) {
  return div()
    .id(id)
    .h(28)
    .px(8)
    .flex()
    .flex_none()
    .items_center()
    .rounded(5)
    .cursor_pointer()
    .bg(active ? t.selected : t.raised)
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => action(cx))
    .child(label);
}

function hasFilesSidebar(node) {
  if (node?.id === "panel") {
    const body = node.children?.find((child) => child.id === "panel-body");
    return (
      body?.children?.some(
        (child) => child.id === "files" && child.content?.mod === "files-ide",
      ) ?? false
    );
  }
  return node?.children?.some(hasFilesSidebar) ?? false;
}

export function withFileActions(Files) {
  return class FilesIDE extends Files {
    init(p, cx) {
      this.handle = cx.focus_handle();
      this.action = props()?.filesAction;
      if (this.action) {
        if (this.action === "new-file") {
          this.name = InputState.new({ placeholder: "File name" });
          this.name.on("submit", (_e, cx) => this.performAction(cx));
          this.name.focus();
        } else {
          this.handle.focus();
        }
        return;
      }
      super.init(p, cx);
      if (checking()) return;
      cx.spawn(async () => {
        for (;;) {
          if ((await nextCommand()) === "focus")
            (this.search?.input ?? this.handle).focus();
        }
      });
    }

    target(path) {
      return { path, root: this.root, machine: this.on ?? null, tab: focused()?.tab };
    }

    openEntry(path, cx) {
      const { root, machine } = this.target(path);
      if (!root || !openInEditor({ file: joinPath(root, path), root, machine })) {
        if (this.search) this.closeSearch(cx);
        this.show(path, cx);
      }
    }

    activateEntry(path, isDirectory, cx) {
      if (isDirectory) {
        this.handle.focus();
        this.toggle(path, cx);
      } else {
        this.openEntry(path, cx);
      }
    }

    toggleSearch(cx) {
      if (this.search) this.closeSearch(cx);
      else this.startSearch(cx);
    }

    startSearch(cx) {
      if (this.search) return this.search.input.focus();
      if (this.file) this.show(null, cx);
      const input = InputState.new({ placeholder: "Find files by name" });
      this.search = { input, paths: [], revision: 0, term: "" };
      input.on("change", (_e, cx) => {
        if (this.search?.input === input) this.scheduleSearch(cx);
      });
      input.on("submit", (_e, cx) => {
        if (this.search?.input !== input) return;
        const [first] = this.search.paths;
        if (first && !this.search.loading) this.openEntry(first, cx);
      });
      const search = this.search;
      cx.timer.after(16, () => {
        if (this.search === search) input.focus();
      });
      cx.notify();
    }

    closeSearch(cx) {
      this.search?.input.release();
      this.search = null;
      this.handle.focus();
      cx.notify();
    }

    scheduleSearch(cx) {
      const search = this.search;
      if (!search) return;
      const term = search.input.value().trim(),
        target = this.target(""),
        revision = ++search.revision;
      const isCurrent = () => this.search === search && search.revision === revision;
      Object.assign(search, {
        term,
        paths: [],
        loading: Boolean(term && target.root),
        error: "",
        limited: false,
      });
      cx.notify();
      if (!search.loading) return;
      cx.timer.after(180, (cx) => {
        if (!isCurrent()) return;
        cx.spawn(async (cx) => {
          try {
            const result = await searchFiles(target, term);
            if (isCurrent()) Object.assign(search, result);
          } catch (error) {
            if (isCurrent()) search.error = String(error?.message ?? error);
          } finally {
            if (isCurrent()) {
              search.loading = false;
              cx.notify();
            }
          }
        });
      });
    }

    collapse() {
      const tab = focused()?.tab;
      const editor = panes().find((pane) => pane.tab === tab && pane.mod === MOD);
      run("layout.hide", { id: "panel" });
      if (editor) run("pane.focus", { pane: editor.pane });
    }

    headerActions(t) {
      const iconButton = (id, label, icon, action, active = false) =>
        Button.new(id)
          .size(26)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(5)
          .bg(active ? t.selected : t.background)
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer()
          .accessibility_label(label)
          .tooltip(label)
          .on_click((_event, cx) => action(cx))
          .child(svg("mods/workspace-chrome/" + icon + ".svg").size(14));
      return h_flex()
        .gap(2)
        .flex_none()
        .items_center()
        .child(
          iconButton(
            "files-ide-find",
            "Find files (⌃F / ⌘F)",
            "search",
            (cx) => this.toggleSearch(cx),
            Boolean(this.search),
          ),
        )
        .when(hasFilesSidebar(layout()), (el) =>
          el.child(
            iconButton("files-ide-collapse", "Collapse Files", "panel-right", () =>
              this.collapse(),
            ),
          ),
        );
    }

    entryIcon(name, isDirectory, t) {
      const { asset, glyph, tone } = fileIcon(name, isDirectory);
      const color = t[tone] ?? t.muted;
      if (asset) return svg(asset).size(14).flex_none().text_color(color);
      return div()
        .size(14)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .text_color(color)
        .text_size(10)
        .font_semibold()
        .child(glyph);
    }

    renderSearch(t) {
      const search = this.search;
      const text =
        search.error ||
        (search.loading
          ? "Searching…"
          : !search.term
            ? "Enter a file name."
            : search.paths.length === 0
              ? "No files found."
              : search.limited
                ? "Partial results."
                : "");
      return v_flex()
        .flex_1()
        .min_h(0)
        .gap(6)
        .p(7)
        .child(
          h_flex()
            .gap(5)
            .items_center()
            .flex_none()
            .child(
              Input.new(search.input)
                .flex_1()
                .min_w(0)
                .h(28)
                .px(7)
                .rounded(5)
                .bg(t.raised),
            )
            .child(
              button(t, "files-ide-close-search", "×", (cx) => this.closeSearch(cx)),
            ),
        )
        .when(Boolean(text), (el) =>
          el.child(div().px(5).text_size(12).text_color(t.dim).child(text)),
        )
        .child(
          v_flex()
            .id("files-ide-results")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .children(
              search.paths.map((path) =>
                v_flex()
                  .id("files-ide-result-" + path)
                  .flex_none()
                  .py(4)
                  .px(6)
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_mouse_down("right", (e, cx) =>
                    this.showContextMenu(path, false, e, cx),
                  )
                  .on_click((_e, cx) => this.openEntry(path, cx))
                  .child(
                    h_flex()
                      .gap(7)
                      .items_center()
                      .min_w(0)
                      .child(this.entryIcon(basename(path), false, t))
                      .child(div().flex_1().min_w(0).truncate().child(basename(path))),
                  )
                  .when(Boolean(parentPath(path)), (el) =>
                    el.child(
                      div()
                        .pl(21)
                        .truncate()
                        .text_size(11)
                        .text_color(t.dim)
                        .child(parentPath(path)),
                    ),
                  ),
              ),
            ),
        );
    }

    showContextMenu(path, isDirectory, e, cx) {
      if (!this.root || this.on || window()?.platform !== "macos") return;
      cx.stop_propagation();
      openOverlay({
        mod: "files-ide",
        kind: "popup",
        at: e.position,
        width: 235,
        height: isDirectory ? 46 : 80,
        props: { filesAction: "menu", target: this.target(path), isDirectory },
      });
    }

    openAction(kind, target) {
      closeOverlay(props().overlay);
      openOverlay({
        mod: "files-ide",
        kind: "dialog",
        modal: true,
        width: 400,
        height: 180,
        props: { filesAction: kind, target },
      });
    }

    performAction(cx) {
      if (this.working || (this.action !== "new-file" && this.action !== "trash"))
        return;
      const { target, overlay } = props();
      this.working = true;
      this.actionError = "";
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          if (this.action === "new-file") {
            const file = await createFile(target, this.name.value());
            closeOverlay(overlay);
            if (focused()?.tab === target.tab)
              openInEditor({ file, root: target.root, machine: target.machine });
          } else {
            await trashFile(target);
            closeOverlay(overlay);
            notify({
              title: "Files",
              body: basename(target.path) + " moved to Trash.",
              level: "success",
            });
          }
          setShared(REFRESH_KEY, { root: target.root, id: Date.now() });
        } catch (error) {
          this.actionError = String(error?.message ?? error);
          this.working = false;
          cx.notify();
        }
      });
    }

    renderAction() {
      const t = theme();
      const { target, overlay, isDirectory } = props();
      const menu = this.action === "menu",
        isNew = this.action === "new-file";
      const panel = v_flex()
        .id("files-ide-" + this.action)
        .size_full()
        .min_w(0)
        .gap(6)
        .text_size(13)
        .p(menu ? 6 : 14)
        .bg(t.popover)
        .text_color(t.foreground)
        .track_focus(this.handle)
        .on_key_down((e, cx) => {
          if (e.key !== "escape") return;
          if (!this.working) closeOverlay(overlay);
          cx.stop_propagation();
        });
      if (menu) {
        const folderTarget = {
          ...target,
          path: isDirectory ? target.path : parentPath(target.path),
        };
        return panel
          .child(
            button(t, "files-ide-new-file", "New file…", () =>
              this.openAction("new-file", folderTarget),
            ),
          )
          .when(!isDirectory, (el) =>
            el.child(
              button(t, "files-ide-trash", "Move to Trash…", () =>
                this.openAction("trash", target),
              ),
            ),
          );
      }
      return panel
        .child(
          div()
            .text_size(15)
            .font_semibold()
            .child(isNew ? "New file" : "Move file to Trash"),
        )
        .child(
          div()
            .truncate()
            .text_color(t.dim)
            .child(isNew ? joinPath(target.root, target.path) : basename(target.path)),
        )
        .when(isNew, (el) =>
          el.child(Input.new(this.name).h(30).px(7).bg(t.raised).rounded(5)),
        )
        .child(
          div()
            .flex_1()
            .min_h(0)
            .text_size(12)
            .text_color(t.ansi3)
            .child(this.actionError || ""),
        )
        .when(this.working, (el) => el.child(div().text_color(t.dim).child("Working…")))
        .when(!this.working, (el) =>
          el.child(
            h_flex()
              .gap(6)
              .justify_end()
              .flex_none()
              .child(
                button(t, "files-ide-cancel", "Cancel", () => closeOverlay(overlay)),
              )
              .child(
                button(
                  t,
                  "files-ide-confirm",
                  isNew ? "Create" : "Move to Trash",
                  (cx) => this.performAction(cx),
                  true,
                ),
              ),
          ),
        );
    }

    render(cx) {
      if (this.action) return this.renderAction();
      const context = this.context;
      const content = super.render(cx);
      const refresh = shared(REFRESH_KEY);
      const changed = refresh?.root === this.root && refresh?.id !== this.lastRefresh;
      if (changed) this.lastRefresh = refresh.id;
      if (changed || (context !== this.context && this.search)) {
        cx.timer.after(16, (cx) => {
          if (changed && !this.loading) this.refresh(cx);
          this.scheduleSearch(cx);
        });
      }
      return content
        .track_focus(this.handle)
        .on_mouse_down("right", (e, cx) => this.showContextMenu("", true, e, cx))
        .on_key_down((e, cx) => {
          if (
            e.key === "f" &&
            (e.modifiers.control || e.modifiers.platform) &&
            !e.modifiers.alt &&
            !e.modifiers.shift
          ) {
            this.startSearch(cx);
          } else if (e.key === "escape" && this.search) {
            this.closeSearch(cx);
          } else return;
          cx.stop_propagation();
        });
    }
  };
}
