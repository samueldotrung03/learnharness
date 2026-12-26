import type { PluginFrontendContext } from "learnharness-plugin-api";
import { blockedReason, topicChoices } from "./choices.ts";
import { element, messageOf } from "./dom.ts";
import type { Draft, Drafts } from "./drafts.ts";
import { SETTING_NAMES, type OpenSave, type SaveRequest, type SettingsView, type Shape } from "./types.ts";

const WARNINGS: Record<OpenSave["warning"], string> = {
  "": "",
  "old-note-may-exist": "Some notes could not be read, so an earlier note for this lesson may still exist. Save a new one anyway?",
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
      root.replaceChildren(element("h2", "title", "Save to Obsidian"));
      return page.signal;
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

    function showForm(open: OpenSave, draft: Draft) {
      const life = show(), options = { signal: life };
      let saving = false, problem = "";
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
      let chipLife = new AbortController();
      function drawTopics(focusAdd = false) {
        chipLife.abort();
        chipLife = new AbortController();
        const chipSignal = AbortSignal.any([life, chipLife.signal]);
        chips.replaceChildren();
        for (const topic of draft.topics) {
          const chip = element("span", "chip"), remove = element("button", "chip-remove", "×");
          chip.append(element("span", "", topic.name));
          if (topic.isNew) chip.append(element("span", "chip-new", "new"));
          remove.type = "button";
          remove.setAttribute("aria-label", `Remove ${topic.name}`);
          remove.addEventListener("click", () => { draft.topics = draft.topics.filter(other => other !== topic); drawTopics(true); }, { signal: chipSignal });
          chip.append(remove);
          chips.append(chip);
        }
        const add = element("span", "add");
        chips.append(add);
        ui.mountButton(add, { label: "+ Add", variant: "ghost", size: "sm", onClick: () => pickTopic(add) }, { signal: chipSignal });
        noTopics.hidden = draft.topics.length > 0 || draft.stage !== "ready";
        if (focusAdd) requestAnimationFrame(() => add.querySelector("button")?.focus());
      }
      function pickTopic(anchor: HTMLElement) {
        const popover = ui.openPopover(anchor, { title: "Add a topic", align: "left", content(box, popoverSignal) {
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
            drawTopics(true);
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
      if (open.hasNotes) summaryField.append(element("p", "hint", open.mode === "append" ? "Your new lesson notes will be added below it." : "Your lesson notes will be added below it."));

      const warning = element("p", "warning", WARNINGS[open.warning]);
      warning.hidden = !open.warning;
      const status = element("p", "status");
      status.setAttribute("role", "status");
      root.append(warning, status);
      const row = buttonsRow();
      const cancelButton = ui.mountButton(row, { ...cancel, variant: "outline" }, options);
      const saveButton = ui.mountButton(row, { label: open.warning ? "Save anyway" : "Save", onClick: save }, options);

      function refresh() {
        const asking = draft.stage === "asking", failed = draft.stage === "failed", nothing = draft.stage === "ready" && !draft.covered.length;
        const reason = saving ? "Saving…" : blockedReason(draft);
        summary.update({ value: draft.summary, disabled: draft.stage !== "ready" || saving, placeholder: asking ? "Writing a summary…" : nothing ? "Nothing new was taught, so only your notes are added." : "" });
        failure.hidden = !failed;
        failureText.textContent = failed ? `The summary could not be written. ${draft.error}` : "";
        status.textContent = problem || (failed ? "" : reason);
        status.classList.toggle("lh-obsidian-problem", !!problem);
        // The summary box already shows this text, so only screen readers need it here.
        status.classList.toggle("lh-obsidian-spoken", asking && !problem && !saving);
        cancelButton.update({ disabled: saving });
        saveButton.update({ disabled: !!reason });
      }
      async function save() {
        if (saving || blockedReason(draft)) return;
        saving = true; problem = "";
        refresh();
        const request: SaveRequest = { sessionId, shape, title: draft.title, folder: draft.folder, topics: draft.topics.map(topic => topic.name), summary: draft.summary, covered: draft.covered, confirmed: !!open.warning };
        try {
          const { failedTopics } = await ctx.call<{ path: string; failedTopics: string[] }>("save", request);
          drafts.discard(sessionId);
          if (signal.aborted) return;
          if (failedTopics.length) showMessage(`Saved. These topic pages could not be created: ${failedTopics.join(", ")}.`, [close]);
          else dialog.dispose();
        } catch (error) {
          saving = false; problem = messageOf(error);
          if (!life.aborted) refresh();
        }
      }
      const stop = draft.observe(() => { drawTopics(); refresh(); });
      life.addEventListener("abort", stop, { once: true });
      drawTopics();
      refresh();
      requestAnimationFrame(() => root.querySelector<HTMLElement>("input, textarea:not(:disabled)")?.focus());
    }

    void load();
    return () => { page.abort(); root.remove(); };
  } }, { signal: ctx.signal });
}
