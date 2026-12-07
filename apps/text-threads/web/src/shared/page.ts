/** Document-level duties of the shared page: the tab title and the promise that search engines stay away. */

export const NOINDEX = 'noindex, nofollow';

/**
 * Makes sure the page carries `<meta name="robots">` with noindex. One that already says noindex is left as it is;
 * a missing or weaker one is set to `noindex, nofollow`. (The server also sends X-Robots-Tag on every share answer.)
 */
export function ensureNoindex(doc: Document = document): void {
  let meta = doc.head.querySelector<HTMLMetaElement>('meta[name="robots" i]');
  if (!meta) {
    meta = doc.createElement('meta');
    meta.setAttribute('name', 'robots');
    doc.head.appendChild(meta);
  }
  if (!/\bnoindex\b/i.test(meta.getAttribute('content') ?? '')) meta.setAttribute('content', NOINDEX);
}

/** Sets the tab title; the returned function puts the earlier one back. */
export function setPageTitle(title: string, doc: Document = document): () => void {
  const before = doc.title;
  doc.title = title;
  return () => { doc.title = before; };
}
