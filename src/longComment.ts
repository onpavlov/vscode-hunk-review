import * as vscode from 'vscode';

/**
 * Long comments are shortened in the thread, with a link that opens the whole text.
 *
 * VS Code caps a comment thread's zone widget at 80% of the editor height and clips the rest
 * with `overflow: hidden` — no scrollbar, no hint (see `ZoneWidget._getMaximumHeightInLines`).
 * The Comments API offers no way to change that, so an agent's long reply simply lost its tail
 * in a short editor. A preview that fits plus "show the full comment" keeps the text reachable.
 */

export const FULL_COMMENT_SCHEME = 'hunk-review-comment';
export const SHOW_FULL_COMMENT_COMMAND = 'hunk-review.showFullComment';

export interface PreviewLimits {
	/** source lines kept in the preview */
	maxLines: number;
	/** characters kept in the preview — wrapped prose takes several visual lines per source line */
	maxChars: number;
}

export const DEFAULT_PREVIEW_LIMITS: PreviewLimits = { maxLines: 10, maxChars: 700 };

export interface CommentPreview {
	text: string;
	truncated: boolean;
}

const FENCE = /^\s*(```|~~~)/;

/**
 * Shortens Markdown `text` to fit the limits. Cuts on a line boundary; when even the first line
 * is too long, cuts it at a word boundary. A code fence left open by the cut is closed, so the
 * rest of the thread doesn't render as code. Trailing blank lines of the preview are dropped.
 */
export function previewComment(
	text: string,
	limits: PreviewLimits = DEFAULT_PREVIEW_LIMITS,
): CommentPreview {
	const lines = text.split(/\r?\n/);
	if (text.length <= limits.maxChars && lines.length <= limits.maxLines) {
		return { text, truncated: false };
	}

	const kept: string[] = [];
	let chars = 0;
	// Marker of the code fence the kept text is inside, '' outside any fence.
	let openFence = '';
	for (const line of lines) {
		if (kept.length >= limits.maxLines) {
			break;
		}
		if (chars + line.length > limits.maxChars) {
			// A long paragraph is cut mid-line rather than dropped, unless little room is left
			// or the line is code (a half line of code reads worse than none).
			const budget = limits.maxChars - chars;
			if (kept.length === 0 || (!openFence && budget >= MIN_PARTIAL_LINE)) {
				kept.push(cutAtWord(line, budget));
			}
			break;
		}
		kept.push(line);
		chars += line.length + 1;
		const fence = FENCE.exec(line)?.[1];
		if (fence && (!openFence || fence === openFence)) {
			openFence = openFence ? '' : fence;
		}
	}
	while (kept.length > 1 && kept[kept.length - 1].trim() === '') {
		kept.pop();
	}

	if (openFence) {
		kept.push(openFence, '…');
	} else if (FENCE.test(kept[kept.length - 1]) || kept[kept.length - 1].trim() === '') {
		// Text after a closing fence would stop it from closing.
		kept.push('…');
	} else {
		kept[kept.length - 1] += ' …';
	}
	return { text: kept.join('\n'), truncated: true };
}

/** Partial lines shorter than this are dropped: a few stray words read worse than a clean cut. */
const MIN_PARTIAL_LINE = 80;

/** First `budget` characters of `line`, cut back to the last space when it is not too far back. */
function cutAtWord(line: string, budget: number): string {
	const head = line.slice(0, budget);
	const space = head.lastIndexOf(' ');
	return (space > budget / 2 ? head.slice(0, space) : head).trimEnd();
}

/**
 * Command arguments for a Markdown link target. `encodeURIComponent` leaves parentheses as is,
 * and an unbalanced one in the text (a "1)" list item, a smiley) would end the link early.
 */
function encodeLinkArgs(args: unknown[]): string {
	return encodeURIComponent(JSON.stringify(args)).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/**
 * Comment body for the thread: the whole text when it fits, else the preview plus a link that
 * opens the full text (`SHOW_FULL_COMMENT_COMMAND`). The link carries the text itself, so the
 * command needs no lookup and works for notes from a session that has already ended.
 */
export function renderCommentBody(text: string, author: string): vscode.MarkdownString {
	const preview = previewComment(text);
	if (!preview.truncated) {
		return new vscode.MarkdownString(text);
	}
	const args = encodeLinkArgs([{ author, text }]);
	const md = new vscode.MarkdownString(
		`${preview.text}\n\n[${vscode.l10n.t('Show the full comment')}](command:${SHOW_FULL_COMMENT_COMMAND}?${args})`,
	);
	md.isTrusted = { enabledCommands: [SHOW_FULL_COMMENT_COMMAND] };
	return md;
}

/** Read-only document holding a comment's full text; the text travels in the URI query. */
export function fullCommentUri(author: string, text: string): vscode.Uri {
	// The path only names the tab; slashes in the author would add path segments.
	const name = author.replace(/[\\/]/g, '-');
	return vscode.Uri.from({
		scheme: FULL_COMMENT_SCHEME,
		path: `/${vscode.l10n.t('Comment from {0}', name)}.md`,
		query: text,
	});
}

/** Serves `hunk-review-comment:` documents and registers the command behind the link. */
export function registerFullComment(): vscode.Disposable {
	return vscode.Disposable.from(
		vscode.workspace.registerTextDocumentContentProvider(FULL_COMMENT_SCHEME, {
			provideTextDocumentContent: (uri) => uri.query,
		}),
		vscode.commands.registerCommand(
			SHOW_FULL_COMMENT_COMMAND,
			async (args?: { author?: string; text?: string }) => {
				if (typeof args?.text !== 'string') {
					return;
				}
				const uri = fullCommentUri(args.author ?? '', args.text);
				try {
					// Rendered Markdown, beside the diff so the commented code stays in view.
					await vscode.commands.executeCommand('markdown.showPreviewToSide', uri);
				} catch {
					// The built-in Markdown extension can be disabled: show the source instead.
					const doc = await vscode.workspace.openTextDocument(uri);
					await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside });
				}
			},
		),
	);
}
