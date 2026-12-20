/** The colour themes this plugin ships (assets/color-theme, one asset@1 file each); the test hands it the same files. */
export const shipped: unknown[] = Object.values(import.meta.glob('../assets/color-theme/*.json', { eager: true, import: 'default' }));
