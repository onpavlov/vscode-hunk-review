import * as vscode from 'vscode';
import * as path from 'node:path';
import { emptyDocumentUri } from './emptyDocument.js';

export interface LineRange {
	start: number;
	end: number;
}

/** Changed line ranges on both sides of the diff: the new one (working tree) and the old one (HEAD). */
export interface ChangedLines {
	newLines: Map<string, LineRange[]>;
	oldLines: Map<string, LineRange[]>;
	/**
	 * Lines git actually added or removed, without the hunk's context lines. Optional because
	 * callers that only reconcile ranges (e.g. from `session review`) do not have it.
	 */
	highlights?: DiffHighlights;
}

/** Which single lines were added (new side) or removed (old side); hunk context excluded. */
export interface DiffHighlights {
	added: Map<string, number[]>;
	removed: Map<string, number[]>;
}

export interface GitRepositoryLike {
	rootUri: vscode.Uri;
	diff(cached?: boolean): Thenable<string>;
	getConfig(key: string): Thenable<string>;
	/**
	 * Details of `path` (`/`-separated, repo-relative) in `treeish`; rejects when git does not
	 * know the path there. Missing from test fakes, which only diff the HEAD side.
	 */
	getObjectDetails?(
		treeish: string,
		path: string,
	): Thenable<{ mode: string; oid: string; size: number }>;
	state: {
		/** Current branch and commit; absent in test fakes. */
		HEAD?: { name?: string; commit?: string };
		workingTreeChanges: Array<{ uri: vscode.Uri }>;
		indexChanges: Array<{ uri: vscode.Uri }>;
		/**
		 * Untracked files when `git.untrackedChanges` is "separate" (with the default "mixed"
		 * they are in workingTreeChanges). Missing from older git API versions and test fakes.
		 */
		untrackedChanges?: Array<{ uri: vscode.Uri }>;
		/** The real git extension API event carries this; may be absent in test fakes. */
		onDidChange?: vscode.Event<unknown>;
	};
}

export interface GitApiLike {
	repositories: GitRepositoryLike[];
	toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
	/** Repositories are discovered asynchronously, and more can open later (absent in test fakes). */
	onDidOpenRepository?: vscode.Event<GitRepositoryLike>;
	onDidCloseRepository?: vscode.Event<GitRepositoryLike>;
}

export function getGitApi(): GitApiLike | undefined {
	const ext = vscode.extensions.getExtension<{ getAPI(id: number): GitApiLike }>('vscode.git');
	if (!ext) {
		return undefined;
	}
	return ext.isActive ? ext.exports.getAPI(1) : undefined;
}

export class DiffService {
	/**
	 * `repoRoot` pins the service to one repository of a multi-repository window. Without it the
	 * repository of the first workspace folder is used.
	 */
	constructor(
		private readonly gitApi: () => GitApiLike | undefined = getGitApi,
		private readonly repoRoot?: string,
	) {}

	getRepo(): GitRepositoryLike | undefined {
		const api = this.gitApi();
		if (!api || api.repositories.length === 0) {
			return undefined;
		}
		if (this.repoRoot !== undefined) {
			// No fallback to another repository: its diff would be attributed to this one.
			return api.repositories.find((r) => r.rootUri.fsPath === this.repoRoot);
		}
		const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
		if (!workspaceFolder) {
			return api.repositories[0];
		}
		return (
			api.repositories.find((r) => r.rootUri.fsPath === workspaceFolder.uri.fsPath) ??
			api.repositories[0]
		);
	}

	getHead(): { name?: string; commit?: string } | undefined {
		const head = this.getRepo()?.state.HEAD;
		return head ? { name: head.name, commit: head.commit } : undefined;
	}

	/** `user.email` from the repo's git config, or undefined if unset/unreadable. */
	async getUserEmail(): Promise<string | undefined> {
		const repo = this.getRepo();
		if (!repo) {
			return undefined;
		}
		try {
			const email = await repo.getConfig('user.email');
			return email || undefined;
		} catch {
			return undefined;
		}
	}

	static parseDiffLines(diffText: string): ChangedLines & { highlights: DiffHighlights } {
		const newLines = new Map<string, LineRange[]>();
		const oldLines = new Map<string, LineRange[]>();
		const highlights: DiffHighlights = { added: new Map(), removed: new Map() };
		let currentFile = '';
		// Counters into the hunk body: where the next context/added/removed line sits on each side.
		let oldLine = 0;
		let newLine = 0;
		let inHunk = false;
		const hunkRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
		for (const line of diffText.split('\n')) {
			const diffLine = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
			if (diffLine) {
				currentFile = diffLine[2];
				inHunk = false;
				continue;
			}
			const m = hunkRe.exec(line);
			if (m) {
				const oldStart = Number(m[1]);
				const oldCount = m[2] === undefined ? 1 : Number(m[2]);
				const newStart = Number(m[3]);
				const newCount = m[4] === undefined ? 1 : Number(m[4]);
				const newRanges = newLines.get(currentFile) ?? [];
				newRanges.push({ start: newStart, end: newStart + newCount - 1 });
				newLines.set(currentFile, newRanges);
				const oldRanges = oldLines.get(currentFile) ?? [];
				oldRanges.push({ start: oldStart, end: oldStart + oldCount - 1 });
				oldLines.set(currentFile, oldRanges);
				oldLine = oldStart;
				newLine = newStart;
				inHunk = true;
				continue;
			}
			if (!inHunk) {
				continue;
			}
			// Hunk body lines are prefixed with ' ', '+' or '-' ('\\' marks a missing trailing newline).
			if (line.startsWith('+')) {
				appendLine(highlights.added, currentFile, newLine);
				newLine += 1;
			} else if (line.startsWith('-')) {
				appendLine(highlights.removed, currentFile, oldLine);
				oldLine += 1;
			} else if (line.startsWith(' ')) {
				oldLine += 1;
				newLine += 1;
			}
		}
		return { newLines, oldLines, highlights };
	}

	async getChangedLines(): Promise<ChangedLines> {
		const repo = this.getRepo();
		if (!repo) {
			return { newLines: new Map(), oldLines: new Map() };
		}
		// Unstaged changes only. The index is deliberately left out: the review surface mirrors
		// what `hunk diff` loads, and hunk refuses comments on anything it doesn't hold — so a
		// staged-only line must not be commentable here either.
		const worktree = await repo.diff();
		const { newLines, oldLines, highlights } = DiffService.parseDiffLines(worktree);
		// `git diff` never lists untracked files, so comments anchored there would
		// have no changed-line range and go stale immediately; treat the whole
		// file as changed for anything git status flags but git diff is silent on.
		await this.addUntrackedFiles(repo, newLines, highlights);
		for (const [file, ranges] of newLines) {
			newLines.set(file, mergeRanges(ranges));
		}
		for (const [file, ranges] of oldLines) {
			oldLines.set(file, mergeRanges(ranges));
		}
		return { newLines, oldLines, highlights };
	}

	private async addUntrackedFiles(
		repo: GitRepositoryLike,
		newLines: Map<string, LineRange[]>,
		highlights: DiffHighlights,
	): Promise<void> {
		for (const { uri } of [...repo.state.workingTreeChanges, ...(repo.state.untrackedChanges ?? [])]) {
			const file = path.relative(repo.rootUri.fsPath, uri.fsPath).split(path.sep).join('/');
			if (newLines.has(file)) {
				continue;
			}
			const lines = await readUtf8Lines(uri);
			if (!lines) {
				// file vanished since the status snapshot (renamed/deleted mid-poll) — skip it
				continue;
			}
			const lineCount = lines.length;
			newLines.set(file, [{ start: 1, end: lineCount }]);
			// Every line of a new file is an addition on the new side.
			highlights.added.set(
				file,
				Array.from({ length: lineCount }, (_, i) => i + 1),
			);
		}
	}

	/**
	 * Lines of a working-tree file read from disk under an explicit `root` (repo-relative paths are
	 * what the diff map uses). The buffer of an open editor is deliberately not consulted: the diff
	 * reflects the disk too. Undefined when the file cannot be read.
	 */
	async readWorkingTreeLines(root: vscode.Uri, file: string): Promise<string[] | undefined> {
		const lines = await readUtf8Lines(vscode.Uri.joinPath(root, file));
		if (!lines) {
			return undefined;
		}
		// A file that ends with a newline yields a trailing empty element. It is not a line, and
		// leaving it in would make the anchor context of the last line depend on the final newline.
		return lines.length > 1 && lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
	}

	async isWorktreeClean(): Promise<boolean> {
		const repo = this.getRepo();
		if (!repo) {
			return true;
		}
		return (
			repo.state.workingTreeChanges.length === 0 &&
			repo.state.indexChanges.length === 0 &&
			(repo.state.untrackedChanges?.length ?? 0) === 0
		);
	}

	/** URI of the pre-revision (HEAD) version of the file — the same side that opens on the left in the diff editor. */
	getOriginalUri(modifiedUri: vscode.Uri): vscode.Uri {
		const api = this.gitApi();
		if (!api) {
			throw new Error('Git extension is not available');
		}
		return api.toGitUri(modifiedUri, 'HEAD');
	}

	/**
	 * Which side of a diff editor a document belongs to. The scheme alone doesn't say: for a
	 * staged change VS Code diffs HEAD against the *index* and serves both over the `git:`
	 * scheme, so `git:` is the original side in one diff and the modified side in another.
	 */
	diffSideOf(uri: vscode.Uri): 'old' | 'new' {
		const target = uri.toString();
		for (const diff of openDiffs()) {
			if (diff.modified.toString() === target) {
				return 'new';
			}
			if (diff.original.toString() === target) {
				return 'old';
			}
		}
		// Not a side of an open diff: a `git:` document is a committed revision, and comments
		// there can only target the deleted lines hunk anchors to.
		return uri.scheme === 'git' ? 'old' : 'new';
	}

	/**
	 * The document the open diff editor shows for the new side of `modifiedUri` — the working
	 * tree file, unless that diff renders the new side from another document (the index of a
	 * staged change). VS Code matches a comment thread to an editor by document uri, so an
	 * anchor on the working tree file would be invisible in such a diff.
	 */
	getModifiedUri(modifiedUri: vscode.Uri): vscode.Uri {
		let original: string;
		try {
			original = this.getOriginalUri(modifiedUri).toString();
		} catch {
			return modifiedUri; // no git extension — nothing to resolve against
		}
		for (const diff of openDiffs()) {
			if (diff.original.toString() === original) {
				return diff.modified;
			}
		}
		return modifiedUri;
	}

	async openDiffForFile(modifiedUri: vscode.Uri): Promise<void> {
		const originalUri = await this.getDiffOriginalUri(modifiedUri);
		// The working tree side is missing for a deleted file; an empty document keeps the
		// deletion openable, with the removed lines (and their comments) on the old side.
		const modified = (await fileExists(modifiedUri)) ? modifiedUri : emptyDocumentUri(modifiedUri);
		await vscode.commands.executeCommand(
			'vscode.diff',
			originalUri,
			modified,
			`hunk review: ${path.basename(modifiedUri.fsPath)}`,
		);
	}

	/**
	 * The document to show on the left of the review diff. `git:` serves HEAD, which has no such
	 * path for an untracked file — or for one added to the index and edited since — and VS Code
	 * then refuses to open the editor ("The file was not found"). An empty document shows the
	 * whole file as added instead, which is what the review claims about it.
	 */
	private async getDiffOriginalUri(modifiedUri: vscode.Uri): Promise<vscode.Uri> {
		const repo = this.getRepo();
		if (!repo?.getObjectDetails) {
			return this.getOriginalUri(modifiedUri);
		}
		const file = path.relative(repo.rootUri.fsPath, modifiedUri.fsPath).split(path.sep).join('/');
		try {
			await repo.getObjectDetails('HEAD', file);
			return this.getOriginalUri(modifiedUri);
		} catch {
			return emptyDocumentUri(modifiedUri);
		}
	}
}

/** Reads a document as lines, or undefined when it cannot be read. Keeps the CRLF handling in one
 *  place: the untracked-file scan and the anchor reader must split lines the same way. */
export async function readUtf8Lines(uri: vscode.Uri): Promise<string[] | undefined> {
	try {
		const bytes = await vscode.workspace.fs.readFile(uri);
		return Buffer.from(bytes).toString('utf8').split(/\r?\n/);
	} catch {
		return undefined;
	}
}

/** Whether the file is on disk — the review's new side is always a working tree file, never virtual. */
async function fileExists(uri: vscode.Uri): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch {
		return false;
	}
}

/** Both documents of a diff editor tab. */
interface OpenDiff {
	original: vscode.Uri;
	modified: vscode.Uri;
}

/**
 * Both sides of every open diff editor, the active tab's diff first: the same file can be
 * diffed in several tabs (the review of HEAD against the working tree, the SCM view of a
 * staged change), and the one the user is looking at should win.
 */
function openDiffs(): OpenDiff[] {
	const groups = [...vscode.window.tabGroups.all].sort(
		(a, b) => Number(b.isActive) - Number(a.isActive),
	);
	const diffs: OpenDiff[] = [];
	for (const group of groups) {
		const tabs = [...group.tabs].sort((a, b) => Number(b.isActive) - Number(a.isActive));
		for (const tab of tabs) {
			if (tab.input instanceof vscode.TabInputTextDiff) {
				diffs.push({ original: tab.input.original, modified: tab.input.modified });
			}
		}
	}
	return diffs;
}

/** Collects a line number per file, de-duplicated: the same file appears in both the
 * staged and the working-tree diff, so a line can be listed twice. */
function appendLine(target: Map<string, number[]>, file: string, line: number): void {
	const lines = target.get(file);
	if (!lines) {
		target.set(file, [line]);
		return;
	}
	if (lines.at(-1) !== line) {
		lines.push(line);
	}
}

function mergeRanges(ranges: LineRange[]): LineRange[] {
	const sorted = [...ranges].sort((a, b) => a.start - b.start);
	const merged: LineRange[] = [];
	for (const r of sorted) {
		const last = merged[merged.length - 1];
		if (last && r.start <= last.end + 1) {
			last.end = Math.max(last.end, r.end);
		} else {
			merged.push({ ...r });
		}
	}
	return merged;
}
