import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CommentStore, ensureGitignore } from '../commentStore.js';
import type { HunkNote } from '../types.js';

function note(noteId: string): HunkNote {
	return {
		noteId,
		source: 'agent',
		filePath: 'src/a.ts',
		hunkIndex: 0,
		newRange: [1, 1],
		body: noteId,
		createdAt: '2026-10-09T00:00:00Z',
		editable: false,
	};
}

function tmpDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'hunk-review-store-'));
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

suite('CommentStore', () => {
	test('add persists comment with pending status and reloads', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const c = await store.add('src/a.ts', { newLine: 5 }, 'check this');
		assert.strictEqual(c.status, 'pending');
		assert.strictEqual(c.filePath, 'src/a.ts');

		const store2 = new CommentStore(dir);
		const data = await store2.load();
		assert.strictEqual(data.comments.length, 1);
		assert.strictEqual(data.comments[0].id, c.id);
		assert.strictEqual(data.comments[0].target.newLine, 5);
	});

	test('add persists replyTo for a reply to a hunk note', async () => {
		const dir = tmpDir();
		const c = await new CommentStore(dir).add('src/a.ts', { newLine: 5 }, 'done', { replyTo: 'mcp:3' });
		assert.strictEqual(c.replyTo, 'mcp:3');
		const data = await new CommentStore(dir).load();
		assert.strictEqual(data.comments[0].replyTo, 'mcp:3');
	});

	test('add persists the text anchor', async () => {
		const dir = tmpDir();
		const anchor = { line: 5, text: 'const x = 1;', before: ['fn main() {'], after: ['return x;'] };
		const c = await new CommentStore(dir).add('src/a.ts', { newLine: 5 }, 'check', { anchor });
		assert.deepStrictEqual(c.anchor, anchor);
		assert.deepStrictEqual((await new CommentStore(dir).load()).comments[0].anchor, anchor);
	});

	test('reanchor moves several comments in one write', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const a = await store.add('a.ts', { newLine: 5 }, 'x', {
			anchor: { line: 5, text: 'A', before: [], after: [] },
		});
		const b = await store.add('a.ts', { newLine: 9 }, 'y', {
			anchor: { line: 9, text: 'B', before: [], after: [] },
		});

		assert.strictEqual(await store.reanchor([{ id: a.id, line: 7 }, { id: b.id, line: 11 }]), 2);

		const data = await new CommentStore(dir).load();
		const byId = new Map(data.comments.map((c) => [c.id, c]));
		assert.strictEqual(byId.get(a.id)?.target.newLine, 7);
		assert.strictEqual(byId.get(a.id)?.anchor?.line, 7);
		assert.strictEqual(byId.get(b.id)?.target.newLine, 11);
		assert.strictEqual(byId.get(b.id)?.anchor?.line, 11);
	});

	test('reanchor writes nothing when no line changed', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const a = await store.add('a.ts', { newLine: 5 }, 'x', {
			anchor: { line: 5, text: 'A', before: [], after: [] },
		});
		const file = path.join(dir, 'comments.json');
		const mtime = fs.statSync(file).mtimeMs;
		await delay(20);

		assert.strictEqual(await store.reanchor([{ id: a.id, line: 5 }]), 0);
		assert.strictEqual(fs.statSync(file).mtimeMs, mtime);
	});

	test('reanchor skips ids that vanished before the write', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const a = await store.add('a.ts', { newLine: 5 }, 'x', {
			anchor: { line: 5, text: 'A', before: [], after: [] },
		});
		await store.remove(a.id);
		const file = path.join(dir, 'comments.json');
		const mtime = fs.statSync(file).mtimeMs;
		await delay(20);

		assert.strictEqual(await store.reanchor([{ id: a.id, line: 9 }, { id: 'nope', line: 3 }]), 0);
		assert.strictEqual(fs.statSync(file).mtimeMs, mtime);
	});

	test('loads a comments.json written before notes existed as having no notes', async () => {
		const dir = tmpDir();
		fs.writeFileSync(
			path.join(dir, 'comments.json'),
			JSON.stringify({ version: 1, comments: [] }),
		);
		assert.deepStrictEqual((await new CommentStore(dir).load()).notes, []);
	});

	test('mergeNotes caches notes and keeps them after the session is gone', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		await store.mergeNotes('s1', [note('n1'), note('n2')]);
		// n2 deleted in hunk during s1: dropped. A new session s2 doesn't know n1: kept.
		await store.mergeNotes('s1', [note('n1')]);
		await store.mergeNotes('s2', [note('m1')]);
		const notes = (await new CommentStore(dir).load()).notes ?? [];
		assert.deepStrictEqual(
			notes.map((n) => [n.noteId, n.sessionId]).sort(),
			[['m1', 's2'], ['n1', 's1']],
		);
	});

	test('mergeNotes keeps comments intact under concurrent writes', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		await Promise.all([
			store.add('src/a.ts', { newLine: 1 }, 'one'),
			store.mergeNotes('s1', [note('n1')]),
			store.add('src/a.ts', { newLine: 2 }, 'two'),
		]);
		const data = await store.load();
		assert.strictEqual(data.comments.length, 2);
		assert.strictEqual(data.notes?.length, 1);
	});

	test('archive moves the given notes along with comments', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const c = await store.add('src/a.ts', { newLine: 1 }, 'one');
		await store.mergeNotes('s1', [note('n1'), note('n2')]);
		await store.archive([c.id], 'abc', ['n1']);
		assert.deepStrictEqual((await store.load()).notes?.map((n) => n.noteId), ['n2']);
		const archive = await store.loadArchive();
		assert.strictEqual(archive.notes?.[0].noteId, 'n1');
		assert.strictEqual(archive.notes?.[0].commit, 'abc');
	});

	test('update changes status and session id', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const c = await store.add('a.ts', { newLine: 1 }, 'x');
		const updated = await store.update(c.id, { status: 'sent', sessionCommentId: 'mcp:9' });
		assert.strictEqual(updated.status, 'sent');
		assert.strictEqual(updated.sessionCommentId, 'mcp:9');
	});

	test('remove deletes comment', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const c = await store.add('a.ts', { oldLine: 3 }, 'x');
		await store.remove(c.id);
		const data = await store.load();
		assert.strictEqual(data.comments.length, 0);
	});

	test('clear drops every comment and cached note but keeps the archive', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const a = await store.add('a.ts', { newLine: 1 }, 'x');
		await store.add('b.ts', { newLine: 2 }, 'y');
		await store.mergeNotes('s1', [note('n1')]);
		await store.archive([a.id], 'abc123');

		assert.strictEqual(await store.clear(), 1);

		const active = await store.load();
		assert.deepStrictEqual(active.comments, []);
		assert.deepStrictEqual(active.notes, []);
		assert.deepStrictEqual(
			(await store.loadArchive()).comments.map((c) => c.id),
			[a.id],
		);
	});

	test('clear on an empty store writes nothing and returns 0', async () => {
		const dir = tmpDir();
		assert.strictEqual(await new CommentStore(dir).clear(), 0);
		assert.strictEqual(fs.existsSync(path.join(dir, 'comments.json')), false);
	});

	test('pending returns only pending comments', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const a = await store.add('a.ts', { newLine: 1 }, 'x');
		await store.add('b.ts', { newLine: 2 }, 'y');
		await store.update(a.id, { status: 'sent' });
		const pending = await store.pending();
		assert.strictEqual(pending.length, 1);
		assert.strictEqual(pending[0].filePath, 'b.ts');
	});

	test('archive moves comments to archive.json and keeps the rest active', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const a = await store.add('a.ts', { newLine: 1 }, 'x');
		const b = await store.add('b.ts', { oldLine: 2 }, 'y');
		await store.update(a.id, { status: 'sent', sessionCommentId: 'mcp:1' });

		assert.strictEqual(await store.archive([a.id, 'missing'], 'abc123'), 1);

		const active = await store.load();
		assert.deepStrictEqual(active.comments.map((c) => c.id), [b.id]);
		const archive = await store.loadArchive();
		assert.strictEqual(archive.comments.length, 1);
		assert.strictEqual(archive.comments[0].id, a.id);
		assert.strictEqual(archive.comments[0].status, 'sent');
		assert.strictEqual(archive.comments[0].commit, 'abc123');
		assert.ok(archive.comments[0].archivedAt);
	});

	test('archive appends to an existing archive and is a no-op for unknown ids', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		const a = await store.add('a.ts', { newLine: 1 }, 'x');
		const b = await store.add('a.ts', { newLine: 2 }, 'y');
		await store.archive([a.id]);
		assert.strictEqual(await store.archive(['nope']), 0);
		await store.archive([b.id]);
		assert.deepStrictEqual(
			(await store.loadArchive()).comments.map((c) => c.id),
			[a.id, b.id],
		);
		assert.strictEqual((await store.load()).comments.length, 0);
	});

	test('rejects target with both newLine and oldLine', async () => {
		const store = new CommentStore(tmpDir());
		await assert.rejects(() => store.add('a.ts', { newLine: 1, oldLine: 2 }, 'x'));
	});

	test('ensureGitignore creates a .gitignore with * inside the given directory', async () => {
		const dir = path.join(tmpDir(), '.hunk-review');
		await ensureGitignore(dir);
		await ensureGitignore(dir);
		const content = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
		assert.strictEqual(content, '*\n');
	});

	test('add creates .gitignore in a fresh store directory', async () => {
		const dir = path.join(tmpDir(), '.hunk-review');
		await new CommentStore(dir).add('a.ts', { newLine: 1 }, 'x');
		assert.strictEqual(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), '*\n');
	});

	// A plain write truncates the store first, so a reader racing it saw a half-written file,
	// took it for corruption, renamed it away — and every comment of the review disappeared.
	test('a store caught mid-write is re-read, not quarantined', async () => {
		const dir = tmpDir();
		const file = path.join(dir, 'comments.json');
		const store = new CommentStore(dir);
		fs.writeFileSync(file, '{"version": 1, "comments": [');
		const loading = store.load();
		// The other writer finishes while the first read is in flight.
		setTimeout(
			() => fs.writeFileSync(file, JSON.stringify({ version: 1, comments: [], notes: [note('n1')] })),
			10,
		);

		const data = await loading;
		assert.deepStrictEqual(data.notes?.map((n) => n.noteId), ['n1']);
		assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.includes('.corrupt-')), []);
	});

	test('a genuinely broken store is quarantined and kept aside', async () => {
		const dir = tmpDir();
		const file = path.join(dir, 'comments.json');
		fs.writeFileSync(file, 'not json at all');

		const data = await new CommentStore(dir).load();
		assert.deepStrictEqual(data.comments, []);
		const corrupt = fs.readdirSync(dir).find((f) => f.startsWith('comments.json.corrupt-'));
		assert.ok(corrupt, 'the unparseable file is kept for recovery');
		assert.strictEqual(fs.readFileSync(path.join(dir, corrupt), 'utf8'), 'not json at all');
	});

	test('loads racing writes keep every comment', async () => {
		const dir = tmpDir();
		const store = new CommentStore(dir);
		await store.add('a.ts', { newLine: 1 }, 'first');
		for (let i = 0; i < 20; i += 1) {
			await Promise.all([
				store.add('a.ts', { newLine: i + 2 }, `c${i}`),
				store.load(),
				store.load(),
				store.pendingCount(),
			]);
		}

		assert.strictEqual((await store.load()).comments.length, 21);
		assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.includes('.corrupt-')), []);
	});

	test('a write leaves no temp file behind', async () => {
		const dir = tmpDir();
		await new CommentStore(dir).add('a.ts', { newLine: 1 }, 'x');
		assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp-')), []);
	});
});
