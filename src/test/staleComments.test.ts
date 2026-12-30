import * as assert from 'node:assert';
import {
	findOutOfDiffCommentIds,
	findOutOfDiffNoteIds,
	findStaleCommentIds,
	hunksToChangedLines,
	isLineInDiff,
} from '../staleComments.js';
import type { HunkReviewResult } from '../types.js';
import type { StoredComment } from '../types.js';
import type { LineRange } from '../diffService.js';

function comment(id: string, filePath: string, line: number, status: StoredComment['status'] = 'pending'): StoredComment {
	return {
		id,
		filePath,
		target: { newLine: line },
		summary: `note ${id}`,
		status,
		createdAt: '2026-09-12T00:00:00Z',
	};
}

function deletedLineComment(id: string, filePath: string, line: number): StoredComment {
	return {
		id,
		filePath,
		target: { oldLine: line },
		summary: `note ${id}`,
		status: 'pending',
		createdAt: '2026-09-12T00:00:00Z',
	};
}

suite('findStaleCommentIds', () => {
	const changed = {
		newLines: new Map<string, LineRange[]>([['a.ts', [{ start: 2, end: 4 }]]]),
		oldLines: new Map<string, LineRange[]>(),
	};

	test('keeps pending comments whose line falls in a changed range', () => {
		const ids = findStaleCommentIds([comment('c1', 'a.ts', 3)], changed);
		assert.deepStrictEqual(ids, []);
	});

	test('marks pending comments outside every changed range stale', () => {
		const ids = findStaleCommentIds([comment('c1', 'a.ts', 10)], changed);
		assert.deepStrictEqual(ids, ['c1']);
	});

	test('never marks a pending reply stale: hunk anchors it to its parent note', () => {
		const ids = findStaleCommentIds([{ ...comment('r1', 'a.ts', 10), replyTo: 'mcp:1' }], changed);
		assert.deepStrictEqual(ids, []);
	});

	test('marks pending comments in files without changes stale', () => {
		const ids = findStaleCommentIds([comment('c1', 'gone.ts', 2)], changed);
		assert.deepStrictEqual(ids, ['c1']);
	});

	test('never marks sent or stale comments', () => {
		const ids = findStaleCommentIds(
			[comment('s1', 'a.ts', 10, 'sent'), comment('s2', 'a.ts', 10, 'stale')],
			changed,
		);
		assert.deepStrictEqual(ids, []);
	});

	test('several comments: only out-of-range pending ids returned', () => {
		const ids = findStaleCommentIds(
			[
				comment('in', 'a.ts', 2),
				comment('out', 'a.ts', 9),
				comment('other-file', 'b.ts', 1),
			],
			changed,
		);
		assert.deepStrictEqual(ids, ['out', 'other-file']);
	});

	test('deleted-line comment is checked against the old-side ranges, not new', () => {
		const changedWithOld = {
			newLines: new Map<string, LineRange[]>([['a.ts', [{ start: 2, end: 4 }]]]),
			oldLines: new Map<string, LineRange[]>([['a.ts', [{ start: 8, end: 9 }]]]),
		};
		// line 3 is a new-side range, not an old-side one → stale despite matching newLines
		assert.deepStrictEqual(
			findStaleCommentIds([deletedLineComment('c1', 'a.ts', 3)], changedWithOld),
			['c1'],
		);
		// line 8 falls inside the old-side range → kept
		assert.deepStrictEqual(
			findStaleCommentIds([deletedLineComment('c2', 'a.ts', 8)], changedWithOld),
			[],
		);
	});

	suite('findOutOfDiffCommentIds', () => {
		const changed = {
			newLines: new Map<string, LineRange[]>([['a.ts', [{ start: 2, end: 4 }]]]),
			oldLines: new Map<string, LineRange[]>(),
		};

		test('returns comments of every status that left the diff, keeps the ones still inside', () => {
			const ids = findOutOfDiffCommentIds(
				[
					comment('in', 'a.ts', 3, 'sent'),
					comment('sent-out', 'a.ts', 10, 'sent'),
					comment('pending-out', 'b.ts', 1),
					comment('stale-out', 'a.ts', 9, 'stale'),
				],
				changed,
			);
			assert.deepStrictEqual(ids, ['sent-out', 'pending-out', 'stale-out']);
		});

		test('everything is out of an empty diff', () => {
			const empty = { newLines: new Map<string, LineRange[]>(), oldLines: new Map<string, LineRange[]>() };
			assert.deepStrictEqual(
				findOutOfDiffCommentIds([comment('c1', 'a.ts', 3), deletedLineComment('c2', 'a.ts', 8)], empty),
				['c1', 'c2'],
			);
		});
	});

	suite('isLineInDiff', () => {
		const changed = {
			newLines: new Map<string, LineRange[]>([['a.ts', [{ start: 2, end: 4 }]]]),
			oldLines: new Map<string, LineRange[]>([['a.ts', [{ start: 8, end: 9 }]]]),
		};

		test('new-side line inside / outside a changed range', () => {
			assert.strictEqual(isLineInDiff('a.ts', { newLine: 2 }, changed), true);
			assert.strictEqual(isLineInDiff('a.ts', { newLine: 5 }, changed), false);
		});

		test('file without changes has no commentable lines', () => {
			assert.strictEqual(isLineInDiff('clean.ts', { newLine: 1 }, changed), false);
		});

		test('old-side line is checked against the old-side ranges', () => {
			assert.strictEqual(isLineInDiff('a.ts', { oldLine: 8 }, changed), true);
			assert.strictEqual(isLineInDiff('a.ts', { oldLine: 3 }, changed), false);
		});
	});

	suite('hunksToChangedLines', () => {
		test('converts session review hunks to per-file line ranges', () => {
			const review: HunkReviewResult = {
				files: [
					{ path: 'a.ts', hunks: [{ newStart: 10, newLines: 3 }] },
					{ path: 'b.ts', hunks: [{ newStart: 1, newLines: 1 }] },
				],
			};
			const changed = hunksToChangedLines(review);
			assert.deepStrictEqual(changed.get('a.ts'), [{ start: 10, end: 12 }]);
			assert.deepStrictEqual(changed.get('b.ts'), [{ start: 1, end: 1 }]);
		});

		test('empty review yields empty map', () => {
			assert.strictEqual(hunksToChangedLines({ files: [] }).size, 0);
		});
	});
});

suite('findOutOfDiffNoteIds', () => {
	test('returns notes whose new-side anchor left the diff', () => {
		const changed = {
			newLines: new Map<string, LineRange[]>([['a.ts', [{ start: 2, end: 4 }]]]),
			oldLines: new Map<string, LineRange[]>(),
		};
		const note = (noteId: string, filePath: string, line: number) => ({
			noteId,
			source: 'agent',
			filePath,
			hunkIndex: 0,
			newRange: [line, line] as [number, number],
			body: '',
			createdAt: '',
			editable: false,
		});
		const ids = findOutOfDiffNoteIds(
			[note('in', 'a.ts', 3), note('out', 'a.ts', 9), note('gone', 'b.ts', 1)],
			changed,
		);
		assert.deepStrictEqual(ids, ['out', 'gone']);
	});

	test('a note on a deleted line is checked against the old side', () => {
		const changed = {
			newLines: new Map<string, LineRange[]>([['a.ts', [{ start: 1, end: 2 }]]]),
			oldLines: new Map<string, LineRange[]>([['a.ts', [{ start: 10, end: 14 }]]]),
		};
		const note = (noteId: string, line: number) => ({
			noteId,
			source: 'agent',
			filePath: 'a.ts',
			hunkIndex: 0,
			oldRange: [line, line] as [number, number],
			body: '',
			createdAt: '',
			editable: false,
		});
		assert.deepStrictEqual(findOutOfDiffNoteIds([note('in', 13), note('out', 1)], changed), ['out']);
	});
});

suite('staging a change takes its comments out of the review', () => {
	function comment(id: string, filePath: string, line: number): StoredComment {
		return {
			id,
			filePath,
			target: { newLine: line },
			summary: id,
			status: 'pending',
			createdAt: '2026-09-10T00:00:00Z',
		};
	}

	test('a comment whose line was staged is stale, so it is not sent', () => {
		// The index is not part of the review surface: after `git add` the line is no longer in
		// the working tree diff, so the comment cannot be sent and is reported as stale.
		const beforeStaging = { newLines: new Map([['a.go', [{ start: 10, end: 12 }]]]), oldLines: new Map<string, never[]>() };
		const afterStaging = {
			newLines: new Map([['b.go', [{ start: 1, end: 2 }]]]),
			oldLines: new Map<string, never[]>(),
		};
		const commentOnA = comment('c1', 'a.go', 10);
		assert.deepStrictEqual(findStaleCommentIds([commentOnA], beforeStaging), []);
		assert.deepStrictEqual(findStaleCommentIds([commentOnA], afterStaging), ['c1']);
	});
});
