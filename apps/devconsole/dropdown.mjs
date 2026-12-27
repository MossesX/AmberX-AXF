/**
 * The framework's drop-down, where the page's script looks for it (`./dropdown.mjs`, beside main.mjs).
 *
 * The drop-down is the framework's (dropdown@1, framework/core/dropdown.mjs). The host serves that file itself at
 * /dropdown.mjs and the image copies it into ./web, so this file is never served and never in the image: it is only
 * what the import finds when main.mjs is run straight from the repo (the page's own tests, page-errors.test.mjs and
 * clickthrough.test.mjs). It holds nothing of its own.
 */
export * from '../../framework/core/dropdown.mjs';
