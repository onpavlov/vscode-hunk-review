# Change Log

All notable changes to the "hunk-review" extension will be documented in this file.

## [0.9.0]

- New **Open comments** button in the status bar, next to "Start review" (also the **Open Comments** command): opens the VS Code Comments panel. It is shown only while the review has comments or agent notes, whether or not a hunk session is live.
- Fix agent replies to a comment on a **deleted** line landing in a separate thread on line 1 of the new side: hunk reports such notes on the old side, and the extension dropped it. They now join the thread of the comment they answer, and are archived with it after the commit.
- Fix a discussion splitting into two threads when its first comment moves with the code: every reply now follows the first comment.
- Fix an expanded thread jumping below unrelated code after an agent rewrote several places of the file in one write.

## [0.8.4]

- Fix the **Show the full comment** link breaking when the comment contains an unbalanced parenthesis, such as a `1)` list item: the link ended at that parenthesis and the rest of the encoded text spilled into the thread as `%D0%BC…`.

## [0.8.3]

- Fix the tail of a long comment (typically an agent reply) being cut off with no way to read it: VS Code caps a comment thread at 80% of the editor height and silently clips the rest. Long comments now show a shortened preview with a **Show the full comment** link that opens the whole text as rendered Markdown beside the diff. Editing a long pending comment still edits its full text.

## [0.8.2]

- Fix comments vanishing right after they are sent (and the Comments panel going empty). The store was written in place — truncate, then write — so a read that landed between the two steps saw a half-written file, took it for corruption, renamed it to `comments.json.corrupt-<timestamp>` and restarted the review from an empty store, losing every thread of that repository. The store and the archive are now written atomically (a sibling temp file renamed over the target), so a reader always sees either the old or the new file.
- A file that still fails to parse is re-read once before anything is quarantined: only genuinely broken JSON is moved aside now. This also covers two VS Code windows open on the same repository.
- Quarantined stores are kept as `comments.json.corrupt-*` — a review wiped by this bug can be rebuilt from them.

## [0.8.1]

- Fix "Start review" failing on a working tree whose first changed file is **untracked**: the review opens such a file as a whole-file addition against an empty left side, instead of failing with VS Code's raw "The editor could not be opened because the file was not found". The same applies to a file added to the index and edited since, which has no version in HEAD either.
- A **deleted** file now opens too, with an empty working tree side, so its removed lines and any comments on them stay reviewable.
- If the diff still cannot be opened, the extension says which file it failed on instead of leaving VS Code's error dialog; the next changed file is tried instead.

## [0.8.0]

- **Multi-root workspaces and several repositories in one window.** Each git repository now gets its own independent review: its own `.hunk-review` store at the repository root, its own hunk session, its own comments and highlighting. Previously everything was tied to the first workspace folder, so in a multi-root workspace the "+" comment button was missing in every other repository.
- Window-level commands (status bar, review menu) act on the repository of the active editor and otherwise ask which repository to use; **Send Comments** sends the pending comments of every repository to its own session. The status bar sums up pending comments and live sessions across repositories.
- Repositories that open after startup (a folder added to the workspace, a submodule) are picked up automatically.
- A repository root is now always the git root: if you opened a subfolder of a repository, the store lives in `<repository>/.hunk-review` instead of `<subfolder>/.hunk-review` (existing comments in the subfolder are not migrated).

## [0.7.0]

- Comments follow their code instead of a line number: every new comment remembers the text of its line and the neighbouring lines, and is re-anchored when lines above it are inserted or deleted — in the diff view and in what is sent to the agent (before sending, on every file save and on window reload). Lines outside the working-tree diff are never taken as a new position, so a comment never jumps into unchanged code; when the commented line itself is rewritten, the comment stays where it was. Applies to new comments only — ones stored by older versions keep the line-number anchor.
- New setting `hunk-review.anchorContextLines` (0-5, default 2) — how many neighbouring lines are memorised for matching; affects only newly created comments.

## [0.6.0]

- New **Clear hunk Session** command (also in the review menu): deletes every comment of the live hunk session, including human notes, and drops the local mirror in `.hunk-review/comments.json` — cached notes included. The archive is kept. Asks for confirmation first; without a live session only the local store is cleared.

## [0.5.6]

- The review covers the **working tree only** (unstaged edits and untracked files), matching what `hunk diff` loads: staged changes are no longer commentable, since hunk never holds them and rejects any comment on them ("No diff file matches …"). Staging a change that already has comments now warns how many comments will not be sent and marks them stale, instead of leaving them silently unsendable.
- Sending is no longer all-or-nothing: comments whose files are not in the session's diff are skipped with their count in the warning, and a batch hunk still refuses is retried comment by comment, so one bad anchor doesn't take the rest down with it.
- Fix the `session review` parser for hunk 0.24, which wraps the payload as `{"review": {…}}` — the empty result made a single failed send mark every pending comment stale.
- Comments are only offered on lines hunk can actually receive: the diff surface, the stale marking and the send path all derive from the working tree diff.

## [0.5.3]

- Fix comments added in a diff of a *staged* change landing on the wrong side: they were stored as anchors to the deleted line and appeared on the left (HEAD) side after adding. VS Code renders the new side of that diff from the git index — a `git:`-scheme document like the original side — so the scheme alone no longer decides the side; the open diff editor does.
- Comments now render on whichever document the open diff shows for the new side (the working tree file, or the index when the file's staged changes are reviewed from the SCM view), and are re-anchored when that document changes. Highlighting also picks the right side of such a diff: added lines are painted on the index document, removed ones on HEAD, instead of both sides being treated as HEAD.

## [0.5.2]

- Show comments you wrote in hunk itself (TUI, MCP, CLI) as yours: they used to appear as "AI Agent" notes, because hunk reports them with `source: "agent"` and only the separate `author: "user"` field marks the human author. Agent replies to them are now labeled "↳ reply to You" instead of "↳ reply to AI Agent", and they no longer offer a Reply button. Notes cached by older extension versions carry no `author` and stay as "AI Agent" until a live session re-reads them.

## [0.5.1]

- Make the diff easier to read: only added and removed lines are highlighted now, each with a green/red fill, a solid edge bar and an overview-ruler mark. The grey highlight that covered the whole hunk — context lines included — is gone, so the actual change no longer blends into the review region.
- Highlight fills are picked for dark and light themes; high-contrast themes keep the diff editor's own colors.

## [0.5.0]

- Reply to agent notes from VS Code: a Reply button on each agent note opens an editor for the answer, which is sent as a threaded `replyTo` reply to that note. Needs hunk 0.22+ (detected via `hunk --version`); if the parent note is gone by send time, the reply goes out as a regular comment on the same line.
- Warn once per hunk version when the installed hunk is older than 0.22.0, since replying to agent notes needs it.
- Threads show hunk's reply tree: each reply follows the comment it answers and is labeled "↳ reply to <author>"; siblings are in chronological order.
- Agent replies and hunk notes are cached in `.hunk-review/comments.json` (new optional `notes` field) and stay visible after the hunk session ends — previously a window reload killed the session and lost them. They are archived with the comments after a commit. Older extension versions ignore the field and drop it on their next write.
- Your avatar is auto-detected from the GitHub account signed in to VS Code (Accounts menu) when `hunk-review.githubUsername` is empty, before falling back to a GitHub noreply commit email.
- Comments sent from VS Code carry `author: "user"` in hunk, so the agent can tell your review comments apart from its own notes. Note that `hunk session comment list --type user` still filters by hunk's own `source` field, which `session comment apply` cannot set — such comments stay `--type agent` there.

## [0.4.0]

- Adding a comment starts the hunk session in the background if it isn't running yet.
- `.hunk-review/.gitignore` is created on every store write, so a comment added before opening the review no longer leaves `.hunk-review/` untracked in git.
- Fix a grey background flickering over code: the changed-lines highlight is now drawn only in diff editors and re-applied on tab switches instead of disappearing until the next save.

## [0.3.1]

- Only changed lines can be commented: files without changes no longer offer a commenting range, since hunk only knows files in the diff and such comments could never be sent. New files (staged or untracked) stay commentable as a whole.
- Treat untracked files as changed when `git.untrackedChanges` is set to "separate", so they stay commentable and don't make the worktree look clean.

## [0.3.0]

- Show your GitHub avatar next to your own review comments. Configure it with `hunk-review.githubUsername`, or leave it empty to auto-detect from a GitHub noreply commit email in your git config.
- Fix comments on untracked files being wrongly marked stale: `git diff` never lists untracked files, so their changed-line range was always empty; now the whole file is treated as changed when `git diff` has nothing for it.

## [0.2.1]

- Document how to set up the hunk-review skill for the coding agent.
- Add the repository link to the dev build instructions and a disclaimer that the extension is not affiliated with hunk or Modem.

## [0.2.0]

- Add a one-click "Start review" button to the editor toolbar and the status bar; the status bar now appears right after startup.
- Warn with install instructions when the hunk CLI is not found in `PATH`.
- Drop the redundant `hunk:` prefix from command titles.
- Move comments whose lines went into a commit to `.hunk-review/archive.json`.

## [0.1.0]

- Initial release
