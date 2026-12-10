# %APP_NAME%: design brief

Change this brief first when the app becomes something else; then build to it.

- **Who and the one job:** a reader who keeps a list of what they're reading, what's next and what they've finished.
- **Build:** %BRAND% UI without a framework: ui.css draws it, ui.js gives menus, dialogs, toasts, icons and the phone drawer. Good for small apps; for anything bigger, the React starters.
- **Centrepiece:** the shelf: each book with how far along it is.
- **Mode:** %BRAND% tool. %BRAND%'s neutrals, Inter, compact density.
- **Brand and fonts:** none of its own yet (primary is ink).
- **Layout:** the app shell (ax-shell): shelves in the sidebar, a top bar with Add book, then the page: header, three stats and the list.
- **Screens and states:**
  - List: one row per book (tile, title and author, progress while reading, pages, a menu to move or remove). Search. Shelves as statuses: reading amber, to read gray, finished green.
  - Loading: skeleton rows. Empty shelf: what goes here and Add book. No results: Clear search.
  - Add a book: a dialog with title, author and pages.
- **Data:** saved with atelier.storage under "books". Five sample books first, marked `sample: true`, with a notice and Clear samples; after that, the real empty state.
