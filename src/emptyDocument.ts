import * as vscode from 'vscode';

/**
 * Scheme of the stand-in document for a side of the review diff that has no file: the HEAD
 * version of a file that does not exist there yet (untracked, or added to the index and edited
 * since), or the working tree side of a deleted file. `git:` cannot serve either — VS Code then
 * refuses to open the editor with "The file was not found" — so the missing side is a virtual
 * document shaped like the real file: same path, so the diff header still names the file, and
 * no content, so every line of the other side reads as added/removed.
 */
export const EMPTY_DOCUMENT_SCHEME = 'hunk-review-empty';

/** Empty document for `uri`; the path is kept so the diff editor labels the side with the file name. */
export function emptyDocumentUri(uri: vscode.Uri): vscode.Uri {
	return uri.with({ scheme: EMPTY_DOCUMENT_SCHEME, query: '', fragment: '' });
}

/** Serves every `hunk-review-empty:` document as an empty file. Register once at activation. */
export function registerEmptyDocumentProvider(): vscode.Disposable {
	return vscode.workspace.registerTextDocumentContentProvider(EMPTY_DOCUMENT_SCHEME, {
		provideTextDocumentContent: () => '',
	});
}
