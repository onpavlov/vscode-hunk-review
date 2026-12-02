import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DiffService } from '../diffService.js';
import type { GitApiLike, GitRepositoryLike } from '../diffService.js';
import { EMPTY_DOCUMENT_SCHEME, registerEmptyDocumentProvider } from '../emptyDocument.js';

function fakeRepo(getConfig: (key: string) => Thenable<string>): GitRepositoryLike {
	return {
		rootUri: vscode.Uri.file('/repo'),
		diff: async () => '',
		getConfig,
		state: { workingTreeChanges: [], indexChanges: [] },
	};
}

suite('DiffService.parseDiffLines', () => {
	test('parses hunk headers into per-file new-line ranges', () => {
		const diff = [
			'diff --git a/src/a.ts b/src/a.ts',
			'--- a/src/a.ts',
			'+++ b/src/a.ts',
			'@@ -10,3 +10,4 @@ function a() {',
			'@@ -40,1 +42,2 @@',
			'diff --git a/src/b.ts b/src/b.ts',
			'--- a/src/b.ts',
			'+++ b/src/b.ts',
			'@@ -1,1 +1,1 @@',
		].join('\n');
		const { newLines } = DiffService.parseDiffLines(diff);
		const a = newLines.get('src/a.ts');
		assert.deepStrictEqual(a, [
			{ start: 10, end: 13 },
			{ start: 42, end: 43 },
		]);
		const b = newLines.get('src/b.ts');
		assert.deepStrictEqual(b, [{ start: 1, end: 1 }]);
	});

	test('parses hunk headers into per-file old-line ranges', () => {
		const diff = [
			'diff --git a/src/a.ts b/src/a.ts',
			'--- a/src/a.ts',
			'+++ b/src/a.ts',
			'@@ -10,3 +10,4 @@ function a() {',
			'@@ -40,1 +42,2 @@',
		].join('\n');
		const { oldLines } = DiffService.parseDiffLines(diff);
		assert.deepStrictEqual(oldLines.get('src/a.ts'), [
			{ start: 10, end: 12 },
			{ start: 40, end: 40 },
		]);
	});

	test('parses single-line hunk headers without count', () => {
		const { newLines } = DiffService.parseDiffLines('@@ -5 +5,0 @@');
		assert.deepStrictEqual(newLines.get(''), [{ start: 5, end: 4 }]); // +5,0 → empty range
	});

	test('a pure deletion yields an old-side range but no new-side one', () => {
		const { newLines, oldLines } = DiffService.parseDiffLines('@@ -5,2 +4,0 @@');
		assert.deepStrictEqual(oldLines.get(''), [{ start: 5, end: 6 }]);
		assert.deepStrictEqual(newLines.get(''), [{ start: 4, end: 3 }]); // +4,0 → empty range
	});

	test('collects added and removed lines without hunk context', () => {
		const diff = [
			'diff --git a/src/a.ts b/src/a.ts',
			'--- a/src/a.ts',
			'+++ b/src/a.ts',
			'@@ -10,3 +10,4 @@ function a() {',
			' context 10',
			'-gone 11',
			'+added 11',
			'+added 12',
			' context 13',
			'\\ No newline at end of file',
		].join('\n');
		const { highlights } = DiffService.parseDiffLines(diff);
		assert.deepStrictEqual(highlights.added.get('src/a.ts'), [11, 12]);
		assert.deepStrictEqual(highlights.removed.get('src/a.ts'), [11]);
	});

	test('ignores file headers when collecting changed lines', () => {
		const diff = [
			'diff --git a/src/a.ts b/src/a.ts',
			'--- a/src/a.ts',
			'+++ b/src/a.ts',
			'@@ -1 +1 @@',
			'-old',
			'+new',
		].join('\n');
		const { highlights } = DiffService.parseDiffLines(diff);
		assert.deepStrictEqual(highlights.added.get('src/a.ts'), [1]);
		assert.deepStrictEqual(highlights.removed.get('src/a.ts'), [1]);
	});
});

suite('DiffService.getChangedLines (new files)', () => {
	let dir: string;
	setup(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hunk-review-diff-'));
	});
	teardown(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	function service(repo: Partial<GitRepositoryLike>): DiffService {
		const full: GitRepositoryLike = {
			rootUri: vscode.Uri.file(dir),
			diff: async () => '',
			getConfig: async () => '',
			state: { workingTreeChanges: [], indexChanges: [] },
			...repo,
		};
		return new DiffService(() => ({ repositories: [full], toGitUri: (u) => u }));
	}

	test('a staged new file is not part of the review surface', async () => {
		const staged = [
			'diff --git a/new.ts b/new.ts',
			'new file mode 100644',
			'--- /dev/null',
			'+++ b/new.ts',
			'@@ -0,0 +1,3 @@',
		].join('\n');
		const svc = service({ diff: async (cached) => (cached ? staged : '') });
		const { newLines } = await svc.getChangedLines();
		// Staged-only changes are not commentable: `hunk diff` does not hold them, so a comment
		// there could never be sent.
		assert.deepStrictEqual(newLines.size, 0);
	});

	test('a staged modification is left out while unstaged ones stay', async () => {
		const unstaged = [
			'diff --git a/b.ts b/b.ts',
			'--- a/b.ts',
			'+++ b/b.ts',
			'@@ -1,1 +1,2 @@',
			' keep',
			'+added',
		].join('\n');
		const staged = [
			'diff --git a/a.ts b/a.ts',
			'--- a/a.ts',
			'+++ b/a.ts',
			'@@ -5,1 +5,2 @@',
			' keep',
			'+staged line',
		].join('\n');
		const svc = service({ diff: async (cached) => (cached ? staged : unstaged) });
		const { newLines, highlights } = await svc.getChangedLines();
		assert.deepStrictEqual([...newLines.keys()], ['b.ts']);
		assert.deepStrictEqual(highlights?.added.get('b.ts'), [2]);
		assert.strictEqual(highlights?.added.has('a.ts'), false);
	});

	test('an untracked file listed separately (git.untrackedChanges: separate) is changed as a whole', async () => {
		fs.writeFileSync(path.join(dir, 'u.ts'), 'a\nb\n');
		const uri = vscode.Uri.file(path.join(dir, 'u.ts'));
		const svc = service({
			state: { workingTreeChanges: [], indexChanges: [], untrackedChanges: [{ uri }] },
		});
		const { newLines } = await svc.getChangedLines();
		assert.deepStrictEqual(newLines.get('u.ts'), [{ start: 1, end: 3 }]);
		assert.strictEqual(await svc.isWorktreeClean(), false);
	});
});

suite('DiffService.readWorkingTreeLines', () => {
	let dir: string;
	setup(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hunk-review-lines-'));
	});
	teardown(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	test('returns the lines of a file under an explicit root', async () => {
		fs.writeFileSync(path.join(dir, 'a.ts'), 'one\ntwo\nthree');
		const service = new DiffService(() => undefined);

		assert.deepStrictEqual(await service.readWorkingTreeLines(vscode.Uri.file(dir), 'a.ts'), [
			'one',
			'two',
			'three',
		]);
	});

	test('returns undefined for a missing file', async () => {
		const service = new DiffService(() => undefined);
		assert.strictEqual(await service.readWorkingTreeLines(vscode.Uri.file(dir), 'gone.ts'), undefined);
	});

	test('drops the trailing empty element of a file that ends with a newline', async () => {
		fs.writeFileSync(path.join(dir, 'a.ts'), 'one\ntwo\n');
		const service = new DiffService(() => undefined);

		// The final newline is a separator, not an extra empty line: otherwise the anchor context of
		// the last line would depend on it.
		assert.deepStrictEqual(await service.readWorkingTreeLines(vscode.Uri.file(dir), 'a.ts'), [
			'one',
			'two',
		]);
	});
});

suite('DiffService.openDiffForFile (a side without a file)', () => {
	let dir: string;
	let emptyDocs: vscode.Disposable;

	setup(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hunk-review-open-'));
		emptyDocs = registerEmptyDocumentProvider();
	});
	teardown(async () => {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		emptyDocs.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	/** A repository whose HEAD holds `headFiles` only; the git API is faked, the empty side is real. */
	function serviceWithHead(headFiles: string[]): DiffService {
		const repo: GitRepositoryLike = {
			rootUri: vscode.Uri.file(dir),
			diff: async () => '',
			getConfig: async () => '',
			getObjectDetails: async (_treeish, file) => {
				if (!headFiles.includes(file)) {
					throw new Error('Path not known by git');
				}
				return { mode: '100644', oid: 'e69de29', size: 0 };
			},
			state: { workingTreeChanges: [], indexChanges: [] },
		};
		const api: GitApiLike = {
			repositories: [repo],
			toGitUri: (uri, ref) =>
				uri.with({ scheme: 'git', query: JSON.stringify({ path: uri.fsPath, ref }) }),
		};
		return new DiffService(() => api, dir);
	}

	/** The diff editor this test opened; the suite starts and ends with none. */
	function openDiff(): vscode.TabInputTextDiff {
		for (const group of vscode.window.tabGroups.all) {
			for (const tab of group.tabs) {
				if (tab.input instanceof vscode.TabInputTextDiff) {
					return tab.input;
				}
			}
		}
		throw new Error('no diff editor is open');
	}

	test('a file with no HEAD version is diffed against an empty document', async () => {
		const file = path.join(dir, 'new.go');
		fs.writeFileSync(file, 'package mindboximport\n');
		await serviceWithHead([]).openDiffForFile(vscode.Uri.file(file));

		const diff = openDiff();
		// `git:` has nothing to serve for HEAD:path here, and the editor used to fail with
		// "The file was not found" instead of showing the file as added in full.
		assert.strictEqual(diff.original.scheme, EMPTY_DOCUMENT_SCHEME);
		assert.strictEqual(diff.original.fsPath, vscode.Uri.file(file).fsPath);
		assert.strictEqual(diff.modified.toString(), vscode.Uri.file(file).toString());
		// The editor actually shows that side (an unresolvable document would leave it blank).
		const left = vscode.window.visibleTextEditors.find(
			(editor) => editor.document.uri.toString() === diff.original.toString(),
		);
		assert.ok(left, 'the empty side is displayed in the diff editor');
		assert.strictEqual(left.document.getText(), '');
	});

	test('a file with a HEAD version keeps the git original', async () => {
		const file = path.join(dir, 'tracked.go');
		fs.writeFileSync(file, 'package mindboximport\n');
		await serviceWithHead(['tracked.go']).openDiffForFile(vscode.Uri.file(file));

		const diff = openDiff();
		assert.strictEqual(diff.original.scheme, 'git');
		assert.strictEqual(diff.modified.toString(), vscode.Uri.file(file).toString());
	});

	test('a deleted file is diffed against an empty working tree side', async () => {
		const file = path.join(dir, 'gone.go');
		await serviceWithHead(['gone.go']).openDiffForFile(vscode.Uri.file(file));

		const diff = openDiff();
		assert.strictEqual(diff.original.scheme, 'git');
		assert.strictEqual(diff.modified.scheme, EMPTY_DOCUMENT_SCHEME);
	});
});

suite('DiffService.getRepo (several repositories)', () => {
	function repoAt(root: string, diffText = ''): GitRepositoryLike {
		return {
			rootUri: vscode.Uri.file(root),
			diff: async () => diffText,
			getConfig: async () => '',
			state: { workingTreeChanges: [], indexChanges: [] },
		};
	}

	const contracts = repoAt('/work/contracts');
	const fetcher = repoAt(
		'/work/loyalty-fetcher',
		['diff --git a/svc/a.go b/svc/a.go', '--- a/svc/a.go', '+++ b/svc/a.go', '@@ -1,1 +1,2 @@'].join('\n'),
	);
	const api: GitApiLike = { repositories: [contracts, fetcher], toGitUri: (u) => u };

	test('a service pinned to a root uses that repository, not the first one', async () => {
		const service = new DiffService(() => api, fetcher.rootUri.fsPath);
		assert.strictEqual(service.getRepo(), fetcher);
		const { newLines } = await service.getChangedLines();
		assert.deepStrictEqual([...newLines.keys()], ['svc/a.go']);
	});

	test('a pinned service does not fall back to another repository', () => {
		const service = new DiffService(() => api, '/work/mindbox-sender');
		assert.strictEqual(service.getRepo(), undefined);
	});

	test('an unpinned service keeps picking by the first workspace folder', () => {
		const service = new DiffService(() => api);
		assert.ok(service.getRepo() !== undefined);
	});
});

suite('DiffService.getUserEmail', () => {
	test('returns user.email from the repo config', async () => {
		const repo = fakeRepo(async (key) => (key === 'user.email' ? 'octocat@example.com' : ''));
		const api: GitApiLike = { repositories: [repo], toGitUri: (u) => u };
		const service = new DiffService(() => api);
		assert.strictEqual(await service.getUserEmail(), 'octocat@example.com');
	});

	test('returns undefined when there is no repository', async () => {
		const api: GitApiLike = { repositories: [], toGitUri: (u) => u };
		const service = new DiffService(() => api);
		assert.strictEqual(await service.getUserEmail(), undefined);
	});

	test('returns undefined when the config value is empty', async () => {
		const repo = fakeRepo(async () => '');
		const api: GitApiLike = { repositories: [repo], toGitUri: (u) => u };
		const service = new DiffService(() => api);
		assert.strictEqual(await service.getUserEmail(), undefined);
	});

	test('returns undefined when getConfig rejects (e.g. key unset)', async () => {
		const repo = fakeRepo(async () => {
			throw new Error('no such config key');
		});
		const api: GitApiLike = { repositories: [repo], toGitUri: (u) => u };
		const service = new DiffService(() => api);
		assert.strictEqual(await service.getUserEmail(), undefined);
	});
});

suite('DiffService diff sides', () => {
	async function closeActiveEditor(): Promise<void> {
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
	}

	function tempUri(name: string): vscode.Uri {
		return vscode.Uri.file(path.join(os.tmpdir(), `hunk-review-${name}.ts`));
	}

	async function writeTemp(uri: vscode.Uri, text: string): Promise<void> {
		await vscode.workspace.fs.writeFile(uri, Buffer.from(text));
	}

	test('falls back to the scheme when no diff editor shows the document', () => {
		const service = new DiffService(() => undefined);
		assert.strictEqual(service.diffSideOf(vscode.Uri.file('/repo/src/a.ts')), 'new');
		// A `git:` document that isn't a side of an open diff is a committed revision.
		assert.strictEqual(
			service.diffSideOf(vscode.Uri.file('/repo/src/a.ts').with({ scheme: 'git', query: '{"ref":"HEAD"}' })),
			'old',
		);
	});

	test('tells the two sides of an open diff apart by document uri', async () => {
		const original = tempUri('side-old');
		const modified = tempUri('side-new');
		await writeTemp(original, 'a\n');
		await writeTemp(modified, 'b\n');
		const service = new DiffService(() => undefined);
		await vscode.commands.executeCommand('vscode.diff', original, modified, 'hunk-review sides');
		try {
			assert.strictEqual(service.diffSideOf(original), 'old');
			assert.strictEqual(service.diffSideOf(modified), 'new');
		} finally {
			await closeActiveEditor();
		}
	});

	test('resolves the document the open diff shows as the new side', async () => {
		const original = tempUri('head');
		const index = tempUri('index');
		const workingTree = tempUri('worktree');
		await writeTemp(original, 'a\n');
		await writeTemp(index, 'b\n');
		// The git extension serves the index of a staged change over the `git:` scheme, so the
		// document holding the new side of that diff is not the working tree file.
		const service = new DiffService(() => ({ repositories: [], toGitUri: () => original }));
		await vscode.commands.executeCommand('vscode.diff', original, index, 'hunk-review staged');
		try {
			assert.strictEqual(service.getModifiedUri(workingTree).toString(), index.toString());
			assert.strictEqual(service.diffSideOf(index), 'new');
		} finally {
			await closeActiveEditor();
		}
	});

	test('keeps the working tree file when no diff of it against HEAD is open', () => {
		const service = new DiffService(() => ({ repositories: [], toGitUri: () => tempUri('somewhere-else') }));
		const workingTree = tempUri('unopened');
		assert.strictEqual(service.getModifiedUri(workingTree).toString(), workingTree.toString());
	});
});
