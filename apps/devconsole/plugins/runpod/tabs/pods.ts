/**
 * The built-in Pods tab of the RunPod app: every pod of every tab, what it costs, and the yes before one starts.
 *
 * Not ready yet: a later step of the RunPod build fills it. A tab that is not ready is not shown (tabs/builtin.ts).
 * Its screen answers page@1 blocks, drawn inside the app's tab; the app keeps the tab open while another is in view.
 */
import type { BuiltinScreen } from './builtin';

export const title = 'Pods';
export const ready = false;
export const screen: BuiltinScreen = () => [];
