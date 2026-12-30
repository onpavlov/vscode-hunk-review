import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { buildThreadDescriptors, CommentBridge } from '../commentBridge.js';
import type { CommentStore } from '../commentStore.js';
import type { StoredComment, HunkNote } from '../types.js';

function stored(over: Partial<StoredComment>): StoredComment {
	return {
		id: 'c1',
		filePath: 'src/a.ts',
		target: { newLine: 10 },
		summary: 'ours',
		status: 'pending',
		createdAt: '2026-09-10T00:00:00Z',
		...over,
	};
}

suite('buildThreadDescriptors', () => {
	test('our comment and agent note on same line merge into one thread', () => {
		const note: HunkNote = {
			noteId: 'n1',
			source: 'agent',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			newRange: [10, 10],
			body: 'agent reply',
			createdAt: '2026-09-10T00:00:01Z',
			editable: false,
		};
		const desc = buildThreadDescriptors([stored({ status: 'sent' })], [note]);
		assert.strictEqual(desc.length, 1);
		assert.strictEqual(desc[0].comments.length, 2);
		assert.strictEqual(desc[0].comments[0].author, 'You');
		assert.strictEqual(desc[0].comments[0].label, 'sent');
		assert.strictEqual(desc[0].comments[1].author, 'AI Agent');
		assert.strictEqual(desc[0].comments[1].label, undefined);
		assert.strictEqual(desc[0].collapsed, true);
	});

	test('an agent reply to a comment on a deleted line joins its thread on the old side', () => {
		const note = (over: Partial<HunkNote>): HunkNote => ({
			noteId: 'mcp:1',
			source: 'agent',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			oldRange: [13, 13],
			body: '',
			createdAt: '2026-09-10T00:00:01Z',
			editable: false,
			...over,
		});
		const desc = buildThreadDescriptors(
			[stored({ status: 'sent', sessionCommentId: 'mcp:1', target: { oldLine: 13 } })],
			[
				note({ author: 'user', body: 'ours' }),
				note({ noteId: 'mcp:2', parentId: 'mcp:1', body: 'reply' }),
			],
		);
		assert.deepStrictEqual(
			desc.map((d) => [d.side, d.start, d.comments.map((c) => c.body)]),
			[['old', 13, ['ours', 'reply']]],
		);
	});

	test('the whole discussion follows a re-anchored comment', () => {
		// The store moved our comment to line 20; hunk still has the notes on line 10.
		const note = (noteId: string, parentId: string, body: string): HunkNote => ({
			noteId,
			parentId,
			source: 'agent',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			newRange: [10, 10],
			body,
			createdAt: '2026-09-10T00:00:01Z',
			editable: false,
		});
		const desc = buildThreadDescriptors(
			[
				stored({ status: 'sent', sessionCommentId: 'mcp:1', target: { newLine: 20 } }),
				stored({
					id: 'c2',
					status: 'sent',
					sessionCommentId: 'mcp:3',
					replyTo: 'mcp:2',
					summary: 'our answer',
					createdAt: '2026-09-10T00:00:02Z',
				}),
			],
			[note('mcp:2', 'mcp:1', 'question'), note('mcp:4', 'mcp:3', 'done')],
		);
		assert.deepStrictEqual(
			desc.map((d) => [d.start, d.comments.map((c) => c.body)]),
			[[20, ['ours', 'question', 'our answer', 'done']]],
		);
	});

	test('our echoed comment from the session is filtered out', () => {
		const echo: HunkNote = {
			noteId: 'mcp:9',
			source: 'agent',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			newRange: [10, 10],
			body: 'ours',
			createdAt: '2026-09-10T00:00:01Z',
			editable: false,
		};
		const desc = buildThreadDescriptors([stored({ status: 'sent', sessionCommentId: 'mcp:9' })], [echo]);
		assert.strictEqual(desc.length, 1);
		assert.strictEqual(desc[0].comments.length, 1);
		assert.strictEqual(desc[0].comments[0].author, 'You');
	});

	test('a note on the old line of a re-anchored sent comment is filtered by sessionCommentId', () => {
		// The store moved our comment down after an insertion above; hunk still reports the old line.
		const note: HunkNote = {
			noteId: 'mcp:9',
			source: 'agent',
			author: 'user',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			newRange: [10, 10],
			body: 'ours',
			createdAt: '2026-09-10T00:00:01Z',
			editable: false,
		};
		const desc = buildThreadDescriptors(
			[stored({ status: 'sent', sessionCommentId: 'mcp:9', target: { newLine: 14 } })],
			[note],
		);

		// Without the id filter the note would land on line 10 as a second thread.
		assert.strictEqual(desc.length, 1);
		assert.strictEqual(desc[0].start, 14);
		assert.strictEqual(desc[0].comments.length, 1);
	});

	test('agent note without our thread creates read-only thread', () => {
		const note: HunkNote = {
			noteId: 'n2',
			source: 'user',
			filePath: 'src/b.ts',
			hunkIndex: 0,
			newRange: [3, 4],
			body: 'human note',
			createdAt: '2026-09-10T00:00:02Z',
			editable: false,
		};
		const desc = buildThreadDescriptors([], [note]);
		assert.strictEqual(desc.length, 1);
		assert.strictEqual(desc[0].file, 'src/b.ts');
		assert.strictEqual(desc[0].start, 3);
		assert.strictEqual(desc[0].end, 4);
		assert.strictEqual(desc[0].comments[0].readOnly, true);
		assert.strictEqual(desc[0].comments[0].label, 'note');
		assert.strictEqual(desc[0].collapsed, true);
	});

	test('a note written by the user shows as You, without a Reply button', () => {
		const own: HunkNote = {
			noteId: 'mcp:7',
			source: 'agent',
			author: 'user',
			filePath: 'src/c.ts',
			hunkIndex: 0,
			newRange: [12, 12],
			body: 'is Merged a real status?',
			createdAt: '2026-09-10T00:00:03Z',
			editable: false,
		};
		const answer: HunkNote = {
			...own,
			noteId: 'mcp:8',
			parentId: 'mcp:7',
			author: undefined,
			body: 'no, it was a placeholder',
			createdAt: '2026-09-10T00:00:04Z',
		};
		const desc = buildThreadDescriptors([], [own, answer]);
		assert.strictEqual(desc.length, 1);
		assert.deepStrictEqual(
			desc[0].comments.map((c) => [c.author, c.avatar, c.label, c.canReply]),
			[
				['You', 'user', undefined, false],
				['AI Agent', 'agent', '↳ reply to You', true],
			],
		);
	});

	test('pending and stale comments stay separate read-only rules', () => {
		const desc = buildThreadDescriptors(
			[
				stored({ id: 'p', target: { newLine: 1 }, status: 'pending' }),
				stored({ id: 's', target: { newLine: 2 }, status: 'sent' }),
				stored({ id: 'x', target: { newLine: 3 }, status: 'stale' }),
			],
			[],
		);
		assert.strictEqual(desc.length, 3);
		assert.strictEqual(desc[0].comments[0].readOnly, false);
		assert.strictEqual(desc[1].comments[0].readOnly, true);
		assert.strictEqual(desc[2].comments[0].readOnly, true);
		// A pending thread stays open (it still needs the user's attention);
		// already-sent or stale threads collapse to keep the diff compact.
		assert.strictEqual(desc[0].collapsed, false);
		assert.strictEqual(desc[1].collapsed, true);
		assert.strictEqual(desc[2].collapsed, true);
	});

	test('a comment on a deleted line is tagged with side "old"', () => {
		const desc = buildThreadDescriptors([stored({ target: { oldLine: 7 } })], []);
		assert.strictEqual(desc.length, 1);
		assert.strictEqual(desc[0].side, 'old');
		assert.strictEqual(desc[0].start, 7);
	});

	test('an old-line comment and a new-line comment on the same line number stay separate threads', () => {
		const desc = buildThreadDescriptors(
			[
				stored({ id: 'o', target: { oldLine: 5 } }),
				stored({ id: 'n', target: { newLine: 5 } }),
			],
			[],
		);
		assert.strictEqual(desc.length, 2);
		assert.strictEqual(desc.find((d) => d.comments[0].storeId === 'o')?.side, 'old');
		assert.strictEqual(desc.find((d) => d.comments[0].storeId === 'n')?.side, 'new');
	});

	test('hunk notes carry their note id so Reply can answer them; own comments do not', () => {
		const note: HunkNote = {
			noteId: 'mcp:1',
			source: 'agent',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			newRange: [10, 10],
			body: 'agent',
			createdAt: '2026-09-10T00:00:01Z',
			editable: false,
		};
		const desc = buildThreadDescriptors([stored({ status: 'sent', sessionCommentId: 'mcp:0' })], [note]);
		assert.deepStrictEqual(desc[0].comments.map((c) => c.noteId), [undefined, 'mcp:1']);
	});

	test('a pending reply renders after the agent note it answers', () => {
		const note: HunkNote = {
			noteId: 'mcp:1',
			source: 'agent',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			newRange: [10, 10],
			body: 'agent',
			createdAt: '2026-09-10T00:00:01Z',
			editable: false,
		};
		const desc = buildThreadDescriptors(
			[
				stored({ id: 'q', status: 'sent', createdAt: '2026-09-10T00:00:00Z' }),
				stored({ id: 'r', summary: 'reply', replyTo: 'mcp:1', createdAt: '2026-09-10T00:00:09Z' }),
			],
			[note],
		);
		assert.deepStrictEqual(desc[0].comments.map((c) => c.body), ['ours', 'agent', 'reply']);
	});

	test('replies follow their parent depth-first and get a "reply to" label', () => {
		const note = (noteId: string, createdAt: string, parentId?: string): HunkNote => ({
			noteId,
			parentId,
			source: 'agent',
			filePath: 'src/a.ts',
			hunkIndex: 0,
			newRange: [10, 10],
			body: noteId,
			createdAt,
			editable: false,
		});
		const desc = buildThreadDescriptors(
			[
				stored({
					id: 'r1',
					summary: 'r1',
					status: 'sent',
					sessionCommentId: 'mcp:r1',
					replyTo: 'n1',
					createdAt: '2026-09-10T00:00:03Z',
				}),
			],
			[
				note('n1', '2026-09-10T00:00:01Z'),
				note('n3', '2026-09-10T00:00:02Z'),
				note('n2', '2026-09-10T00:00:04Z', 'mcp:r1'),
			],
		);
		assert.strictEqual(desc.length, 1);
		assert.deepStrictEqual(
			desc[0].comments.map((c) => [c.body, c.label]),
			[
				['n1', undefined],
				['r1', '↳ reply to AI Agent · sent'],
				['n2', '↳ reply to You'],
				['n3', undefined],
			],
		);
	});

	test('pending gets edit+delete, stale gets delete only, sent gets neither', () => {
		const desc = buildThreadDescriptors(
			[
				stored({ id: 'p', target: { newLine: 1 }, status: 'pending' }),
				stored({ id: 's', target: { newLine: 2 }, status: 'sent' }),
				stored({ id: 'x', target: { newLine: 3 }, status: 'stale' }),
			],
			[],
		);
		assert.strictEqual(desc[0].comments[0].contextValue, 'pending');
		assert.strictEqual(desc[0].comments[0].storeId, 'p');
		assert.strictEqual(desc[1].comments[0].contextValue, undefined);
		assert.strictEqual(desc[1].comments[0].storeId, undefined);
		assert.strictEqual(desc[2].comments[0].contextValue, 'stale');
		assert.strictEqual(desc[2].comments[0].storeId, 'x');
	});
});

suite('CommentBridge.provideCommentingRanges (repository root)', () => {
	const repoRoot = vscode.Uri.file('/work/loyalty-fetcher');
	const changed = async () => ({
		newLines: new Map([['services/a.go', [{ start: 3, end: 5 }]]]),
		oldLines: new Map(),
	});
	const bridge = new CommentBridge(
		{} as unknown as CommentStore,
		async () => [],
		changed,
		(file) => vscode.Uri.file(file),
		() => undefined,
		() => false,
		undefined,
		() => 'new',
		repoRoot,
	);
	const documentAt = (fsPath: string) => ({ uri: vscode.Uri.file(fsPath) }) as vscode.TextDocument;

	test('offers the changed lines of a file, keyed relative to the repository root', async () => {
		const ranges = await bridge.provideCommentingRanges(
			documentAt('/work/loyalty-fetcher/services/a.go'),
		);
		assert.strictEqual(ranges.length, 1);
		assert.strictEqual(ranges[0].start.line, 2);
		assert.strictEqual(ranges[0].end.line, 4);
	});

	test('offers nothing for a file of another repository', async () => {
		const ranges = await bridge.provideCommentingRanges(
			documentAt('/work/contracts/services/a.go'),
		);
		assert.deepStrictEqual(ranges, []);
	});

	test('offers nothing on a side the hunk adds no lines to', async () => {
		// A pure deletion (`+4,0`) records a new-side range with end < start — not a range
		// VS Code can show, so it must not reach the comment controller.
		const deletionOnly = new CommentBridge(
			{} as unknown as CommentStore,
			async () => [],
			async () => ({
				newLines: new Map([['services/b.go', [{ start: 4, end: 3 }]]]),
				oldLines: new Map(),
			}),
			(file) => vscode.Uri.file(file),
			() => undefined,
			() => false,
			undefined,
			() => 'new',
			repoRoot,
		);
		const ranges = await deletionOnly.provideCommentingRanges(
			documentAt('/work/loyalty-fetcher/services/b.go'),
		);
		assert.deepStrictEqual(ranges, []);
	});
});
