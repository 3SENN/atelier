# %APP_NAME%: design brief

Fill this in before building anything bigger than one screen, then build to it. Tell the person the
direction in two sentences first.

- **Who and the one job:** who uses it, and the one thing it does for them.
- **Centrepiece:** the one view unique to this app (a timeline, a board, a preview, a calendar), which gets the most room. A stat row over a table is not a centrepiece.
- **Mode:** %BRAND% tool (%BRAND%'s neutrals, Inter, compact, the companion's colour for what's selected) or own product (a brand colour, a display and body font from the kit, comfortable density).
- **Brand and fonts:** the brand colour in light and in dark (calmer there: lighter, less saturated), as the brand block in app.css (--brand, --brand-ink, --control-accent, --control-accent-ink, --chart-1), and the two fonts (--font-display, --font-body); or "none, primary is ink".
- **Density:** compact or comfortable.
- **Layout:** dashboard, list-detail, a tool (input beside result), editor or canvas, wizard or booking, settings, or reading; with a sidebar shell (the app starter's AppShell, a page per section) or a top bar.
- **Screens and states:** each key screen, with its loading, empty and error states.
- **Statuses and tags:** each status and its colour (green, amber, red; gray when neither), each tag or category and its tone (blue, violet, teal, pink).
- **Data:** where it comes from (atelier.storage, a connector, an API). Realistic sample data first, so every state shows, marked as sample (`sample: true`, with SampleNotice) and cleared with Clear samples; then the real empty state.
