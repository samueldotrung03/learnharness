export type Shape = "teaching" | "practice";
export type Status = "unsaved" | "saved" | "new";

/** `notes`, `topics` and `template` are paths relative to `vault`. */
export interface Settings {
  vault: string;
  notes: string;
  topics: string;
  template: string;
  model: { provider: string; id: string } | null;
}

export const SETTING_NAMES: Record<keyof Settings, string> = {
  vault: "Vault folder", notes: "Notes folder", topics: "Topics folder", template: "Topic template", model: "AI model",
};

/** What the settings page shows. `value` in `models` is JSON of `Settings["model"]`. */
export interface SettingsView { settings: Settings; missing: (keyof Settings)[]; models: { value: string; label: string }[] }

/** `path` is relative to the vault, without ".md". */
export interface Topic { name: string; path: string }

/** `notes` lists every .md file in the vault; `folders` are the ones inside the notes folder. */
export interface VaultIndex { notes: string[]; folders: string[]; topics: Topic[] }

/** `notes` and `summary` hold everything saved so far, not only the last part. */
export interface SaveRecord {
  vault: string;
  path: string;
  title: string;
  covered: string[];
  notes: string;
  summary: string;
  savedAt: string;
}

export interface Suggestion {
  summary: string;
  topics: { name: string; isNew: boolean }[];
  covered: string[];
}

/** `parts` are the ids of the messages a new summary would cover. */
export interface OpenSave {
  mode: "create" | "append";
  title: string;
  folder: string;
  folders: string[];
  topics: Topic[];
  hasNotes: boolean;
  nothingNew: boolean;
  parts: string[];
  warning: "" | "old-note-may-exist" | "last-save-interrupted";
}

/** `confirmed` means the learner accepted the warning from `OpenSave`. */
export interface SaveRequest {
  sessionId: string;
  shape: Shape;
  mode: OpenSave["mode"];
  title: string;
  folder: string;
  topics: string[];
  summary: string;
  covered: string[];
  confirmed: boolean;
}
