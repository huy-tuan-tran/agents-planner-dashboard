// Chat visuals register as two renderers: a visual of a reply in place (ReplyBody asks for `chat-visual`) and a visual full size in the
// lightbox (Lightbox asks for `chat-visual-frame`).
import { registerRenderer } from '../registry.ts';
import ExpandedVisual from './ExpandedVisual.svelte';
import ReplyVisual from './ReplyVisual.svelte';

registerRenderer('chat-visual', 'chat-visuals', ReplyVisual);
registerRenderer('chat-visual-frame', 'chat-visuals', ExpandedVisual);
