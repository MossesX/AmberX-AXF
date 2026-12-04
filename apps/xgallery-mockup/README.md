# X Gallery Mockup

A clickable mockup of the new X Gallery, for demo.amberxai.com. Screens with sample content and nothing real behind
them: a static build, no server, no API calls.

## Run

```
npm install
npm run dev      # local
npm run build    # static files in dist/
```

## Shell

- `src/App.tsx` + `src/shell/`: hash router, screen discovery, header, light / dark switch.
- Routes: `#/feed` (default), `#/library`, `#/item/<id>`, `#/live`, `#/shows`, `#/profile`, `#/login`.
- Frame: the `xg-gallery` layout and nav-menu assets (side nav on desktop, bottom nav on a phone).
- Light / dark: `runtime.swap` between the colour themes `xg-dark` (default) and `xg-light`; the pick is remembered.
  Until those two assets exist the stock `fresh-dark` / `fresh-light` stand in.
- Header logo: `src/look/Logo.tsx` (export `Logo` or default); a text name stands in until it exists.

## Adding a screen

Create `src/screens/<name>/index.tsx`. It is found by folder; nothing else needs editing.

```tsx
export const meta = { id: 'feed', title: 'Feed', icon: 'home', nav: true, order: 10 };

export default function Feed({ param }: { param?: string }) {
  return <div>…</div>;
}
```

`param` is the rest of the route after the id (`#/item/abc` → `param = 'abc'`). Link between screens with
`href('item', id)` or `go('item', id)` from `src/shell/router.ts`. A route in `src/shell/screens.ts` with no folder
yet shows a placeholder.
