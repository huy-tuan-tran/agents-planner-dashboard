// Math registers as the markdown math renderer: a formula part of a reply, a doc or a review item is drawn by MathText.svelte.
import { registerRenderer } from '../registry.ts';
import MathText from './MathText.svelte';

registerRenderer('math', 'math', MathText);
