/**
 * widgets-list@1: what a manifest's check reads of the desktop's widgets (desktop-widget@1), the way it reads
 * `tips-list.ts` and `settings-list.ts`.
 *
 * An app or a plugin lists its desktop widgets in its manifest (`widgets`, amberx-app@1 and amberx-plugin@1).
 * `shippedWidgets` takes them as the desktop's, `manifestWidgetProblems` is what a manifest's check says about them
 * and `widgetFindings` names every widget that names a command that does not exist. The rules themselves are the
 * asset type's (`engines/desktop-widget-rules.mjs`, which imports nothing): this file only hands them on, so the
 * plugin contract and the app manifest check reach nothing else.
 */
export { DESKTOP_WIDGET_CONTRACT, manifestWidgetProblems, shippedWidgets, widgetFindings } from './engines/desktop-widget-rules.mjs';
export type { DesktopWidget, WidgetFinding } from './engines/desktop-widget-rules.mjs';
