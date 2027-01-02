/**
 * The built-in Power tab of the RunPod app: how much the pods and the build slots can take.
 *
 * Not ready yet: a later step of the RunPod build fills it. A tab that is not ready is not shown (tabs/builtin.ts).
 * Its screen answers page@1 blocks, drawn inside the app's tab; the app keeps the tab open while another is in view.
 */
import type { BuiltinScreen } from './builtin';

export const title = 'Power';
export const ready = false;
export const screen: BuiltinScreen = () => [];
