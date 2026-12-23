import * as assert from 'node:assert';
import * as vscode from 'vscode';
import {
	fullCommentUri,
	previewComment,
	renderCommentBody,
	SHOW_FULL_COMMENT_COMMAND,
} from '../longComment.js';

const limits = { maxLines: 4, maxChars: 200 };

suite('previewComment', () => {
	test('a comment within the limits is kept as is', () => {
		const text = 'short\n\nreply';
		assert.deepStrictEqual(previewComment(text, limits), { text, truncated: false });
	});

	test('too many lines: cut on a line boundary, trailing blank lines dropped', () => {
		const text = ['one', 'two', '', 'three', 'four', 'five'].join('\n');
		assert.deepStrictEqual(previewComment(text, { maxLines: 3, maxChars: 200 }), {
			text: 'one\ntwo …',
			truncated: true,
		});
	});

	test('a long paragraph is cut at a word boundary, not dropped', () => {
		const text = 'Intro\n' + 'word '.repeat(100);
		const { text: preview, truncated } = previewComment(text, limits);
		assert.ok(truncated);
		assert.ok(preview.startsWith('Intro\nword word'), preview);
		assert.ok(preview.endsWith('word …'), preview);
		assert.ok(preview.length <= limits.maxChars + 2, `${preview.length}`);
	});

	test('a single overlong line is cut too', () => {
		const { text } = previewComment('x'.repeat(500), limits);
		assert.strictEqual(text, 'x'.repeat(200) + ' …');
	});

	test('a code fence left open by the cut is closed with the same marker', () => {
		const text = ['Code:', '~~~go', 'a := 1', 'b := 2', 'c := 3', '~~~'].join('\n');
		assert.strictEqual(previewComment(text, limits).text, 'Code:\n~~~go\na := 1\nb := 2\n~~~\n…');
	});

	test('the ellipsis does not break a closing fence', () => {
		const text = ['```', 'x', '```', 'after', 'more'].join('\n');
		assert.strictEqual(previewComment(text, { maxLines: 3, maxChars: 200 }).text, '```\nx\n```\n…');
	});
});

suite('renderCommentBody', () => {
	test('a short comment renders without a link', () => {
		const md = renderCommentBody('**ok**', 'AI Agent');
		assert.strictEqual(md.value, '**ok**');
		assert.ok(!md.isTrusted);
	});

	test('a long comment links to the full text and trusts only that command', () => {
		const text = 'line\n'.repeat(50);
		const md = renderCommentBody(text, 'AI Agent');
		const link = /\(command:([^?]+)\?([^)]+)\)$/.exec(md.value);
		assert.ok(link, md.value);
		assert.strictEqual(link[1], SHOW_FULL_COMMENT_COMMAND);
		assert.deepStrictEqual(JSON.parse(decodeURIComponent(link[2])), [{ author: 'AI Agent', text }]);
		assert.deepStrictEqual(md.isTrusted, { enabledCommands: [SHOW_FULL_COMMENT_COMMAND] });
	});

	test('parentheses in the text do not end the link early', () => {
		const text = '1) first (a);\n2) second :(\n'.repeat(20);
		const md = renderCommentBody(text, 'Agent (AI)');
		const link = /\(command:[^?]+\?([^()\s]+)\)$/.exec(md.value);
		assert.ok(link, md.value);
		assert.deepStrictEqual(JSON.parse(decodeURIComponent(link[1])), [{ author: 'Agent (AI)', text }]);
	});

	test('the full text survives the document URI round trip', () => {
		const text = 'a & b ? c # d %20 / e\nновая строка';
		const uri = vscode.Uri.parse(fullCommentUri('a/b', text).toString());
		assert.strictEqual(uri.query, text);
		assert.ok(!uri.path.slice(1).includes('/'), uri.path);
	});
});
