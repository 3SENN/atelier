# %APP_NAME%: design brief

Change this brief first when the app becomes something else; then build to it.

- **Who and the one job:** the owner of a small shop who wants to see, in one look, how the last two weeks went and which orders need attention.
- **Centrepiece:** revenue per day by channel, the chart beside the best sellers. Replace it with the view only this shop's dashboard has.
- **Mode:** %BRAND% tool. %BRAND%'s neutrals, Inter, compact density; chart series in --chart-1 and --chart-2.
- **Brand and fonts:** none of its own yet (primary is ink). The brand block in app.css gives it one (--brand, --brand-ink, --control-accent, --control-accent-ink, --chart-1).
- **Layout:** dashboard, one page in the app shell: page header with the period and one primary action (New order), a row of four stat cards, the revenue chart beside the best sellers, then the orders table.
- **Screens and states:**
  - Stats: revenue, orders, average order, repeat customers (with a progress bar). Changes in green or red.
  - Chart: revenue per day, stacked by channel, with a tooltip and a legend.
  - Orders: TanStack table, sortable by customer, date and total; search and a status filter; eight a page with pagination. No match: "No orders match" with Clear filters. On a phone the table keeps order, customer and total.
  - Statuses: shipped green, packing amber, refunded red, paid gray.
- **Data:** sample orders and daily revenue in src/data.ts, shaped like the real thing, marked as sample with Clear samples; after that, the real empty state ("No orders yet"). Replace them with the person's own (storage, a connector or a file).
