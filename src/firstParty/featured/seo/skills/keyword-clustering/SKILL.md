---
name: keyword-clustering
description: Group keywords by search intent into page-level clusters and map each cluster to an existing or new page, flagging cannibalisation. Use when the person has a keyword list, a saved tag or a topic and asks which page should target what, how to structure content around keywords, or whether pages compete with each other.
---

# Keyword clustering

## Goal

Group keywords into page-level clusters and decide which existing or new page should target each cluster. This is keyword mapping, not just grouping similar words.

## Costs

The person pays DataForSEO for the data, from their own account. Prices are upper bounds:

- `get_serp_results`: about $0.0024 per keyword for the top 10.
- `research_keywords`: about $0.07 per seed at 150 results.
- `get_ranked_keywords`: about $0.012 plus $0.00012 per row.
- `list_saved_keywords` and `save_keywords` are free, and so is Search Console.

Clustering mostly costs SERP checks. Tell the person what a batch costs before you run it, and ask before checking more than 30 keywords.

## What you need

- The project: call `use_app` with service `seo-projects`, method `get_project_context`, first. Its saved key pages are the existing pages clusters should map to, and the business and goal decide which clusters are worth targeting. It also says whether Search Console is connected and lists the recent reports, so skip `list_reports` and `list_search_console_sites`.
- This skill needs key pages. If none are saved, ask the person for the pages that matter, or propose a shortlist from the site, an audit or Search Console and confirm it, save it with method `update_project_context` (`addKeyPages`), and continue. Never front-load the full interview; suggest `seo-project-setup` at the end for the rest.
- A keyword list, a saved keyword tag, a seed topic or a target domain, and optionally the existing URLs to map against. Without keywords, use `list_saved_keywords` for a saved set, `research_keywords` for a seed, or `get_ranked_keywords` when the person starts from a domain.
- Check the research log in the project context. If the same research ran in the last 30 days, reuse it and say so instead of buying it again.

## Services

- Service `seo-research`, method `list_saved_keywords`: an existing keyword set, optionally filtered by `tags`.
- Service `seo-research`, method `research_keywords`: expand a seed when the person starts from a topic.
- Service `seo-research`, method `get_ranked_keywords`: exact ranking keywords and URLs when the person starts from a domain or page.
- Service `seo-google`, method `get_search_console_performance`: when Search Console is connected, pull real queries with `dimensions: ["query", "page"]` to map terms to the pages already earning impressions, and to surface cannibalisation (one query splitting clicks across several URLs).
- Service `seo-research`, method `get_serp_results`: check whether keywords belong on one page by comparing their results and intent.
- Service `seo-local`, methods `search_local_businesses` and `get_local_serp_results`: for local clusters, when Maps or local pack intent should change the mapping.
- Service `seo-research`, method `save_keywords`: tag the final clusters, only after the person confirms.

## Steps

1. Gather the candidate keywords.
   - With Search Console connected, start from `get_search_console_performance` with `dimensions: ["query", "page"]`: real queries and the pages already ranking for them.
   - Use `get_ranked_keywords` for clustering driven by a domain or page.
   - Use `search_local_businesses` and `get_local_serp_results` when closeness, local packs or Google Business results decide whether terms belong on location pages.
2. Remove duplicates, irrelevant terms and terms that clearly need a different product or audience.
3. Build clusters around intent and page type:
   - the same SERP intent and similar ranking pages belong together
   - a different intent, buyer stage or SERP format is split off
   - similar words do not guarantee the same cluster
4. For important borderline terms, check a small `get_serp_results` batch: keywords whose top results share several URLs belong on one page.
5. Assign each cluster to:
   - an existing URL, when one was supplied and fits
   - a new page, when none fits
   - a do-not-target or later bucket, when weak or off-strategy
6. Flag cannibalisation where several pages would target the same intent. With Search Console connected, confirm it from real data: the same query sending impressions to several URLs.
7. Ask before applying cluster tags with `save_keywords`. Call `use_app` with service `seo-reports`, method `get_report_format`, in the same turn as the last research calls.

## What to deliver

Deliver through the `seo-report` skill, saving with `skill: "keyword-clustering"`. If that skill is not available, say so and stop before writing the report.

Title: "Keyword clustering" and the keyword set, such as "Keyword clustering: invoicing keywords". A map of the whole site's keywords is just "Keyword clustering". If a report template applies, its sections and tone replace this list.

1. **Verdict**: how many clusters, how many pages to create and how many to update, which comes first, and any cannibalisation found.
2. **The moves**: the three highest-priority pages, each a page brief.
   - **Facts**: the cluster's estimated monthly demand, how many keywords it holds, and "New page" or the existing URL to update.
   - **Do this**: the page to create or update, a draft title on the primary keyword, the required sections nested under one step, and the pages to link from nested under another.
   - **Why**: the searcher's problem, and the SERP evidence that these keywords belong on one page.
3. **The cluster map**: one table of every cluster: Cluster | Primary keyword | Intent | Target page | Priority. The moves are the rows marked `!`. Keep secondary keywords out of this table.
4. **The other pages**: one `###` heading per remaining cluster in priority order, each a short list: the page to create or update, its sections, its secondary keywords.
5. **Cannibalisation**: a table of the query, the competing URLs and which one to keep, only when there is real evidence for it.
6. **How this report was made**: the fixed first line from the report format, then where the keywords came from, and a note marking target pages as proposed when no URL data was supplied.

After the report link, suggest the tags in chat and ask before applying them. The report carries no questions.

## Afterwards

Write back what lasts with `update_project_context` (service `seo-projects`): new or corrected `addKeyPages` entries with the `topic` each page now targets, and a research log line: `{ "updates": [{ "appendResearchLog": { "summary": "Keyword clustering: <keyword set>. Verdict: <conclusion>" } }] }`.

## Guardrails

- Don't over-cluster small sets. With fewer than 10 usable terms, produce a simple map.
- Don't rely on similar words alone. SERP intent wins.
- Don't replace tags broadly without explicit confirmation: `save_keywords` adds tags unless `tagMode: "replace"` is passed.
- When URL data is missing, mark target pages as proposed.
