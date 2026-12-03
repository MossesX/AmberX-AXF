// IDE layout and docking engine for the Android Builder.
//
//   import { mountLayout } from './layouts/index.mjs';
//   const layout = mountLayout(rootEl, host);
//
// See README.md for the contract.

export { mountLayout } from './mount.mjs';
export { createLayoutController, readPanes } from './controller.mjs';
export { createLayoutStore, userIdOf } from './store.mjs';
export { paneMenuItems } from './menu.mjs';
export * from './state.mjs';
