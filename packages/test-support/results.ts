// Result unions read the way a test asserts on them: the status a refusal carries (an HttpError, a StatusFailure), or the type of the
// image a lookup found. A wrong outcome then fails the assertion with what came back instead of reading a field the result lacks.
import type { ImageLookup } from '@agent-planner/core/types/docs.ts';

/** The `status` of a result that has one (a refusal), undefined for one that has none (a plain success). */
export const statusOf = (result: object) => ('status' in result ? result.status : undefined);

/** The type of the image an image lookup (resolveAttachment, resolveAsset, resolveCommentImage) found, or the status it refused with. */
export const lookupType = (lookup: ImageLookup) => ('status' in lookup ? `refused with ${lookup.status}` : lookup.type);
