# Views

One file per screen: `src/views/<name>.view.tsx`. The registry (`src/lib/views.ts`) finds every file here through
`import.meta.glob`; adding a file adds its route, deleting it removes it. Nothing in `src/App.tsx` is edited.

```tsx
import type { ViewProps } from '../lib/views';

export const path = '/albums/:id';   // `:name` = one segment, a trailing `*` = the rest
export const title = 'Album';
export const nav = false;            // true, or { label, icon, order }: listed in the nav (fixed paths only)
export const ownerOnly = false;      // true: visitors are sent to /login?next=<path>

export function Component({ params }: ViewProps) {
  return <p>{params.id}</p>;
}
```

The same fields may be exported as one object instead (`export default { path, title, Component }` or `export const view`).

- The shell view id is the file name: `album.view.tsx` → `album` (also the `go.album` action for nav screens).
- The most specific path wins: `/albums/new` is tried before `/albums/:id`.
- Move between screens with `navigate('/albums/42')` from `src/lib/router.ts`, or a plain `<a href="/albums/42">`.
- Call the API through `api` from `src/lib/http.ts` (`api.get('/albums')` → `GET /api/albums`, cookies sent).
- After signing in or out, `window.dispatchEvent(new Event('xgallery:session'))` makes the shell re-read who is looking.
