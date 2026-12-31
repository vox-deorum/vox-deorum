/** A refused library request, with the HTTP status that explains it. */
export class LibraryError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 503) { super(message); }
}

/** Refuse a paper the person may not read, without saying whose it is. */
export function paperHidden(): LibraryError {
  return new LibraryError('You cannot read this paper in the game yet.', 403);
}

/** Refuse a paper the game does not have. */
export function paperMissing(): LibraryError {
  return new LibraryError('This game has no such paper.', 404);
}

/** Refuse to open the game being played as a past one, so that its secrets stay with the rules of play. */
export function gameRunning(): LibraryError {
  return new LibraryError('This game is being played now.', 409);
}

/** Refuse an issue that was not published, or not yet. */
export function issueMissing(): LibraryError {
  return new LibraryError('This issue is not available.', 404);
}
