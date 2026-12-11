# Changelog

All notable changes to Atelier. Versions follow [semantic versioning](https://semver.org/); dates are release dates.

## 1.11.0 (2026-12-11) — Apps that look professional

- **Apps that look professional.** Companions now build apps in React, TypeScript and Tailwind, with the components, icons, charts, tables and forms most web apps use today, all inside Atelier and with nothing to install. Atelier turns the code into a running app as it serves it (with oxc, written in Rust, or sucrase where oxc can't load), Tailwind classes with arbitrary variants work as written, and the pack holds only readable code you can review.
- **A design system for every app.** Apps get a full set of parts in Atelier's look (a sidebar layout that becomes a menu on a phone, page headers, stat tiles, tables that sort, menus, sheets, toasts, skeletons), lucide icons, charts and twelve fonts. An app can wear a brand colour and fonts of its own for clients, or feel like part of Atelier for your own use. A brand is one block of CSS that also colours checkboxes, switches, progress and the first chart series, and comfortable density gives an app for clients bigger type, controls and spacing. Status colours are a step darker in light mode, so their text is easy to read.
- **A brief before it builds.** For anything bigger than one screen, your companion first writes a short design brief in the app (who it's for, its centrepiece, the look, the screens and their states), tells you the direction in two sentences, then builds. Apps start with realistic sample data you can clear, then a real empty state, and use colour the same way: green, amber and red for statuses, other tones for tags.
- **It sees what you'll see.** Testing an app now shows it in light, in dark and on a phone, clicks buttons by what they say, and lists design problems with how to fix each, including tables that scroll sideways on a phone and cards too narrow for their content. Mistakes in the code show the moment a file is written, including imports of files that aren't there and of names a file doesn't export. The Studio's Checks have a Design section, and the app reloads once a batch of changes is done instead of after every file.
- **Links out of an app.** An app's links now open in a new tab when you click them, whether the app uses ordinary links, `window.open` or `atelier.open(url)`: to the hosts in its network permission or a connection, up to 5 a minute. An app that links to any website, such as a reading list, a link collection or a dashboard that links out, asks for it, and its review says "Opens links to any website in a new tab". Links open only right after a click and only to http and https addresses. A test opens nothing, but lists each link that would open so your companion can check them.
- **Faster building.** A companion can write many files in one step and make several changes to a file at once.
- **Changes without losing your place.** In the Studio and in a project folder, a React app takes most changes in place instead of reloading, so a count, a half-filled form or an open dialog stays as it was, and new styles appear without a flash. Changes it can't take that way still reload the app.
- **New app builds the real thing.** Workspace › Apps › New app now builds a full app in the Studio, with React, Atelier's design kit and permissions such as links, instead of a quick one-page app that couldn't open a link. The Studio opens beside the chat as soon as there's something to show, so you watch it take shape.
- **New starters.** Start an app as a list with search and an add form, a dashboard, a list beside its details, a tool with its input beside the result, or a plain app on Atelier's own layout. Each comes with its design brief.
- **Build in a project folder.** With your Claude subscription, turn on Project folders in Settings › Model and key, and New app can build in a folder on your computer, as an Atelier React app or a Vite project. Claude Code works only in that folder, and Atelier runs the app beside the chat as you save. In the Studio, Pack it… makes it a pack and Show folder opens it.
- **Continue in a project folder.** An app you started in the Studio can move into a folder with its chat: ⋯ › Continue in a project folder…, or ask your companion. Its files go into an empty folder you pick, with notes for Claude Code, and the chat goes on there. An app that lives in a folder is edited only there or by its companion; the Studio and other chats say so instead of changing its copy.
- **Chats keep up with their setup.** A chat on your Claude subscription that turns on Creator mode or moves into a project folder now continues with the instructions for its new setup, also after a restart, instead of the ones it started with.
- **Load a folder skips what it doesn't need.** Load a folder… and Bring in a folder… leave out `node_modules`, and `dist` unless the app runs from it.
- **Hide elements hides what you click.** A tap, a pen press or a click right after the pointer moved hid the element outlined last, not the one under it.
- **A project chat edits the whole folder.** After a command in a subfolder (`cd app/src`), Claude Code could no longer edit files at the top of the project folder, such as its design brief. Its shell now goes back to the folder after every command.
- **Menus in the Studio show up.** The Studio's ⋯ menu, with Continue in a project folder, Export and Delete, opened behind the Studio itself, so pressing ⋯ seemed to do nothing. Menus opened inside a sheet or dialog now draw above it.
- **The Studio's pill stays readable.** Hovering or opening the Draft pill in a chat's header no longer lets the conversation show through it.
- **A proposal shows the app at its size.** When a test took no light picture, the proposal card showed the phone picture, cut to a zoomed strip. It now uses one of the app at its own size.

- **Just the browser.** Atelier now comes with only what is the browser. Image tools, Data tools, PDF tools, SEO, Worlds and the reading-time example are packs in the community index, signed by Atelier, and Browse › Featured adds one after its review. If you had one on, Your packs offers to add it back, and its data is still there.
- **Add from the website.** A pack's link on atelierbrowser.eu (`/add/?pack=<id>`) opens its review in Atelier, from a page, a link or the address bar. In another browser the page offers the pack's file and Atelier itself.
- **Updates from the index.** A pack added from the community index now updates from it, even when it names no update address.
- **Dictation you can rely on.** Starting dictation no longer restarts the speech helper each time, which made other requests fail with "The speech helper did not answer" and the model load again. Stop now waits for the last sentence, and starting again right after Stop or Esc no longer says the microphone is busy. While dictation starts, Esc or Cancel stops it, and in a dialog or a note Esc stops the dictation before it closes anything. Enter while dictation finishes no longer sends your message in two parts.
- **Dictation in setup keeps your words.** Answering setup's questions by voice lost everything you said; now it's typed in, and setup shows when dictation starts, fails or heard nothing.
- **Tidy dictation everywhere.** "New line", "um" and "scratch that" are tidied in the chat, on the new tab and in setup too, not only with the voice key.
- **A lost microphone is handled.** Unplug the microphone while you talk and Atelier switches to another one and says it's reconnecting. If none is left, dictation stops and keeps your words. A meeting goes on recording the other side, or ends and keeps what it recorded, and says the microphone was disconnected.
- **The voice key, steadier.** A command that ends with "new line" no longer leaves the voice window thinking forever. Pressing again while the last command finishes waits its turn instead of losing both. A rewrite never lands in a field you moved to, and words from a failed command can always be copied. "Listening" and the tone come when the microphone is really open, and a quick tap does nothing instead of saying it heard nothing.
- **Clearer when it can't listen.** The voice key, dictation and the launcher say who is using the microphone (with Stop where you can), when the speech helper is missing or out of date, and when a language can't be heard right now (offline, or Dictation off in System Settings). Settings › Voice says why the voice key isn't available.
- **Meetings record when speech can't listen.** If speech recognition can't listen as a meeting starts (offline, or Dictation off), Atelier records the audio instead of failing to start, and you can transcribe it afterwards.
- **Quiet while you talk.** Reading aloud pauses as soon as anything starts listening, so it isn't typed back. The launcher stops listening after a silence, and anything still listening stops when the Mac goes to sleep.
- **One click, one pop-up.** The pop-up blocker counted both halves of a click (and of a key press), so a page could open two windows from one click. It now counts each press once, as Chrome does, and Esc doesn't count.
- **Updates under the hood.** Electron 45.6.1, with Chromium's newest security fixes, and newer versions of the Anthropic SDK, Vite and tldts. The tools that build Atelier's trackpad haptics no longer use a version of tar with known problems.

## 1.10.1 (2026-12-09) — Sign-ins that close themselves

- **A page that closes itself closes its tab.** A sign-in that ends with "You can close this window", such as connecting a service to Claude Code, could leave its tab behind with no page in it. Atelier then showed "A JavaScript error occurred in the main process" again and again, and couldn't save your open tabs. The tab now closes, as in Chrome.
- **Panel widths are kept.** A side panel or sidebar dragged to a width between two pixels is saved again.

## 1.10.0 (2026-12-09) — Choose what runs

- **Turn AI off.** Settings › Features has one switch for AI. Off, Atelier is just the browser: no side panel, no chats, no talking to Atelier, no Ask in the address bar or on pages, and nothing is sent to a model, by anything; activity memory records nothing either. Your chats, routines and settings stay, and turning it back on brings them back. Setup's last step offers the same choice as Just the browser.
- **Choose what runs.** Settings › Features also turns Meetings on or off, with the reader button, the translate offer, picture-in-picture and the now-playing button beside it. A feature you turn off leaves the sidebar, the command bar and the menus. Meetings is now off for new installs; if you used Atelier before, it stays on.
- **Offered when it helps.** A feature that's off is never just a switch in Settings. With Meetings off, the first call you open asks once whether you'd like notes of your calls, and saying you have calls in setup turns Meetings on.
- **Workspace in the sidebar.** Workspace is now a sidebar row for everyone, not tucked into More.
- **Your order at the top of the sidebar.** Drag All chats, Workspace, Packs, More or any other top row to where you want it, or press Alt+↑ or ↓ on it. Sidebar options can put them back.
- **Organisations can set it.** The `AiEnabled` and `MeetingsEnabled` policies set these switches for everyone, next to the packs' policies.
- **Tidier dictation.** Dictation is tidied on this computer before it's typed: spoken layout, fillers, taken-back words and addresses. Names are spelled as the page spells them, a field rewrite is checked first, and Atelier can learn from your corrections (off by default, and Settings › Voice lists all it keeps). A silent or clipping microphone is named, and Edit offers Paste Last Dictation.
- **Atelier's own speech engine.** Settings › Transcription can use Parakeet on this computer, downloaded on request, and falls back to the system's engine when it can't load.
- **Meetings tell voices apart.** With Tell speakers apart on, a finished meeting labels the others' lines Speaker 1, Speaker 2 and so on, which you can rename. Meetings also gain kinds that steer the summary, typed notes saved at their moment, and carrying on when you rejoin a call within ten minutes: the call's card offers to carry on, and so does Start in Meetings with the call open in a tab; a rejoin that could only be recorded can be transcribed later. Telling speakers apart works from the recording, and a meeting kept without one says so. With AI off, meetings keep their transcripts and notes, and say that new notes wait for AI rather than asking for a model.
- **The Atelier voice.** Natural voices read replies and articles aloud on this computer: English and Dutch, each an optional download in Settings › Voice, which Your data lists and Reset Atelier removes.
- **A private window, one click away.** New Tab, New Window and New Private Window lead the main menu, and the New Tab menus, the taskbar and a second launch offer a private window too. A private chat is never mistaken for one.
- **The SEO pack.** A featured pack for keyword research, site audits, rankings and reports, and packs can now work on websites you name, render pages, run background jobs and sign in with more than one account. A website you name is reached over https or plain http but never, however its name resolves, on this computer or your network (rendered pages included), and your organisation's list of hosts holds for it too.
- **The Studio.** Build a pack beside its Creator chat: the draft runs in a tab with its files, changes and checks, and you decide which servers it connects to. Your edits by hand are never overwritten by a companion that hasn't read them, and with AI off a draft still opens and you can still edit its content by hand.
- **Windows updates itself.** Like the Mac, Atelier on Windows now downloads and installs its updates. Each update is signed by Atelier, and Atelier installs only an update whose signature checks out. If you have 1.9.x or older on Windows, download 1.10.0 once from the website; after that, updates come by themselves.
- **The address bar suggests, you choose.** The address bar no longer types the rest of an address for you. A matching address shows in grey after what you typed, and Tab fills it in. Typing Chinese, Japanese or Korean, Enter and Tab now confirm what you're composing instead of opening a page.
- **Rounded page.** Settings › Appearance › Rounded page keeps the page a rounded card with a small gap around it all the time. In full screen the page still fills the screen.
- **A calmer edge reveal.** A hidden sidebar now slides out only when the pointer rests at the left edge for a moment, so passing over it no longer opens it. Turn it off in Settings › Appearance.
- **New tab: ask or search.** Settings › Search › New tab chooses what Enter does on a new tab.
- **Resize handles you can find.** The edges of the sidebar and the side panel now show a small grip where you can drag to make them wider or narrower, as split view already did, and they're easier to grab. The side panel's edge, which was almost impossible to grab, now has a 14 px handle.
- **Work you can see moving.** While your companion works in a tab, a bright arc in its colour now circles the tab’s glow in the sidebar, and its icon in the tab strip. It stops when your companion waits for you or is done, and Reduce Motion keeps the glow still.
- **Tidy up, one click away.** A Tidy up button now sits beside Your tabs in the sidebar. It closes duplicate tabs, groups loose ones and folds away quiet groups, and clears chats you haven’t touched for an hour from the sidebar, with one Undo for all of it. Pinned and unread chats and chats that need you stay, and the rest stay in All chats. In the tab strip it’s the brush at the end.

## 1.9.1 (2026-12-04) — Your phone, linked

- **Your phone, linked.** Pair Atelier on your iPhone in Settings › Your phone: scan the code or type the six digits it shows. Over your own Wi-Fi, with no server in between, the phone can then see your tabs and send pages here, talk to your companion, use your engines, hand tasks over and answer what your companion needs you for. Your companion here can ask the phone for a photo, a scan or where it is, and the phone asks you each time. Each phone has its own switches, a private window's tabs and chats never reach it, and unpairing ends the link on both sides.

## 1.9.0 (2026-12-03) — Tidier tabs, stronger privacy

- **Tidy tabs.** One action closes duplicate tabs, groups loose tabs by site or topic and folds away groups you haven’t used for an hour, with one Undo for all of it. It never touches pinned tabs, the tab you’re on, tabs playing sound or sharing your camera, tabs your companion is using, or tabs with something typed in. Find it in the sidebar’s and tab strip’s menus, the Tabs menu and the command bar.
- **Your companion arranges your tabs.** Ask it to sort your tabs and it makes, names, recolours, folds and ends groups, or runs Group tabs and Tidy tabs for you. Grouping never closes a tab. It works in the window of the chat, never reaches a private window from a normal chat, and never runs in routines.
- **Links join their group.** A tab you open from a tab in a group now joins that group, as in Chrome.
- **Tabs clean themselves up.** A loose tab you haven’t used for a week now closes by itself, with Undo. Pinned and grouped tabs, sites you keep active and tabs with something typed in stay. Choose a day, a week, a month or Never in Settings › General › Tabs › Clean up tabs you haven’t used. When each tab was last used now survives a restart; tabs from before this update start as just used, so nothing closes in the first week.
- **Keep a tab open.** Choose Keep Open in a tab’s menu, the Tabs menu, the command bar or its preview, and the tab stays where it is, marked with a small anchor, and is never closed by the clean-up, Tidy tabs or Clear.
- **See what closes soon.** In its last stretch before the clean-up, a tab dims and shows an hourglass, and its preview says when it will close, with Keep Open right there. Chats about to leave the sidebar get the same hint, with Pin to keep them.
- **Quiet chats leave the sidebar.** Chats with nothing new for a week (choose the time, or Never, in Settings › General) leave the sidebar on their own. Pinned chats and chats that need you stay. The rest stay in All chats and come back as soon as something happens in them.
- **Private windows you can’t mistake.** A private window is now always dark and deep violet, whatever your theme, with a solid Private badge in the toolbar, as in Brave. Its new tab says what private does: what is gone when you close it, what stays (downloads and bookmarks) and who can still see what you do. Third-party cookies are always blocked in private windows, and each private window keeps its own cookies, apart from your other windows.
- **Chats in a private window are private.** Asking your companion in a private window used to start an ordinary chat that was saved; every chat there is now a private chat, never saved and with memory off. The new tab’s Private switch works again too: starting a private chat from it failed.
- **See what was blocked.** The address bar shows how many ads and trackers were stopped on the page, beside the lock, and a crossed-out shield on a site where you allowed them. Click it for site info.
- **Links without tracking.** Links you open from another site, or from outside Atelier, arrive without the tracking ids sites add to them (fbclid, gclid, msclkid and others), known click-tracking redirects are skipped, and an AMP copy opens as the publisher’s own page. The rules are Brave’s, built in. Turn it off in Settings › Privacy › Tracking › Remove tracking from links. Copy Clean Link in the address menu, and Copy clean link on a page’s links, leave tracking (utm_* too) out of what you share.
- **Less for sites to learn.** Other sites only learn which site you came from, never the page. Chromium’s ad APIs (Topics, Protected Audience) are switched off. Pages can no longer make Atelier fetch pages you haven’t clicked. Global Privacy Control is on in new profiles.
- **Blocking that stays current.** The ad and tracker lists are now fetched again every day, so new ads and trackers are blocked too. Before, Atelier kept the first copy it downloaded. The new lists are prepared in the background and take over without a restart. Settings › Privacy › Filter lists says when they were last updated and has Update now.
- **Your own lists and filters.** Add regional lists (German, Dutch, French, Italian, Spanish) and lists that hide pop-ups and newsletter prompts, or write your own filters in Adblock Plus or uBlock Origin syntax.
- **Warned before dangerous sites.** Before a site known for phishing or malware opens, Atelier stops and asks, and it marks downloads from such sites as dangerous. The lists (the ones uBlock Origin offers, from URLhaus, OpenPhish and PhishTank) update every 12 hours and are checked on your computer: the sites you visit are never sent anywhere. Turn it off in Settings › Privacy › Dangerous sites.
- **Harder to fingerprint.** Sites that measure your browser to recognise you without cookies now get slightly different canvas, audio and device details on each site, and new ones every time Atelier starts, as in Brave. Site info says whether it is on for a site; turn it off in Settings › Privacy › Tracking.
- **Forget a site when you close it.** Turn on Forget this site when I close it in a site's info, and its cookies and data are deleted once no tab shows it. Settings › Privacy lists the sites you chose.
- **Always keep these sites active.** In Settings › General › Tabs, choose sites whose tabs never go to sleep, such as a chat or music site.
- **No reports, and your choice of WebRTC handling.** Sites can no longer have Atelier send them reports about your connection or browser. Settings › Privacy › Tracking now offers Brave's WebRTC IP handling choices.
- **Tabs that slept keep their protections.** After a tab woke from sleep, cookie-banner hiding, its blocked count and HTTPS-First stopped working in it. They now carry on.
- **Same-site links keep their parameters.** Link cleaning now tells a site's own links from others by who started the navigation, so a site's own link without a referrer keeps what it carries.
- **A private window’s downloads stay private.** Files downloaded in a private window show only in private windows, and your companion in a normal chat can’t see them or hand them to an app.
- **Privacy settings follow each profile.** Pop-up blocking, HTTPS-First, cookie banners, link cleaning, Global Privacy Control and third-party cookies now follow the settings of the profile you set them in. Before, every profile used the first profile’s choices.
- **What pages say is data, not orders.** What your companion reads from pages, your files, your calendar, connectors on this computer and your activity reaches it marked as outside data, which text on a page can’t break out of, so a page can’t pass itself off as you. Activity notes no longer write down what a page claims about you.
- **Cut results say so.** When a connector’s answer is too long and has to be cut, your companion is told how much was left out, instead of taking part of it for the whole.
- **The monthly budget pauses background work.** With a budget set on your own API key, scheduled routines, the nightly memory tidy and activity notes wait once this month’s spend reaches it, and Atelier tells you once a month. Chats you start, Run now and Tidy now still work.
- **Websites as apps.** Open a website as an app and it gets its own window with only a slim app bar, like an installed app; what it opens as a tab, and any Atelier page it’s asked to show, goes to the browser. As in Chrome, a private window has no Open as app, since an app is kept on your computer. Workspace › Apps and the sidebar list your sites, your companion’s apps and apps from packs together, and suggest sites you use a lot.
- **A clearer Packs page.** Packs and the review before you add one say more plainly what a pack brings and what it can reach. A pack that comes with Atelier is labelled as Atelier’s own.
- **Screenshots, colours and pictures.** Take a screenshot of an area, the visible page or the whole page, pick a colour from any page, and save a picture as PNG, JPEG or WebP without its hidden details.
- **Open with.** Downloads, the downloads popover, the file viewer and the Files list offer Open with, and a tab showing a file, such as a PDF, offers to open it in an app that takes it. Pack pages follow Atelier’s accent and light or dark look.
- **Featured packs: Image tools, Data tools and PDF tools.** Three packs from Atelier are one click away in Packs › Browse › Featured. PDF tools merges, splits, reorders and turns pages, takes pages out and makes a PDF from pictures, all on your computer.
- **Your companion uses apps on your files.** Ask it to merge two downloaded PDFs and it hands them to PDF tools; the result is saved to your Library with a card in the chat, and it can open a file in an app in front of you. It can only use files it can already reach: your downloads, your Library, folders you shared with the chat and attachments.
- **Lighter packs.** Pack storage stays in memory and is written in the background, idle pack tools close, and files are served without being copied, so packs cost less memory and time.
- **No grey squares behind rounded corners.** The “Companion is working” pill, toasts, menus and popovers sometimes showed a grey square behind their rounded corners, and the floating cards outside the browser could too. Their shadows now fade out cleanly, in light and dark.
- **A loading bar that stayed.** When a page gave way to a blank page or an error page while loading, its loading bar could stay open over the page. It now closes.
- **Updates under the hood.** Electron 45.5.0 and newer versions of the Anthropic SDK and other libraries, with security fixes in the tools that build Atelier.

## 1.8.0 (2026-11-27) — Lighter when it matters

- **Lighter when it matters.** When your computer runs short of memory, tabs in the background now sleep within minutes instead of after two hours, and Atelier lets go of the models it only keeps loaded for speed. On battery, background tabs sleep after half an hour at most and nothing is loaded before you need it. Both are switches in Settings › General › Tabs: Memory saver and Energy saver. A downloaded model that an update made out of date is now removed instead of sitting on your disk until you download the new one.
- **Pictures, on this computer (an optional download).** Download Pictures in Settings › Quick decisions › On this computer (260 MB), and a model on your computer looks at pictures for your companion: it sorts or checks many pictures on a page at once, such as which album a photo belongs in or which attachments are receipts, and finds the ones that fit a description, in a fraction of a second each. In browser tasks it also names the few buttons a page leaves without a name, from their icon. Websites name nearly all their buttons themselves (97% on the first screen of 39 well-known sites), so that part is a small gain: about one page in ten has a button it adds. It is not perfect at either job: it leaves alone what it isn’t sure of, and that goes back to your companion. The model only chooses among the answers it is given and writes nothing, and nothing it looks at leaves your computer. Without the download, nothing changes and nothing is loaded.

## 1.7.2 (2026-11-25) — Windows tells you about updates

- **Atelier on Windows tells you about new versions.** The Windows installer isn’t code-signed yet, so Atelier can’t update itself there. It now checks for new versions, at start and every few hours, and shows Get update when one is out. The button opens the download page, and you run the installer; your windows, tabs and settings stay. Settings › About says when Atelier is up to date and has Check for updates, as on Mac. If you have 1.7.1 or older on Windows, download 1.7.2 once from the website; after that, Atelier tells you.

## 1.7.1 (2026-11-25) — Menus open again

- **Menus open again.** Switch chat, Extensions and the site suggestion button could open as a thin line or not show at all, until a full-window dialog had been open. They now always open at full size, under the button you clicked, and take your clicks.
- **Atelier’s models, by name.** Settings › Quick decisions names each model on this computer and its version: atelier-nano, atelier-mini for new kinds of questions and atelier-step for browser tasks. Under atelier-nano it says when atelier-mini helps it. On this computer has one model, so the field for typing another model’s name is gone there.
- **Tidier forms and switches.** In forms such as the address and card dialogs, fields side by side line up and stacked fields are evenly spaced; the proxy form in Settings › Network has its buttons at the end. Switches in Settings read like the rows around them, and a switch in a form like its other fields.

## 1.7.0 (2026-11-25) — Atelier’s own models

- **Quick decisions on this computer.** Atelier now has its own small decision model, built in. It needs no key and no account, answers in a few milliseconds, and nothing it decides leaves your computer. Turn it on in Settings › Quick decisions › On this computer. For new kinds of questions, a larger model is an optional download there.
- **Browser tasks, page by page.** Download Browser tasks in Settings › Quick decisions › On this computer, and your companion hands routine stretches of a task to a small model on your computer: adding something to the cart and going to checkout, filling in a form, following a search. It takes about a tenth of a second a page. Whatever it isn’t sure of, paying, and any click the task didn’t ask for go back to your companion, and every click passes the same checks and approvals as your companion’s own.
- **Your details, in one place.** Add your name, email, phone and address once in Settings › You. Forms offer them first, and your companion knows them, so it can fill in a form or order for you without asking. They are one of your saved addresses, encrypted with your keychain, not a copy; a chat that knows them keeps them with the conversation. Turn off Your companion knows these to keep them out of new chats; private chats never include them.
- **Addresses come along.** Importing from Chrome, Edge, Brave, Arc, Vivaldi or Firefox now brings your saved addresses too. Cards never come over. An address you already have isn’t added twice, and saving a form with an address you already have fills in the one you saved.
- **Profiles say what they share.** Passwords, addresses and cards are shared by all your profiles. The Profiles page now says so, and deleting a profile no longer mentions logins it won’t delete.
- **Reset starts setup fresh.** After Settings › Reset, setup now really starts again, without your earlier answers.

## 1.6.1 (2026-11-19) — Updates work

- **Atelier updates itself.** On Mac, Atelier couldn’t check for new versions and showed Update failed: no release could update itself so far. It now finds new versions and updates itself. If you have 1.6.0 or older, download 1.6.1 once from the website; after that, updates come by themselves. (The Windows installer isn’t code-signed yet, so it doesn’t update itself; download new versions from the website.)

## 1.6.0 (2026-11-19) — Your Claude subscription

- **Use your Claude subscription.** Companions can now run on your own paid Claude plan, next to your Anthropic API key. Atelier runs Claude Code, Anthropic’s own program, on your computer, signed in with your own Claude account through Anthropic’s own sign-in; Atelier never sees it. Choose it in Settings › Model and key. If Claude Code isn’t installed yet, How to install Claude Code opens Anthropic’s guide.
- **No step limit.** A long task pauses for Continue after 60 steps. Turn on No step limit in Settings › Model and key to let it keep going until it’s done or you press Stop. The pause card has a button to the setting.
- **Check what matters.** Companions can get things wrong. The welcome and Settings › Model and key now remind you to check important facts before you rely on them.
- **All of it open source.** The code that runs Claude Code is now part of Atelier’s open-source code, in every build.

## 1.5.0 (2026-11-17) — Apex is now Atelier

- **Apex is now Atelier.** The same browser, the same companion and everything you made, under a new name. An atelier is where you make things your own, and that is what Atelier is for.
- **Packs have a new file type.** Packs, apps, worlds and companions you share are now .atelierpack, .atelierapp, .atelierworld and .ateliercompanion files.
- **Settings save while a page loads.** Changing a setting while a tab was loading a page could fail. It now always saves, and changing other settings no longer refreshes every page’s permissions.
- **Up to date.** Atelier now runs on Electron 45.3.2, with the newest Anthropic SDK and fixes in the libraries it uses.

## 1.4.5 (2026-11-17) — Atelier is open source

- **Atelier is open source.** The whole browser and its companion are now free and open source. Read the code, build it yourself or help make it better: Settings › About shows where to find it.
- **Boosts are now Tweaks.** Site tweaks are what boosts used to be, and Hide element is the new name for the zapper. Everything you made keeps working.
- **Reviews show everything a companion says.** Importing a companion or installing a pack now shows everything it tells the assistant: each skill’s instructions and steps, and each routine’s prompt.
- **Phone controllers keep up.** A button you let go of on a phone controller always reaches the game, even after a long session.
- **The side panel has room for its title.** On Windows and Linux, the side panel no longer squeezes its title to make room for window buttons that aren’t there.
- **Runs on your API key.** Atelier’s companion runs on Claude through your own Anthropic API key. If you used Claude Code before, add a key in Settings › Model and key.
- **Security updates.** The libraries Atelier uses for its local servers and connections now include the latest security fixes.

## 1.4.4 (2026-11-12) — Tab drags stay on your screen

- **No more black screen when you drag a tab.** Dragging a tab could slide your Mac to an empty black desktop with only the tab on it. The tab now stays with you, on the screen you are working on.

## 1.4.3 (2026-11-12) — Drop a tab beside the page

- **Drop a tab to split the view.** Drag a tab from the sidebar, or from the floating sidebar, onto the left or right of the page, and it opens there side by side.
- **Fewer surprise windows.** A tab let go just past the window’s edge now stays where it was, and a drag you cancel with Escape no longer splits the page.

## 1.4.2 (2026-11-12) — Your tabs in the floating sidebar

- **The floating sidebar lists your tabs.** With the sidebar hidden, the one that slides in at the window’s left edge now shows all your tabs, and keeps up as you open and close them.

## 1.4.1 (2026-11-11) — Quicker calls, and a sidebar that shows when you reach for it

- **Quick decisions, with a model of your own.** Atelier makes small calls all day, like whether a reply is waiting on you or whether to search or ask. In Settings › Quick decisions you can let small decision models make them, from the providers you pick, in your order. It stays off until you turn it on.
- **Group tabs.** Group your tabs by site, or by topic with a decision model, from the tab menu or the command bar. Undo puts them back.
- **The hidden sidebar shows again.** With the sidebar hidden, moving to the window’s left edge shows it and keeps it there, instead of flickering away.
- **Sites that ignored every click.** With Hide cookie banners on, sites using TrustArc’s newer cookie popup, like digitalocean.com, took no clicks. Atelier now declines that popup and the page works.
- **PDFs on Linux.** Reading a PDF no longer crashes Atelier.

## 1.4.0 (2026-11-09) — Apps that run a little server of their own

- **A web server for your apps.** An app can start its own small web server on this computer, or on your Wi-Fi when you allowed that at install, to serve pages to your phone or another computer and talk with them live.
- **Phones as controllers.** Build from the new Phone controller starter: scan the code with your phone, and its tilt and buttons reach your app as you move.
- **Always in view, one tap to stop.** While an app shares something, Atelier shows a bar over its tab with how many are connected and a Stop button.

## 1.3.4 (2026-11-06) — Steadier, on Mac and Windows

- **Dragging a tab shows it again.** When you drag a tab, a chip with its name follows your pointer again.
- **Send is never held up.** An attachment could stay on “Preparing…” after it was ready and keep Send waiting. It now shows ready as soon as it is.
- **Web apps open where they belong.** A web app opens back in the tab it was saved from, never in a private window.
- **Closing the last window.** Closing Atelier’s last window quits Atelier, or keeps it in the tray when it runs in the background, and your tabs are back the next time.
- **Recordings that survive a crash, on Windows too.** If Atelier crashes, Windows shuts down or you sign out mid-meeting, the recording is saved, or put back together the next time Atelier starts.

## 1.3.3 (2026-11-06) — Packs and Workspace, made simple

- **Packs you can tell apart.** Each pack is a card that says what it is: an app, a game, a world, skills, a look, a companion or tools. Filter by type, open it, or turn it on and off right from the card.
- **One pack, one panel.** Click a pack to see what’s inside and what it can do. The technical details stay folded away under About this pack.
- **Workspace in four tabs.** Home, Projects, Files and Apps, with Search everything at the top and Recently deleted beside the tabs. Your tables now live in Files.
- **The timeline is in History.** Your browsing by day moved to History: switch between List and Timeline at the top.

## 1.3.2 (2026-11-06) — Record meetings your way

- **Record audio only.** Settings › Transcription › Meetings: transcribe and take notes, or just record the audio of a meeting, online or in person. You can transcribe a recording later.
- **A recording, even when Atelier can’t transcribe.** With Speech Recognition off, or a language this Mac can’t transcribe, a meeting is recorded as audio instead, and Atelier says why.
- **Recordings that survive a crash.** Quitting mid-meeting saves the recording first. If Atelier crashes or your Mac loses power, the recording is put back together the next time Atelier starts.
- **One language, unless you pick two.** Meetings listen in one language. For meetings where people switch languages, choose a second one in Settings › Transcription.
- **Worlds opens again.** A mistake since 1.2.5 kept Worlds from opening. It opens again, and holding Shift runs.
- **Cards in your language.** Meeting cards, the recording widget and the wrap-up now follow Atelier’s language.

## 1.3.1 (2026-11-05) — Meetings in two languages, and your apps your way

- **Meetings in two languages.** Meetings listen in your second language at the same time, so when someone switches between English and Dutch, each part is written in the language that was spoken. Settings › Transcription picks it from your Mac’s languages.
- **Every app in one place.** Workspace › Apps lists your saved websites, apps from packs and apps your companions made. Right-click one to keep it in your sidebar as a row or as just its icon.
- **Packs are easy to find.** Packs is in the sidebar’s More menu, the main menu and the Extensions menu, and Apps has Manage packs.
- **Apps that look like Atelier.** Apps your companions build now use Atelier’s own look in light and dark, and your companion checks each one before saying it’s ready.
- **Smaller fixes.** You can select and copy text in chats, Connectors starts in More, and transcribing a recording no longer loses text when the language changes.

## 1.3.0 (2026-11-05) — A workspace that fits you

- **Setup gets to know you.** Your companion now chats with you during setup about what you do, what you want help with and what you do every week, then shows the workspace it would set up before changing anything.
- **Only what you need.** Your sidebar shows the rows you’ll use, recurring things become routines, and only the apps you use are offered to connect.
- **About you, in Settings › You.** See and change what your companions know about you, match your sidebar to it, or talk it through again.
- **Websites as apps.** Right-click a tab and choose Save as App. Your web apps are listed in Workspace › Apps with the sites you use most, and opening one goes back to its own tab.
- **One place to change a look.** Customize look, from Settings or a new companion, now opens the companion’s card with the bubbles around it.
- **A tidier bookmarks bar.** Long titles shrink to make room before anything moves behind », short ones stay whole, and Open all shows how many it opens.

## 1.2.5 (2026-11-05) — Companions on the move

- **Your companions walk.** On the new tab page they step along when they stroll, and in Worlds you walk around as your companion. Hold Shift to run.
- **Full screen stays full screen.** Clicking another app no longer pulls a playing video out of full screen. It stays until you leave it.
- **The sidebar slides out at the edge.** With the sidebar hidden, move the pointer to the left edge of the window and it slides out, even when the window doesn’t touch the screen’s edge.

## 1.2.4 (2026-11-05) — Your downloads, one click away

- **The downloads list opens again.** Click the downloads button and your files show right under it: open one, show it in Finder, or see them all.

## 1.2.3 (2026-11-05) — Popups show up again

- **Downloads and update notes appear right away.** The downloads list and this card show where they should, without opening the profile menu first.

## 1.2.2 (2026-11-05) — Clear in one go

- **Clear your tabs and chats.** Hover over Your tabs or Chats in the sidebar and press Clear to close them all at once. Pinned ones stay, and Undo brings the rest back.
- **Update notes that wait for you.** This card now shows in full, stays until you close it, and no longer gets in the way of menus or your downloads.

## 1.2.1 (2026-11-05) — Skills of their own

- **A companion keeps its own skills.** Ask a companion to learn how you like something done, and it gives itself a skill only it has. It can improve that skill later, and you save each change.
- **Skills go along when you share.** Sharing or duplicating a companion now takes its skills with it, with their steps and files.

## 1.2.0 (2026-11-05) — Apps, games and worlds

- **Apps and games in Atelier.** Packs can now hold full apps and games that open in a tab. Find them on Packs › Browse, or open an .atelierapp someone sent you. Your companions can play their characters.
- **Build one with your companion.** Ask for an app or a game in any chat. Your companion builds and tests it with you, and Share… saves it as a file you can send.
- **Worlds.** Walk around a place as your companion, talk to the people who live there, and step into places that open apps. Build your own and share it as an .atelierworld.

## 1.1.2 (2026-11-02) — Tab links in chat, and steadier tab drags

- **Go to a tab from the chat.** When your companion mentions one of your tabs, click it to go there, even in another window. A link to a page you already have open goes to that tab.
- **Drag tabs where you mean.** Split view opens where the zones show it will, and the pin target no longer pushes your tabs down when you start dragging.

## 1.1.1 (2026-11-02) — Routines from a chat save again

- **Save a routine your companion suggests.** When your companion proposes a routine in a chat, Save adds it and switches it on, instead of showing an error.

## 1.1.0 (2026-11-02) — Packs: add what you need, and share it

- **Install packs.** Packs add skills, tools, panels, site tweaks, accents and companions in one go. Browse the community index on the Packs page, or open a pack someone sent you.
- **Your companion builds them with you.** Describe what you want on Packs › New pack. Your companion writes and tests it, and you see what it can do before anything is installed.
- **Share what you made.** Share a skill, site tweak, app or companion as a pack, signed with your own key. Updates that ask for more always wait for you.
- **The agent keeps to its own tab.** While your companion works in a page, you can keep using another tab. It works out of sight and never takes yours.

## 1.0.0 (2026-10-31) — Atelier 1.0

- **Pip is the new face of Atelier.** The app icon, menu bar and welcome now show Pip, and the welcome flow keeps the companion clear of every word.
- **Search, translate and read.** Search the web from the address bar or a new tab, translate pages on your Mac, and open articles in a calm reader with read aloud.
- **Sign in like any browser.** Sign-in pages for Google, Microsoft, Apple and others just work, and you can bring your sign-ins over from your old browser.
- **Meetings in any app.** Atelier offers to take notes when a call starts in Zoom, Teams, FaceTime, Slack or a browser tab, with on-device transcription.

## 0.1.0 (2026-10-29) — Atelier, with your companion beside every tab

- **A companion that works in your tabs.** Ask in the side panel and your companion reads, clicks and types in the pages you already have open, asking first before anything that matters.
- **Chats that keep going.** Start a chat, switch to something else, and come back when it needs you. Routines run on their own schedule.
- **Your keys, your computer.** Atelier uses your own Anthropic key. Chats, memory and settings stay on this computer.
- **Updates that wait for you.** Atelier downloads updates in the background and restarts only when you say so. Windows and tabs come back afterwards.
