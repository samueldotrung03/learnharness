import type { PluginFrontendContext } from "learnharness-plugin-api";
import { STATUS_LABELS } from "./choices.ts";
import { createDrafts } from "./drafts.ts";
import { mountList } from "./list.ts";
import { registerSettings } from "./settings.ts";
import type { Shape, Status, Suggestion } from "./types.ts";
import { openSaveWindow } from "./window.ts";

const sessions: Shape[] = ["teaching", "practice"];
// Lucide book-up (ISC; see THIRD-PARTY.md), matching the manifest icon.
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 13V7"/><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/><path d="m9 10 3-3 3 3"/></svg>';

export function activate(ctx: PluginFrontendContext): void {
  const drafts = createDrafts({
    suggest: (sessionId, shape, requestId) => ctx.call<Suggestion>("suggest", { sessionId, shape, requestId }),
    cancel: requestId => { void ctx.call("cancel-suggest", { requestId }).catch(() => { /* It already ended. */ }); },
  });
  const save = (sessionId: string, shape: Shape) => openSaveWindow(ctx, drafts, { sessionId, shape });

  /** Tells screens to read again. Without a session, everything may have changed. */
  const listeners = new Set<(sessionId?: string) => void>();
  const announce = (sessionId?: string) => { for (const listener of listeners) listener(sessionId); };
  const observe = (listener: (sessionId?: string) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  ctx.onNotification(event => { if (event.topic === "changed") announce(); });
  ctx.onResync(() => announce());
  ctx.onAppEvent(event => {
    if (event.type === "turn-started" || event.type === "turn-settled" || event.type === "record-changed") announce(event.chatId);
    else if (event.type === "chats-changed") announce();
  });

  ctx.registerTopBarItem({
    id: "save", label: "Save to Obsidian", sessions, width: 172,
    mount(container, { signal, readContext }) {
      const context = readContext();
      if (context?.surface !== "session" || context.kind === "free") return;
      const { sessionId, kind } = context;
      let button: ReturnType<typeof ctx.ui.mountButton> | undefined, latest = 0;
      const refresh = async () => {
        const turn = ++latest;
        const state = await ctx.call<{ status: Status; busy: boolean; ready: boolean }>("status", { sessionId, shape: kind }).catch(() => null);
        if (!state || signal.aborted || turn !== latest) return;
        if (!state.ready) { button?.dispose(); button = undefined; return; }
        const props = { label: STATUS_LABELS[state.status], disabled: state.busy, title: state.busy ? "Available when the tutor finishes writing" : STATUS_LABELS[state.status] };
        if (button) button.update(props);
        else button = ctx.ui.mountButton(container, { ...props, icon, variant: "ghost", size: "sm", onClick: () => save(sessionId, kind) }, { signal });
      };
      void refresh();
      return observe(changed => { if (!changed || changed === sessionId) void refresh(); });
    },
  });
  // The host has no Tab movement to top bar items, so a shortcut opens the same window.
  ctx.registerAction({
    id: "save-lesson", name: "Save to Obsidian", icon, shortcut: { scope: { sessions }, defaultBinding: "mod+shift+s" },
    async run(context) {
      if (context.surface !== "session" || context.kind === "free") return;
      const { ready, busy } = await ctx.call<{ busy: boolean; ready: boolean }>("status", { sessionId: context.sessionId, shape: context.kind });
      if (ready && !busy) save(context.sessionId, context.kind);
    },
  });

  ctx.registerView({ id: "waiting", name: "Obsidian", mount: (container, signal) => mountList(ctx, container, signal, observe, sessionId => save(sessionId, "teaching")) });
  ctx.registerAction({ id: "open-waiting", name: "Obsidian", icon, run: () => ctx.app.openView("waiting") });
  ctx.placeAction({ id: "waiting-sidebar", actionId: "open-waiting", location: "sidebar" });
  registerSettings(ctx);
}
