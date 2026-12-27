/**
 * The desktop widgets' rules, where the page's script looks for them (`./desktop-widget-rules.mjs`, beside main.mjs).
 *
 * The rules are the framework's (desktop-widget@1, framework/core/engines/desktop-widget-rules.mjs). The host serves
 * that file itself at /desktop-widget-rules.mjs and the image copies it into ./web, so this file is never served and
 * never in the image: it is only what the import finds when main.mjs is run straight from the repo (the page's own
 * tests, page-errors.test.mjs and clickthrough.test.mjs). It holds no rule of its own.
 */
export * from '../../framework/core/engines/desktop-widget-rules.mjs';
