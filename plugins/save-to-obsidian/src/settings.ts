import type { PluginFrontendContext } from "learnharness-plugin-api";
import { SETTING_NAMES, type Settings, type SettingsView } from "./types.ts";

const HELP: Record<keyof Settings, string> = {
  vault: "The full path of your vault on this Mac, such as /Users/you/Notes.",
  notes: "The folder inside the vault that holds your notes.",
  topics: "The folder inside the vault that holds your topic pages.",
  template: "The note that is copied for each new topic page, such as Templates/Topic.md.",
  model: "Writes the summaries. Lessons and topic names are sent to this model. Your own notes are not.",
};

export function registerSettings(ctx: PluginFrontendContext): void {
  let view: SettingsView = { settings: { vault: "", notes: "", topics: "", template: "", model: null }, missing: [], models: [] };
  const change = async (patch: Partial<Settings>) => {
    // A rejection reaches the host, which shows its reason beside the row.
    view = await ctx.call<SettingsView>("save-settings", patch);
    form.update({ rows: rows() });
  };
  function rows() {
    const { settings, models } = view, chosen = settings.model ? JSON.stringify({ provider: settings.model.provider, id: settings.model.id }) : "";
    return [
      ...(["vault", "notes", "topics", "template"] as const).map(key => ({ key, type: "text" as const, label: SETTING_NAMES[key], description: HELP[key], value: settings[key], onChange: (value: string) => change({ [key]: value }) })),
      {
        key: "model", type: "dropdown" as const, label: SETTING_NAMES.model, description: HELP.model, value: chosen,
        options: [
          ...chosen ? [] : [{ value: "", label: "Choose a model" }],
          ...settings.model && !models.some(model => model.value === chosen) ? [{ value: chosen, label: `${settings.model.id} (not available)` }] : [],
          ...models,
        ],
        onChange: (value: string) => value ? change({ model: JSON.parse(value) as Settings["model"] }) : undefined,
      },
    ];
  }
  const form = ctx.registerSettings({ rows: rows() });
  const load = async () => {
    try { view = await ctx.call<SettingsView>("get-settings"); } catch { return; /* The rows stay as they are, and saving one reports the problem. */ }
    if (!ctx.signal.aborted) form.update({ rows: rows() });
  };
  void load();
  ctx.onNotification(event => { if (event.topic === "changed") void load(); });
  ctx.onResync(() => { void load(); });
}
