import type { PluginFrontendContext } from "learnharness-plugin-api";
import { shortDate } from "./choices.ts";
import { element, messageOf } from "./dom.ts";

interface Waiting { sessionId: string; title: string; status: "unsaved" | "new"; savedAt: string | null; busy: boolean }

export function mountList(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal, onChange: (listener: () => void) => () => void, save: (sessionId: string) => void): () => void {
  const root = element("div", "list"), body = element("div");
  root.append(element("h1", "title", "To save in Obsidian"), body);
  container.append(root);
  let rows = new AbortController(), latest = 0;

  function show(...nodes: HTMLElement[]) {
    rows.abort();
    rows = new AbortController();
    body.replaceChildren(...nodes);
    return AbortSignal.any([signal, rows.signal]);
  }
  function showProblem(text: string) {
    const message = element("p", "message", text), actions = element("div", "buttons");
    message.setAttribute("role", "alert");
    ctx.ui.mountButton(actions, { label: "Try again", variant: "outline", onClick: refresh }, { signal: show(message, actions) });
  }
  async function refresh() {
    const turn = ++latest;
    try {
      const waiting = await ctx.call<Waiting[]>("waiting");
      if (signal.aborted || turn !== latest) return;
      if (!waiting.length) { show(element("p", "message", "Every lesson is saved.")); return; }
      const list = element("ul", "rows"), life = show(list);
      for (const lesson of waiting) {
        const row = element("li", "row"), text = element("div", "row-text"), title = element("button", "row-title", lesson.title), actions = element("div", "row-actions");
        title.type = "button";
        title.addEventListener("click", () => ctx.app.openSession(lesson.sessionId), { signal: life });
        text.append(title, element("div", "hint", lesson.status === "new" && lesson.savedAt ? `New parts since ${shortDate(lesson.savedAt)}` : "Not saved yet"));
        row.append(text, actions);
        list.append(row);
        ctx.ui.mountButton(actions, { label: "Skip", variant: "ghost", size: "sm", title: `Hide "${lesson.title}" until it has new parts`, async onClick() {
          try { await ctx.call("skip", { sessionId: lesson.sessionId }); await refresh(); }
          catch (error) { if (!signal.aborted) showProblem(messageOf(error)); }
        } }, { signal: life });
        ctx.ui.mountButton(actions, { label: "Save", variant: "outline", size: "sm", disabled: lesson.busy, title: lesson.busy ? "Available when the tutor finishes writing" : `Save "${lesson.title}"`, onClick: () => save(lesson.sessionId) }, { signal: life });
      }
    } catch (error) { if (!signal.aborted && turn === latest) showProblem(messageOf(error)); }
  }
  show(element("p", "message", "Looking at your lessons…"));
  void refresh();
  const stop = onChange(() => { void refresh(); });
  return () => { stop(); rows.abort(); root.remove(); };
}
