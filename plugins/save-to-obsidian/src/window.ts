import type { PluginFrontendContext } from "learnharness-plugin-api";
import { blockedReason, topicChoices } from "./choices.ts";
import { element, messageOf } from "./dom.ts";
import type { Draft, Drafts } from "./drafts.ts";
import { SETTING_NAMES, type OpenSave, type SaveRequest, type SettingsView, type Shape } from "./types.ts";

const WARNINGS: Record<OpenSave["warning"], string> = {
  "": "",
  "old-note-may-exist": "An earlier note for this lesson may still exist. Save a new one anyway?",
  "last-save-interrupted": "The last save may have been interrupted. Check the note in Obsidian before saving again.",
};

/** The host turns off the browser's own Tab movement, so the window moves focus itself. */
function moveFocus(container: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
  const stops = [...container.querySelectorAll<HTMLElement>("button, input, textarea, [tabindex='0']")]
    .filter(node => !node.matches(":disabled") && node.tabIndex >= 0 && node.getClientRects().length > 0);
  if (!stops.length) return;
  event.preventDefault();
  const now = stops.indexOf(document.activeElement as HTMLElement), step = event.shiftKey ? -1 : 1;
  stops[now < 0 ? 0 : (now + step + stops.length) % stops.length]!.focus();
}

export function openSaveWindow(ctx: PluginFrontendContext, drafts: Drafts, { sessionId, shape }: { sessionId: string; shape: Shape }): void {
  const { ui } = ctx;
  const dialog = ui.openDialog({ title: "Save to Obsidian", content(container, signal) {
    const root = element("div", "window");
    container.append(root);
    root.addEventListener("keydown", event => moveFocus(root, event), { signal });
    let page = new AbortController();
    signal.addEventListener("abort", () => page.abort(), { once: true });

    /** Replaces the whole window content. */
    function show(): AbortSignal {
      page.abort();
      page = new AbortController();
      const heading = element("h2", "title", "Save to Obsidian");
      heading.tabIndex = -1;
      root.replaceChildren(heading);
      holdFocus(true);
      return page.signal;
    }
    /** Says whether the focus is on nothing useful: the page, the dialog itself, or something removed, hidden or disabled. */
    function focusIsLost() {
      const focused = document.activeElement;
      return !focused || focused.contains(root) || focused.matches(":disabled") || !focused.getClientRects().length;
    }
    /** Tab only works while the focus is in the window. An open menu lies outside it and keeps its focus. */
    function holdFocus(newPage = false) {
      requestAnimationFrame(() => {
        if (root.isConnected && (focusIsLost() || newPage && !root.contains(document.activeElement))) root.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
      });
    }
    function buttonsRow() {
      const row = element("div", "buttons");
      root.append(row);
      return row;
    }
    function showMessage(text: string, buttons: { label: string; onClick(): void; main?: boolean }[], alert = false) {
      const life = show(), message = element("p", "message", text);
      message.setAttribute("role", alert ? "alert" : "status");
      root.append(message);
      const row = buttonsRow();
      for (const { label, onClick, main } of buttons) ui.mountButton(row, { label, onClick, variant: main ? "default" : "outline" }, { signal: life });
    }
    const close = { label: "Close", onClick: () => dialog.dispose() };
    const cancel = { label: "Cancel", onClick() { drafts.discard(sessionId); dialog.dispose(); } };

    async function load() {
      showMessage("Looking at your vault…", [cancel]);
      try {
        const { missing } = await ctx.call<SettingsView>("get-settings");
        if (signal.aborted) return;
        if (missing.length) {
          showMessage(`Finish setting up Save to Obsidian. Still needed: ${missing.map(key => SETTING_NAMES[key]).join(", ")}.`,
            [close, { label: "Open settings", main: true, onClick() { dialog.dispose(); ctx.app.openSettings(); } }]);
          return;
        }
        const open = await ctx.call<OpenSave>("open", { sessionId, shape });
        if (signal.aborted) return;
        if (open.nothingNew) showMessage("Nothing new since the last save.", [close]);
        else showForm(open, drafts.start(sessionId, shape, open));
      } catch (error) {
        if (!signal.aborted) showMessage(messageOf(error), [cancel, { label: "Try again", main: true, onClick: () => { void load(); } }], true);
      }
    }

    function showForm(open: OpenSave, draft: Draft, problem = "") {
      const life = show(), options = { signal: life };
      let saving = false, warning = open.warning;
      const field = (name: string) => {
        const row = element("div", "field"), body = element("div", "field-body");
        row.append(element("div", "label", name), body);
        root.append(row);
        return body;
      };

      if (open.mode === "create") {
        const title = ui.mountInput(field("Title"), { label: "Title", value: draft.title, onChange(value) { draft.title = value; title.update({ value }); refresh(); } }, options);
        const folder = ui.mountSelect(field("Folder"), {
          label: "Folder", value: draft.folder,
          options: [...draft.folder ? [] : [{ value: "", label: "Choose a folder" }], ...open.folders.map(value => ({ value, label: value }))],
          onChange(value) { draft.folder = value; folder.update({ value }); refresh(); },
        }, options);
      } else {
        field("Note").append(element("span", "fixed", open.title));
        field("Folder").append(element("span", "fixed", open.folder));
      }

      const topics = field("Topics"), chips = element("div", "chips"), noTopics = element("p", "hint", "This note will not appear on any topic page.");
      topics.append(chips, noTopics);
      // The button stays in place, because the topic list hangs from it.
      const add = element("span", "add");
      chips.append(add);
      ui.mountButton(add, { label: "+ Add", variant: "ghost", size: "sm", onClick: () => pickTopic(add) }, options);
      let chipLife = new AbortController();
      const focusAdd = () => add.querySelector("button")?.focus();
      function drawTopics() {
        chipLife.abort();
        chipLife = new AbortController();
        const chipSignal = AbortSignal.any([life, chipLife.signal]);
        for (const chip of chips.querySelectorAll(".lh-obsidian-chip")) chip.remove();
        for (const topic of draft.topics) {
          const chip = element("span", "chip"), remove = element("button", "chip-remove", "×");
          chip.append(element("span", "", topic.name));
          if (topic.isNew) chip.append(element("span", "chip-new", "new"));
          remove.type = "button";
          remove.setAttribute("aria-label", `Remove ${topic.name}`);
          remove.addEventListener("click", () => {
            // Moved first: the host takes the focus when a focused button is removed.
            focusAdd();
            draft.topics = draft.topics.filter(other => other !== topic);
            drawTopics();
          }, { signal: chipSignal });
          chip.append(remove);
          add.before(chip);
        }
        noTopics.hidden = draft.topics.length > 0 || draft.stage !== "ready";
      }
      function pickTopic(anchor: HTMLElement) {
        const popover = ui.openPopover(anchor, { title: "Add a topic", align: "left", onClose() { requestAnimationFrame(() => { if (focusIsLost()) focusAdd(); }); }, content(box, popoverSignal) {
          const root = element("div", "picker"), search = element("div"), list = element("div", "choices");
          root.append(search, list);
          box.append(root);
          list.setAttribute("role", "listbox"); list.setAttribute("aria-label", "Topics"); list.id = `lh-obsidian-${crypto.randomUUID()}`;
          let query = "", active = 0, choices: Draft["topics"] = [];
          const input = ui.mountInput(search, { label: "Search topics", placeholder: "Search topics", value: query, onChange(value) { query = value; active = 0; input.update({ value }); draw(); } }, { signal: popoverSignal });
          const pick = (topic: Draft["topics"][number] | undefined) => {
            if (!topic) return;
            draft.topics = [...draft.topics, topic];
            popover.dispose();
            drawTopics();
            requestAnimationFrame(focusAdd);
          };
          function draw() {
            choices = topicChoices(query, open.topics, draft.topics.map(topic => topic.name));
            list.replaceChildren(...choices.map((choice, index) => {
              const option = element("div", "choice", choice.isNew ? `Create "${choice.name}"` : choice.name);
              option.id = `${list.id}-${index}`;
              option.setAttribute("role", "option"); option.setAttribute("aria-selected", String(index === active));
              option.addEventListener("click", () => pick(choice), { signal: popoverSignal });
              return option;
            }));
            if (!choices.length) list.append(element("div", "hint", "No topics found."));
            const field = search.querySelector("input"), current = list.children[active];
            field?.setAttribute("role", "combobox"); field?.setAttribute("aria-expanded", "true"); field?.setAttribute("aria-controls", list.id);
            if (choices.length) field?.setAttribute("aria-activedescendant", `${list.id}-${active}`); else field?.removeAttribute("aria-activedescendant");
            current?.scrollIntoView({ block: "nearest" });
          }
          root.addEventListener("keydown", event => {
            if (event.isComposing) return;
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (step && choices.length) { active = (active + step + choices.length) % choices.length; draw(); }
            else if (event.key === "Enter") pick(choices[active]);
            else return;
            event.preventDefault();
            event.stopPropagation();
          }, { signal: popoverSignal });
          draw();
          requestAnimationFrame(() => search.querySelector("input")?.focus());
          return () => root.remove();
        } }, { signal: life });
      }

      const summaryField = field("Summary");
      const summary = ui.mountTextarea(summaryField, { label: "Summary", value: draft.summary, rows: 9, onChange(value) { draft.summary = value; summary.update({ value }); refresh(); } }, options);
      const failure = element("div", "failure"), failureText = element("p", "message");
      failure.append(failureText); summaryField.append(failure);
      failureText.setAttribute("role", "alert");
      ui.mountButton(failure, { label: "Try again", variant: "outline", size: "sm", onClick: () => draft.retry() }, options);
      const older = element("p", "hint", "This lesson has newer parts that are not in this summary.");
      summaryField.append(older);
      if (open.hasNotes) summaryField.append(element("p", "hint", open.mode === "append" ? "Your new lesson notes will be added below it." : "Your lesson notes will be added below it."));

      const banner = element("p", "warning");
      const status = element("p", "status");
      status.setAttribute("role", "status");
      root.append(banner, status);
      const row = buttonsRow();
      const cancelButton = ui.mountButton(row, { ...cancel, variant: "outline" }, options);
      const saveButton = ui.mountButton(row, { label: "Save", onClick: save }, options);

      function refresh() {
        const asking = draft.stage === "asking", failed = draft.stage === "failed", nothing = draft.stage === "ready" && !draft.covered.length;
        const reason = saving ? "Saving…" : blockedReason(draft);
        summary.update({ value: draft.summary, disabled: draft.stage !== "ready" || saving, placeholder: asking ? "Writing a summary…" : nothing ? "Nothing new was taught, so only your notes are added." : "" });
        failure.hidden = !failed;
        older.hidden = draft.stage !== "ready" || open.parts.every(id => draft.covered.includes(id));
        failureText.textContent = failed ? `The summary could not be written. ${draft.error}` : "";
        status.textContent = problem || (failed ? "" : reason);
        status.classList.toggle("lh-obsidian-problem", !!problem);
        // The box or menu above already shows these, so only screen readers need them here.
        status.classList.toggle("lh-obsidian-spoken", !problem && !saving && (asking || reason === "Choose a folder."));
        cancelButton.update({ disabled: saving });
        saveButton.update({ label: warning ? "Save anyway" : "Save", disabled: !!reason });
        banner.hidden = !warning;
        banner.textContent = WARNINGS[warning];
        holdFocus();
      }
      async function save() {
        if (saving || blockedReason(draft)) return;
        saving = true; problem = "";
        refresh();
        const request: SaveRequest = { sessionId, shape, mode: open.mode, title: draft.title, folder: draft.folder, topics: draft.topics.map(topic => topic.name), summary: draft.summary, covered: draft.covered, confirmed: !!warning };
        try {
          const { failedTopics } = await ctx.call<{ path: string; failedTopics: string[] }>("save", request);
          drafts.discard(sessionId);
          if (signal.aborted) return;
          if (failedTopics.length) showMessage(`Saved. These topic pages could not be created: ${failedTopics.join(", ")}.`, [close]);
          else dialog.dispose();
        } catch (error) {
          // The save may have finished after all, or need a yes first, so the vault is asked again.
          const now = await ctx.call<OpenSave>("open", { sessionId, shape }).catch(() => null);
          if (life.aborted) return;
          if (now && (now.nothingNew || now.mode !== open.mode)) {
            drafts.discard(sessionId);
            if (now.nothingNew) showMessage("The lesson was saved.", [close]);
            else showForm(now, drafts.start(sessionId, shape, now), messageOf(error));
            return;
          }
          saving = false;
          if (now) warning = now.warning;
          // A new warning replaces the message, because it asks for the same yes.
          problem = warning && !request.confirmed ? "" : messageOf(error);
          refresh();
        }
      }
      const stop = draft.observe(() => { drawTopics(); refresh(); });
      life.addEventListener("abort", stop, { once: true });
      drawTopics();
      refresh();
      requestAnimationFrame(() => root.querySelector<HTMLElement>("input, textarea:not(:disabled)")?.focus());
      holdFocus();
    }

    void load();
    return () => { page.abort(); root.remove(); };
  } }, { signal: ctx.signal });
}
