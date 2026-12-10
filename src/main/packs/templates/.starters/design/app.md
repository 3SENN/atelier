# %APP_NAME%: design brief

Change this brief first when the app becomes something else; then build to it.

- **Who and the one job:** someone who keeps track of the people they work with: see who's who, add a client, and know where each one stands.
- **Centrepiece:** the client list: who each one is and where they stand, with search and the status filters beside it.
- **Mode:** %BRAND% tool. %BRAND%'s paper and ink neutrals, Inter, compact density; the companion's colour only for what's selected.
- **Brand and fonts:** none of its own yet (primary is ink). For a client-facing app: a brand colour, a display font from the kit, comfortable density (see app.css).
- **Layout:** the app shell (AppShell): a 256 px sidebar with the filters (all, leads, active, paused), a header, and one page. More sections become more pages in the shell. On a phone the sidebar is behind the menu button.
- **Screens and states:**
  - The list: search, one row per client (initials, name, company and note, status, date added, a menu to move or remove).
  - Statuses: active green, paused amber, lead gray.
  - Loading: skeleton rows. Error: what went wrong and Try again. Empty: "No clients yet" with Add client. No results: Show all clients.
  - Add a client: a dialog with name (required), company, status, email (checked) and a note.
- **Data:** saved with atelier.storage under "clients". Five sample clients first, marked `sample: true`, with a notice that says so and Clear samples; after that, the real empty state.
