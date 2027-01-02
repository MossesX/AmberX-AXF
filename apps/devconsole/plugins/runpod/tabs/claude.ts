/**
 * The built-in Claude tab of the RunPod app: talk to Claude, with its own pod.
 *
 * Not ready yet: a later step of the RunPod build fills it. A tab that is not ready is not shown (tabs/builtin.ts).
 * Its screen answers page@1 blocks, drawn inside the app's tab; the app keeps the tab open while another is in view.
 */
import type { BuiltinScreen } from './builtin';

export const title = 'Claude';
export const ready = false;
export const screen: BuiltinScreen = () => [];
