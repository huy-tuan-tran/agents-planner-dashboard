// The result shapes functions return instead of throwing: check `ok` first, then read the fields of that branch.

/** A refusal with a message meant for the person who asked (a CLI prints it, a route sends it). */
export interface Failure {
	ok: false;
	error: string;
}

/** `{ ok: true, ...fields }` or a Failure. */
export type Result<Fields extends object = {}> = ({ ok: true } & Fields) | Failure;

/** A refusal that also carries the HTTP status a route answers with (the pending store's moves). */
export interface StatusFailure {
	ok: false;
	status: number;
	error: string;
}

/** `{ ok: true, status: 200, ...fields }` or a StatusFailure. */
export type StatusResult<Fields extends object = {}> = ({ ok: true; status: 200 } & Fields) | StatusFailure;

/** A failure without `ok` (an image lookup): the HTTP status and its message. */
export interface HttpError {
	status: number;
	error: string;
}
