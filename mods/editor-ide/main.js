import { View, div } from "gpui-kit";
import { Button, h_flex, h_resizable, resizable_panel, v_flex } from "gpui-base";
import {
  checking,
  closeOverlay,
  focused,
  nextCommand,
  notify,
  openOverlay,
  panes,
  props,
  run,
  setShared,
  settings,
  shared,
  theme,
  window,
} from "herdr";
import { EditorGroup } from "./group.js";
import { MOD, OPEN_KEY } from "./open.js";
import {
  MAX_GROUPS,
  clampFontSize,
  columnWidths,
  editorFontSize,
  minimumColumnWidth,
  normalizeRequest,
  normalizeSession,
} from "./text.js";

const PREFERENCES = "editor-ide.preferences";
const moveKey = (tab) => "editor-ide.move." + tab;
const absolutePath = (path) =>
  typeof path === "string" && (/^\//.test(path) || /^[a-z]:[\\/]/i.test(path));
const canOpen = (data) =>
  absolutePath(data?.file) &&
  !data.file.includes("\0") &&
  (data.machine == null || typeof data.machine === "string");
const matches = (doc, data) =>
  doc.file === data.file && doc.machine === (data.machine ?? null);
const busy = (doc) => doc.loading || doc.saving || doc.formatting;

export default class EditorIDE extends View {
  init(_props, cx) {
    const data = props() ?? {};
    if (data.moveTab) {
      this.menu = data;
      this.menuHandle = cx.focus_handle();
      this.menuHandle.focus();
      return;
    }

    this.tab = data.tab ?? data.aba ?? focused()?.tab;
    this.key = "editor-ide.tabs." + this.tab;
    this.wrap = Boolean(
      shared(PREFERENCES)?.wrap ?? shared("editor-ide.opcoes")?.quebrar,
    );
    this.groupSequence = 0;
    this.resizeVersion = 0;
    this.editorWidth = 0;
    this.groups = [this.createGroup(cx)];
    this.activeGroup = this.groups[0];
    this.lastSeen = 0;
    this.lastMove = shared(moveKey(this.tab))?.id ?? 0;

    if (checking()) {
      const doc = this.activeGroup.newDocument({ file: "/example.py" });
      doc.base = { text: "def hello():\n    return 'Herdr'\n" };
      doc.state = this.activeGroup.createState(doc, doc.base.text, true);
      this.activeGroup.doc = doc;
      return;
    }

    const initial = normalizeRequest(data.initial ?? data.inicial);
    this.initialId = initial?.id ?? null;
    const session = normalizeSession(
      shared(this.key) ?? shared("editor-ide.abas." + this.tab),
    );
    if (session && session.initialId === this.initialId) this.restore(session, cx);
    else if (initial) this.open(initial, cx);

    cx.timer.every(300, (cx) => this.update(cx));
    cx.spawn(async () => {
      for (;;) {
        if ((await nextCommand()) === "focus") this.activeGroup.focusEditor();
      }
    });
  }

  createGroup(cx) {
    return new EditorGroup(this, ++this.groupSequence, cx);
  }

  restore(session, cx) {
    this.lastSeen = session.lastSeen;
    const first = this.groups[0];
    this.groups = session.groups.map((saved, index) => {
      const group = index ? this.createGroup(cx) : first;
      group.weight = saved.weight;
      for (const file of saved.files.filter(canOpen)) group.newDocument(file);
      group.doc = group.docs[saved.active] ?? group.docs[0];
      return group;
    });
    this.activeGroup = this.groups[session.activeGroup] ?? first;
    for (const group of this.groups) group.reload(group.doc, cx);
    this.activeGroup.focusLater(cx);
    this.persist();
  }

  persist() {
    if (!this.tab || checking()) return;
    setShared(this.key, {
      initialId: this.initialId,
      lastSeen: this.lastSeen,
      activeGroup: this.groups.indexOf(this.activeGroup),
      groups: this.groups.map((group) => group.snapshot()),
    });
  }

  hasFocus() {
    const focus = focused();
    return (
      focus?.tab === this.tab &&
      panes().some((pane) => pane.pane === focus.pane && pane.mod === MOD)
    );
  }

  activateGroup(group, cx) {
    if (!this.groups.includes(group) || this.activeGroup === group) return;
    this.activeGroup = group;
    this.persist();
    cx.notify();
  }

  open(data, cx) {
    if (!canOpen(data)) return;
    this.lastSeen = Math.max(this.lastSeen, data.id ?? 0);
    const group =
      this.groups.find((group) => group.docs.some((doc) => matches(doc, data))) ??
      this.activeGroup;
    const doc = group.docs.find((doc) => matches(doc, data)) ?? group.newDocument(data);
    this.activateGroup(group, cx);
    group.select(doc, cx);
  }

  update(cx) {
    const requests =
      this.tab &&
      (shared(OPEN_KEY(this.tab)) ?? shared("editor-ide.abrir." + this.tab));
    if (Array.isArray(requests)) {
      for (const request of requests)
        if (request?.id > this.lastSeen) this.open(normalizeRequest(request), cx);
    }
    const move = shared(moveKey(this.tab));
    if (move?.id > this.lastMove) {
      this.lastMove = move.id;
      this.moveTab(move, cx);
    }
    if (focused()?.tab !== this.tab || window()?.visible === false) return;
    for (const group of this.groups) group.pollDocuments(cx);
  }

  canSplit() {
    return this.groups.length < MAX_GROUPS;
  }

  splitGroup(source, cx) {
    if (!this.canSplit() || !this.groups.includes(source)) return null;
    const group = this.createGroup(cx);
    group.weight = source.weight / 2;
    source.weight = group.weight;
    this.groups.splice(this.groups.indexOf(source) + 1, 0, group);
    this.resizeVersion++;
    this.activateGroup(group, cx);
    group.focusLater(cx);
    return group;
  }

  joinGroup(source, cx) {
    const index = this.groups.indexOf(source);
    if (index < 0 || this.groups.length < 2) return;
    if (source.docs.some(busy)) return this.warnBusy();
    const target = this.groups[index - 1] ?? this.groups[index + 1];
    const selected =
      source === this.activeGroup
        ? (source.doc ?? target.doc)
        : (target.doc ?? source.doc);
    // Reaproveita os estados nativos, incluindo os rascunhos e o histórico de desfazer.
    for (const doc of source.docs) {
      doc.group = target;
      target.docs.push(doc);
    }
    source.docs = [];
    target.weight += source.weight;
    this.groups.splice(index, 1);
    this.resizeVersion++;
    source.release();
    if (source === this.activeGroup) this.activateGroup(target, cx);
    target.select(selected, cx);
  }

  moveTab({ sourceId, targetId, file, machine }, cx) {
    const source = this.groups.find((group) => group.id === sourceId);
    const doc = source?.docs.find((doc) => matches(doc, { file, machine }));
    if (!doc) return;
    if (busy(doc)) return this.warnBusy();
    const target =
      targetId === null
        ? this.splitGroup(source, cx)
        : this.groups.find((group) => group.id === targetId);
    if (!target || source === target) return;
    doc.group = target;
    target.docs.push(doc);
    source.remove(doc, cx);
    this.activateGroup(target, cx);
    target.select(doc, cx);
  }

  warnBusy() {
    notify({
      title: "Code Editor",
      body: "Wait until the current file operation finishes.",
      level: "warning",
    });
  }

  showMoveMenu(source, doc, event, cx) {
    const targets = this.groups.flatMap((group, index) =>
      group === source ? [] : [{ id: group.id, label: "Move to group " + (index + 1) }],
    );
    if (this.canSplit()) targets.push({ id: null, label: "Move to new group" });
    if (!targets.length) return;
    cx.stop_propagation();
    openOverlay({
      mod: MOD,
      kind: "popup",
      at: event.position,
      width: 210,
      height: 12 + targets.length * 32,
      props: {
        moveTab: true,
        tab: this.tab,
        sourceId: source.id,
        file: doc.file,
        machine: doc.machine,
        targets,
      },
    });
  }

  renderMoveMenu(t) {
    const { overlay, tab, sourceId, file, machine, targets } = this.menu;
    return v_flex()
      .id("ide-move-menu")
      .track_focus(this.menuHandle)
      .size_full()
      .gap(2)
      .p(5)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(13)
      .children(
        targets.map(({ id, label }) =>
          Button.new("ide-move-" + id)
            .h(30)
            .px(7)
            .flex()
            .items_center()
            .rounded(4)
            .cursor_pointer()
            .hover((el) => el.bg(t.hover))
            .on_click(() => {
              const key = moveKey(tab);
              const nonce = Math.max(Date.now(), (shared(key)?.id ?? 0) + 1);
              setShared(key, { id: nonce, sourceId, targetId: id, file, machine });
              closeOverlay(overlay);
            })
            .child(label),
        ),
      );
  }

  toggleWrap(cx) {
    this.wrap = !this.wrap;
    setShared(PREFERENCES, { ...shared(PREFERENCES), wrap: this.wrap });
    for (const group of this.groups) {
      for (const doc of group.docs) doc.state?.set_soft_wrap(this.wrap);
      group.comparison?.state?.set_soft_wrap(this.wrap);
    }
    cx.notify();
  }

  get fontSize() {
    return editorFontSize(shared(PREFERENCES)?.fontSize, settings().font_size);
  }

  changeFontSize(delta, cx) {
    const fontSize = clampFontSize(this.fontSize + delta);
    setShared(PREFERENCES, { ...shared(PREFERENCES), fontSize });
    cx.notify();
  }

  resetFontSize(cx) {
    setShared(PREFERENCES, { ...shared(PREFERENCES), fontSize: null });
    cx.notify();
  }

  closePane() {
    const pane = panes().find((pane) => pane.mod === MOD && pane.tab === this.tab);
    if (pane) run("pane.close", { pane: pane.pane });
  }

  rememberWidths(widths) {
    if (
      widths.length !== this.groups.length ||
      widths.some((width) => !Number.isFinite(width) || width <= 0)
    )
      return;
    const total = widths.reduce((sum, width) => sum + width, 0);
    for (const [index, group] of this.groups.entries())
      group.weight = widths[index] / total;
    this.persist();
  }

  render() {
    const t = theme();
    if (this.menu) return this.renderMoveMenu(t);
    const frame = h_flex()
      .id("editor-ide")
      .size_full()
      .min_w(0)
      .min_h(0)
      .overflow_hidden()
      .on_size_change(({ width }, cx) => {
        if (this.editorWidth === Math.round(width)) return;
        this.editorWidth = Math.round(width);
        cx.notify();
      });
    if (this.groups.length === 1 || this.editorWidth <= this.groups.length) {
      return frame.children(this.groups.map((group) => group.render(t)));
    }
    const minimum = minimumColumnWidth(this.editorWidth, this.groups.length);
    const sizes = columnWidths(
      this.editorWidth,
      this.groups.map((group) => group.weight),
    );
    const version = this.resizeVersion;
    return frame.child(
      h_resizable("ide-editor-split-" + this.tab + "-" + version)
        .size_full()
        .on_resize((widths) => {
          if (this.resizeVersion === version) this.rememberWidths(widths);
        })
        .children(
          this.groups.map((group, index) =>
            resizable_panel()
              .size(sizes[index])
              .size_range(minimum)
              .child(group.render(t)),
          ),
        ),
    );
  }
}
