# Save to Obsidian

Saves a lesson as a note in your Obsidian vault, linked to its topic pages, and lists the lessons you have not saved yet.

## Set up

1. Turn on **Save to Obsidian** in **Settings → Core plugins**.
2. Open its settings and fill in every row. Nothing is saved until all five are set.

| Setting | Example |
| --- | --- |
| Vault folder | `/Users/you/Notes` |
| Notes folder | `Study` |
| Topics folder | `Topics` |
| Topic template | `Templates/Topic.md` |
| AI model | Any connected model except Antigravity ones |

Folders inside the vault can be typed relative to it, or pasted as full paths.

## Save a lesson

Press **Save to Obsidian** at the top of a lesson, or **⌘⇧S** (**Ctrl+Shift+S** elsewhere). The AI writes a summary and suggests topics. Change anything you like, choose a folder, and press **Save**.

- A topic marked **new** gets its own page, copied from your topic template.
- Your notes from the Session Notes panel are added below the summary.
- Closing the window with Escape keeps your changes until LearnHarness closes. **Cancel** drops them.

When a saved lesson continues, the button says **New parts to save**. Saving again adds a dated part before the last `# References` heading. The **Obsidian** page in the sidebar lists lessons that are waiting. **Skip** hides one until it has new parts. Practice can be saved too, but is never listed.

## What is never changed

- Text already in a note. New parts are only added.
- Existing topic pages, and any file outside the vault.

A note you moved or renamed is found again, anywhere in the vault, by its `LearnHarness` property. Without that line nothing is added to it, and LearnHarness asks before making a new note.

Before adding to a note, a copy is kept in `<learning data>/core-plugin-data/save-to-obsidian/backups/`. Copies are not deleted automatically.

## What is sent to the AI

The lesson, its side questions, the summary saved so far and the names of your topic pages go to the model you picked. Your own notes and the rest of your vault are not sent.

## Develop

From a LearnHarness 0.9.0 or later checkout, run `npm run plugins:setup` and `npm run plugins:build-core`, and use a scratch learning-data folder and vault.

All vault file work happens in a helper process (`src/vault-worker.ts`), because a file that Google Drive keeps online only can block a read for minutes. Each read has a time limit, after which the helper is stopped.

Run `npm --prefix plugins/save-to-obsidian test` for the unit tests, and `test:browser` for a check in local Chrome (`CHROME_PATH` if needed).
