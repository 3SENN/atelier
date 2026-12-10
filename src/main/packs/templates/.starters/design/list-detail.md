# %APP_NAME%: design brief

Change this brief first when the app becomes something else; then build to it.

- **Who and the one job:** someone answering customer requests: read one, reply, and move it on.
- **Centrepiece:** the open request's conversation, with the reply box under it.
- **Mode:** %BRAND% tool. %BRAND%'s neutrals, Inter, compact density; the selected request in the companion's colour.
- **Brand and fonts:** none of its own yet (primary is ink).
- **Layout:** list-detail in the app shell: the list of requests (24 rem) beside the open one. On a phone the panes stack: the list first, then the request with a back button.
- **Screens and states:**
  - List: name, time, subject, the last message and its topic (billing violet, order teal, question blue). Empty: "Nothing here".
  - Request: subject, who sent it, a status menu (open, waiting on them, done), the conversation, and a reply box with Send reply (the one primary action) and Mark as done.
  - Nothing chosen (wide windows): "Choose a request". Loading: skeleton lines.
- **Data:** saved with atelier.storage under "requests". Five sample requests from src/data.ts first, marked `sample: true`, with a notice and Clear samples; after that, the real empty state.
