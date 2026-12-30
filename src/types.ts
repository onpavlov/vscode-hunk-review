export type CommentStatus = 'pending' | 'sent' | 'stale';

export interface CommentTarget {
	newLine?: number;
	oldLine?: number;
}

/**
 * Content anchor of a comment: the text of the line it was placed on plus the lines around it,
 * all trimmed. Lets the comment follow its code when lines above it are inserted or deleted.
 */
export interface TextAnchor {
	/** 1-based line number at capture time; also the last known line. */
	line: number;
	/** Trimmed text of the commented line. Never empty — a blank line gets no anchor. */
	text: string;
	/** Trimmed lines above, nearest first: before[0] sits at line-1. */
	before: string[];
	/** Trimmed lines below, nearest first: after[0] sits at line+1. */
	after: string[];
}

export interface StoredComment {
	id: string;
	filePath: string;
	target: CommentTarget;
	summary: string;
	status: CommentStatus;
	sessionCommentId?: string;
	/** hunk note id this comment replies to; sent as `replyTo` instead of a line anchor */
	replyTo?: string;
	/** content anchor, absent on comments created before it existed and on replies */
	anchor?: TextAnchor;
	createdAt: string;
}

/** A comment moved out of the active store after the commit that included its lines. */
export interface ArchivedComment extends StoredComment {
	archivedAt: string;
	/** HEAD commit sha at the time of archiving (the commit that swallowed the change). */
	commit?: string;
}

export interface CommentArchiveData {
	version: 1;
	comments: ArchivedComment[];
	/** absent in archives written before notes were persisted */
	notes?: ArchivedNote[];
}

export interface CommentStoreData {
	version: 1;
	comments: StoredComment[];
	/**
	 * hunk notes (agent replies, TUI notes) cached from the live session, so they outlive it.
	 * Optional on disk: files written before 0.5.0 have no `notes` and load as [].
	 */
	notes?: StoredNote[];
}

/** A hunk note persisted in comments.json, tagged with the session it was read from. */
export interface StoredNote extends HunkNote {
	sessionId?: string;
}

export interface ArchivedNote extends StoredNote {
	archivedAt: string;
	commit?: string;
}

export interface HunkSession {
	sessionId: string;
	pid?: number;
	repoRoot: string;
	title?: string;
}

export interface SessionListResult {
	sessions: HunkSession[];
}

export interface AppliedComment {
	commentId: string;
	filePath: string;
	side: string;
	line: number;
}

export interface ApplyResult {
	applied: AppliedComment[];
}

export interface HunkNote {
	noteId: string;
	parentId?: string;
	source: string;
	/**
	 * Who wrote the note: 'user' for the human's own comments. Independent of `source`,
	 * which only says through which channel hunk exposes the note (comments written by
	 * the human through an agent API still carry `source: 'agent'`).
	 */
	author?: string;
	filePath: string;
	hunkIndex: number;
	/** Lines on the new side; absent when the note sits on a deleted line (then `oldRange` is set). */
	newRange?: [number, number];
	/** Lines on the original (HEAD) side, for notes on deleted lines and replies to them. */
	oldRange?: [number, number];
	body: string;
	createdAt: string;
	editable: boolean;
}

export interface NoteListResult {
	comments: HunkNote[];
}

export interface HunkReviewFile {
	path: string;
	hunks: Array<{ newStart: number; newLines: number }>;
}

export interface HunkReviewResult {
	files: HunkReviewFile[];
}
