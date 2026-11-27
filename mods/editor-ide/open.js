import { focused, panes, run, setShared, shared } from "herdr";

export const MOD = "editor-ide";
export const OPEN_KEY = (tab) => `editor-ide.open.${tab}`;

export function openInEditor({ file, root, machine = null }) {
  const focus = focused();
  if (!focus?.tab) return false;

  const key = OPEN_KEY(focus.tab);
  const queue = shared(key);
  const requests = Array.isArray(queue) ? queue : [];
  const request = {
    file,
    root,
    machine,
    id: Math.max(Date.now(), (requests.at(-1)?.id ?? 0) + 1),
  };
  const tabPanes = panes().filter((pane) => pane.tab === focus.tab);
  const editor = tabPanes.find((pane) => pane.mod === MOD);
  if (editor) {
    setShared(key, [...requests.slice(-31), request]);
    run("pane.focus", { pane: editor.pane });
  } else {
    const anchor =
      focus.pane ?? tabPanes.find((pane) => pane.terminal)?.pane ?? tabPanes[0]?.pane;
    if (!anchor) return false;
    run("pane.split", {
      direction: "right",
      pane: anchor,
      mod: MOD,
      props: { tab: focus.tab, initial: request },
    });
  }
  return true;
}
