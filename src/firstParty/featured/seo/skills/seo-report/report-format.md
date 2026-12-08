# SEO report format

**Build the report from this page.** It is what `get_report_format` (service `seo-reports`) returns. The producing skill still says what a move is for its kind of report and which data sections follow.

A report is **report Markdown**: ordinary Markdown plus a few `:::` blocks. The SEO app draws it as a finished page, in the app, in print and as an exported HTML file, so you write words and structure, never HTML or CSS.

## Following a template

A project can carry report templates: named, reusable briefs saying who a report is for, which sections it has in what order, how it should sound, and how to sign off. `get_project_context` lists their names, and `list_report_templates` returns each one's instructions. Templates belong to a project; to reuse one elsewhere, save a copy there with `save_report_template`.

Use a template only when the person names it, or asks for the kind of report a template's name or description names. A plain skill run ("audit this site") uses the skill's own format. If two match, ask in one line. A template's sections, audience and tone replace the skill's Output format list; the report Markdown and the writing rules never change. The verdict still opens the page, and the moves go where the template puts its recommendations, or straight after the verdict when it names no place. The project's writing preferences always apply; a template's tone wins only where they conflict. Pass its `templateId` to `save_report`. When the template names a sign-off or who the report is prepared for, pass `byline` and `footer` to `save_report`; its `Accent:` line colours the page by itself.

## The shape of every report

A reader gives a report one screen before deciding whether to read on, so that screen carries the conclusion and the work. Every report has the same four parts, in this order:

1. **The verdict** (`:::verdict`): one sentence of about 25 words, the largest text under the title. Where things stand and what to do about it, with the number that decides it. How it was checked belongs at the end. Never a mood ("has a clear opportunity") and never a description of the reader's own business.
2. **What to do**: one to three moves in the order to do them. You do not write this list: the app builds it from your moves, each move's title with its `worth:` line under it, so the plan and the moves always agree. The title is the action, verb first, naming the page or thing. The `worth:` line is what it is worth as figures, not a sentence ("260 est. US searches a month · not on page one today"). When the moves are not in order of those figures, the smaller one's `worth:` says why it comes first ("30 est. searches a month · the only page one here that is beatable").
3. **The moves** (`:::move`): one per action, in plan order. A move fits on about one screen. Each holds, in this order:
   - `facts:` two or three figures that size the move, such as the demand, where things stand today, and the effort. A figure is a number or at most three words ("Not in top 20", "One page") in bold, then a label of a few words.
   - `do:` two to four steps, one line each, starting with the thing to make or change. Steps done in order are a numbered list, drawn as numbered steps; separate things with no order are a bulleted list.
   - `why:` two or three bullets of one line each. What you observed, who it matters to and why, the main uncertainty.
   - A small table only when its rows change what the reader does. The facts already carry the lead figures; other rows belong in the data.
4. **The data**: only sections the reader will use, such as the longer list to work through after the plan, or what else was checked and why it lost. Each opens with one line saying what to do with it. If you cannot write that line, cut the section. A section the reader consults rather than acts on (what was left out, notes on a long list) keeps its heading and its line and puts the rest in a closed `:::details` block. "How this report was made" comes last.

The plan is at the top, so there is no closing list of next steps: it would repeat the plan. If the research supports no worthwhile action, the verdict says so and a `:::plan` block with one line replaces the plan: what to keep doing, or what to check next and when.

## Writing rules

- **An instruction names the thing.** A step starts with a verb, puts the link on the words that name the page (never trailing after the sentence), and gives the thing itself: the title text, the heading, the query, the sections to add, the person to write to. A step that says show, explain, compare, improve or optimise is unfinished until what to show is nested under it by name. The test: could the reader start today without making another decision? When the change is words, write the words and mark them as a draft to edit. A draft title is the one a person would write for that page, not one pattern reused across the moves.
- **Nest, don't lengthen.** A bullet is one idea in 8 to 20 words. When a step or a reason has parts, nest them one level deep. No paragraph runs past two sentences, and a section opens with one sentence or none.
- **The page agrees with itself.** The verdict names the first move. The biggest number on the page belongs to the first move, or that move's Why says why it does not. A number has the same value everywhere it appears.
- **Say what it is worth, beside the work.** Every move shows its benefit in its facts and its Why. Separate measured, estimated and hypothetical. With no honest number, give the direction and its reason ("Small: already #3"). A supported qualitative call beats invented precision; never invent a conversion rate or revenue.
- **Say a caveat once.** Put "est." and the market in a label or a column header, not in every sentence. One `:::note` where a limit changes how to read a number. How the data was gathered goes in "How this report was made".
- **Tables earn their columns.** Five columns at most. Delete a column that says the same thing in every row and say it once above the table; delete one that is mostly `unknown`. Sort by the number that drove the decision, and mark the rows the plan acts on with `!` (below). Never restate one table in a second. Past about eight rows, the rest goes in a closed `:::details`.
- **Plain language.** Use the words the reader would type or say, not your labels for them. Explain every term of art on first use: canonical, meta description, crawler, 301, structured data. No drama words, no exclamation marks, no filler.
- **Print the numbers.** A chart never carries a value that is not also written out in text.

| Not this | This |
| --- | --- |
| "Acme has a clear search opportunity in invoicing." | "/invoice-templates is not in the first 20 results for 'freelance invoice template' (1,300 US searches a month). Rewrite it first." |
| "The pricing page can make the cost of extra seats clearer." | "Add a worked example to /pricing", with its three line items nested under it. |
| "Show how recurring invoices work and why reminders matter." | "Add a section 'Set up a recurring invoice'", with its three steps nested under it. |
| A Position column that says "Not ranking" in all seven rows. | One line above the table: "Acme is not in the first 20 results for any of these." |

## Clean the copy

Most bad copy isn't badly written. It is copy that shouldn't be on the page, and editing it for tone only makes the wrong thing read better. So when the report is drafted, and before `save_report`, go through it string by string: the verdict, each move title and `worth:` line, each fact label, each step, each Why bullet, every table header and note, and the line that opens each data section. The first question is never "how should this be phrased". It is **should this exist**.

This pass is its own step and comes last, after any review the skill runs, so it also covers what the review added. Cutting as you draft does not count: you cannot see that a line repeats its heading while you are still writing it. The pass changes words only. Numbers, keywords, page addresses and positions stay as they are, it adds no claim, and a line it shortens still means what it meant ("unmeasured" does not become "no evidence of").

### The ladder

Walk a string down these in order. Stop at the first one that fires and delete.

1. **Does this need to surface at all?** Is it something the reader would ever have wondered about, unprompted? If they would never have thought to ask, you are not answering a question, you are planting one. Nobody opens a keyword list wondering whether its totals count a keyword twice. "Page totals count each keyword group once" under the table makes them wonder whether they might.
2. **Does the label need to exist?** A line earns its place only when the thing beside it is meaningless without it. If the heading, the column header or the value already says it, the line is noise. A section headed "Keyword list" does not need "The keywords this research found, with their volume and difficulty" beneath it. A bare "260" does need "est. US searches a month" beside it: that one stays.
3. **Is it pre-empting something the reader would never have had to consider?** The tell: copy that rules out a failure, defends a choice or hedges, where it should say what was found. "The rankings lookup returned no rows, so positions come from the sampled results" is in a Why bullet because of something that happened during the research. The reader was not there, does not share your memory of it, and now has a worry they arrived without. What a tool did goes in "How this report was made", once. The same for "this does not mean the site is penalised" and "results may vary".
4. **Rewrite to remove the offending part. If nothing is left, delete the element.** Don't keep a line because there was a line there. A note is deleted, not shortened to a stub. A Why bullet that restated its step leaves the list, and a move left with one reason has enough.

### What survives

Copy stays when the reader cannot act without it:

- A real consequence at the moment of choosing. Under a step that merges two pages: "Links to the old address break unless it redirects." They need it before they start and cannot infer it. Had it gone on "so only merge once you are sure", that half would go: keep the consequence, cut the permission slip.
- A scope fact they cannot see. "Positions are from US desktop searches; the Canadian pages were not checked." The number alone does not say whether it covers their market.
- What an empty result means and what to do next. "No AI answer named Acme. Check again once the comparison page is live."
- Units, scale or format on a bare value: "est.", the market, the date a position was seen.

The verdict, the moves, the steps and the first line of the closing section are in every report: walk their words down the ladder, not their existence. What a move is worth and the decision in a table's last column are findings, not copy. Reword them if they repeat something; never cut them.

### How to do the pass

- Read each string next to what is around it: the heading above it, the figure beside it, the row it labels. Repetition is invisible when you read the string alone.
- Cut whole clauses, not words. Seeing which half of a two-sentence note does no work is a bigger win than tightening both halves.
- Don't rewrite copy that passes, and don't trade one wording for another of the same length. That is editing for tone.
- Do the pass on the finished draft, not in your head.

## Title and summary

- `title`: the report type, then what the report is about, in sentence case and under 120 characters: "Keyword research: self-hosted apps", "Competitive landscape: invoicing software". A report whose subject is simply the project's own site is just its type: "SEO audit". Never a generic "SEO report" or "Analysis".
- No date in the title. The date is on the byline, the Reports list shows when each report was last updated, and the data's period goes in the report body. Two cases name a time:
  - A report about a period names it, because the period is its subject: "Search check-in: November 2026".
  - When the project's reports (the recent ones are in `get_project_context`; `list_reports` has them all) show the title already belongs to an earlier report and this one is a new report, not a correction of that one, add the month and year: "SEO audit, December 2026". If the person wants two kept from the same month, add the day too.
- Leave the website out of the title when the report is about the project's own website. If the subject is a different website, include its bare hostname: "Competitor analysis: example.com". Never `https://` or a full address in a title.
- Don't repeat the title as a `#` heading: the app puts it at the top.
- `summary`: Markdown under 2,500 characters, in this order: the verdict, the leading recommendation and its expected benefit (or why no material action is established), then the key evidence. This is what `list_reports` returns and what you or another agent read instead of the report, so write it for a reader who will never open the page.

## The closing section: how this report was made

Every report ends with `## How this report was made`. Its first line names the skill and who ran it:

```
Made with the SEO pack's seo-audit skill, run by YOUR NAME on MONTH D, YYYY.
```

Then two or three bullets as the skill describes them: which services reported what, what you verified by hand, and what the report could not establish. Anything longer (the full list of checks, calculations, sources) goes in a closed `:::details Evidence and methodology` block under them. A report written from a template keeps this section too, as its last one.

## Report Markdown

What the app draws, and nothing else. Anything outside it shows as plain text.

- **Text**: paragraphs, `**bold**`, `*italic*`, `` `code` ``, links `[words](https://…)`. A link to `/a-path` points at that path on the project's site. `#move-2` links to a move. `mailto:` links work. No images, no HTML tags, no inline styles: they show as text.
- **Headings**: `##` opens a section and goes in the contents beside the report; `###` names a part of one. Don't skip levels.
- **Lists**: `-` bullets and `1.` numbers; indent two spaces to nest one level.
- **Tables**: pipe tables with a `| --- |` line under the header. Right-align a number column with `---:` in that line. Start a row's first cell with `! ` to mark it as a row the plan acts on.
- **Blocks** open with `:::name` on its own line and close with `:::` on its own line:
  - `:::verdict` – the one-sentence verdict, first in the report.
  - `:::move The action, verb first, naming the page` – one move. Inside, label lines start its parts: `worth: …` (one line, shown in the plan), then `facts:`, `do:` and `why:`, each on its own line, each followed by its list. Anything else in the move (a table, a `:::note`) shows in place.
  - `:::plan` – only when no move is worth doing: one line saying what to keep doing or check next.
  - `:::note` – a ruled callout for a limit that changes how to read a number. Two in a report at most.
  - `:::details Summary words` – closed by default, opened for print. For evidence and long tables a reader checks but does not need in order to act. Never put a move or a step inside one.
  - `:::bars Caption` – one small bar chart where a comparison reads faster than a sentence: a bullet list of `- label: value`. The widest bar is the largest value; the values print beside the bars as you wrote them.
- **Widgets**: a fenced block named after the widget, holding JSON data. The one widget is the rank grid that `local-seo` documents:

  ````
  ```rank-grid
  { "keywords": [ { "keyword": "plumber", "points": [ { "row": 0, "col": 0, "rank": 3, "top": "Best Plumbing Co" } ] } ] }
  ```
  ````

  `row` and `col` count from 0 at the top left; `rank` is the position (null when not in the top 20); `top` is who ranks first there. The app draws one coloured grid per keyword with its average, the middle point marked as the business.
- **Limits**: aim under 40 KB; the hard limit is 300 KB. A block left open (a `:::` or a fence without its close) is refused as "stopped early", so write the whole report in one call.
- **The app adds** the title, the byline (who it is for, the date, the market), the "What to do" plan, the contents and the footer. Don't write them.

## After you save

- `save_report` returns `{ reportId, url, created }`. The whole reply is at most three short bullets, then the link last on its own line as `Read the full report: <url>`. The bullets: the verdict, the leading recommendation and its expected benefit if supported, and anything the person has to act on (a project you created, a question you need answered). Nothing else: no account of the run, no reviewer notes, no restating the report. The report is how they learn; chat only points at it.
- The skill you are running appends its own research-log line; add one only if it does not: `update_project_context` (service `seo-projects`) with `updates: [{ "appendResearchLog": { "summary": "Report: <title>. Verdict: <conclusion>" } }]`, 1,000 characters at most.
- If the save is refused, the error names the limit and the value. Fix that one thing and save again. Never paste the report into chat instead.
- When the person wants a file to send, `export_report` hands back a self-contained HTML page of the report (no scripts, nothing loaded from elsewhere) that opens in any browser and prints well.

## Starter report

Copy this and replace the capitals and the example text. The verdict and at least one move are in every report that recommends something; repeat the move for each action. The other blocks show one example each: use the ones the data needs and delete the rest.

````
:::verdict
/invoice-templates is not in the first 20 results for "freelance invoice template" (1,300 est. US searches a month); rewrite it first.
:::

:::move Rewrite /invoice-templates for "freelance invoice template"
worth: 1,300 est. US searches a month · not in the first 20 results today

facts:
- **1,300** est. US searches a month
- **Not in top 20** where the page stands today
- **One page** to rewrite

do:
1. Change the title of [/invoice-templates](/invoice-templates).
   - Title (draft): Free invoice templates for freelancers
   - Sections to add: Hourly projects, Fixed-price projects, Retainers
2. Link to it from the homepage's "Resources" menu.

why:
- The page ranks for nothing in the first 20 results, so there is no position to lose.
- Freelancers who download a template are the people who start a trial.
- Difficulty is an estimate; two of the top five are large brands.

| Query | Est. US searches a month | Position, US, Dec 8 |
| --- | ---: | --- |
| ! freelance invoice template | 1,300 | Not in the first 20 |
| invoice template for freelancers | 590 | #14 |
:::

## Keyword list

Work through these after the moves, top down.

:::bars Est. US searches a month
- freelance invoice template: 1,300
- invoice template for freelancers: 590
:::

:::note
Volumes are Google's estimates for the United States, rounded.
:::

## How this report was made

Made with the SEO pack's keyword-research skill, run by YOUR NAME on MONTH D, YYYY.

- **Services:** which seo-research and seo-rank-tracking methods reported which numbers.
- **Verified:** what you checked against the live site by hand.
- **Not established:** what the research could not show.

:::details Evidence and methodology
The full list of checks, calculations and sources, when there is more than the bullets above hold.
:::
````

## Guardrails

- Do not save a first draft. `save_report` comes after the "Clean the copy" pass.
- Do not narrate the run in chat. Three bullets and the link is the ceiling, not the floor.
- Do not paste the report body into chat, and do not offer to write it to a local file instead. The report lives in the project; `export_report` makes a file when the person asks for one.
- Do not save a report into a project you were not asked about.
- Do not invent a number to fill a table cell or a figure. Write `unknown` and say why in a `:::note`.
- Do not end a finding on an observation. If it leads to an action, it is a move or a step in one; if it does not, it is a row in a data section, with the decision in its last column.
