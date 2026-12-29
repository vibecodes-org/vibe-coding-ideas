# Card 1186 (4adddb9c): search everything from the top bar

Full plan: the Plan step's write-up on the card. Mock: `docs/universal-search-mock.html` (also attached to the card; all names in it are made up). Status on 28 Dec 2026: Nick approved the plan and mock in chat. Built on branch `feat/4adddb9c-universal-search`.

## Approved (Nick, 28 Dec 2026)
1. Search box in the top bar, magnifying glass when small.
2. Only boards and ideas Nick owns or was added to, plus a link to public idea search.
3. Archived cards included, marked, below live ones.
4. Boards and ideas listed separately.
5. Top-bar links become icons at 768-1023px, gaps closed at 1024-1279px, first name hidden and long board names shortened at both.
6. Comments, write-ups, discussions, agents, members, team chat and misspelt words left out for now.

## Plan
- One search window, opened from a box in the top bar's empty middle (icon below 1280px and on phones) or Cmd/Ctrl+K. Signed-in only.
- Three groups: Boards, Ideas, Cards. Cards open their board with the card window up.
- Scope: ideas the person owns or collaborates on, any status. Bottom link goes to the existing public ideas search.
- Every word must appear, any order. "#42" means card number only. Archived cards included and marked.
- One stage, no database change, no new package (`cmdk` is already used by the role picker and the workflows tab).

## Why
- Scoping is explicit because admins can read everyone's private ideas in the database rules. An unscoped search would show them.
- Over half the owner's cards are archived (2,403 of 4,054 on 28 Dec 2026), so leaving them out would look broken.
- Browser query, not a server action: actions run one at a time and can't be cancelled as you type.
- Idle state is a hint, not recent boards: Cmd/Ctrl+B already does recents, and card 71f71404 cut how often that list is fetched to save database traffic.
- Shortcut is ignored in text boxes. (Until stage 4 this included the in-app terminal, whose input is a textarea. Since then ⌘K works there; Ctrl+K and every other text box are unchanged.)

## Ruled out
- Text index or migration: a two-word search over 4,054 cards took 191 ms, one word 94 ms (28 Dec 2026, read-only).
- `CommandDialog`: it doesn't pass `shouldFilter`, so cmdk would re-filter server results. Compose `Dialog` + `Command`.
- Comments, step write-ups, discussions, agents, members, team chat, typo tolerance.

## Facts checked 28 Dec 2026
- Live: a link to an archived card opens nothing. By long id: silent. By number: "No card #N on this board". A live card's link opens. Cause: `resolvedAutoOpenTaskId` and the column list in `kanban-board.tsx` hold live cards only. Must be fixed here or archived results do nothing.
- Live: for an admin on a board the top bar needs about 975px, so the bell and picture are already cut off in windows from 768 to about 975px. Adding an icon without tightening would make it worse.
- Live, 13 search terms: `.or()` repeated is ANDed; `%`, `_`, `\`, quotes, commas and brackets match exactly once escaped and quoted. `*` acts as "anything", so after escaping swap it for a bare `_` (tested: then it matches exactly one character).
- Live: `/ideas?q=` sends unescaped text; "a,b (c" gets a 400 from the database.
- Terminal bar (z-40) and chat panel (z-40 from 768px) sit under a dialog (z-50). Phone chat (z-60) covers the top bar, so search can't be opened over it by tapping.

## Where things are
- `src/components/layout/navbar.tsx`, `board-switcher.tsx`, `board-picker.tsx` (`HighlightMatch`), `src/hooks/use-keyboard-shortcut.ts`
- `src/lib/card-number.ts`, `src/lib/board-refetch.ts` (`fetchBoardTaskRows` returns archived cards too), `src/lib/db-helpers.ts` (`chunkIds`)
- `src/components/board/kanban-board.tsx`, `use-hidden-linked-task-notice.ts`

## Built: decisions and why
- Card links now go through `use-linked-card.ts`. It fetches the one card asked for, never the whole archive, shows it in its column while its window is open, and says so when the card is gone. It resolves once per link, so the board's own changes do not fetch it again.
- The "hidden by filters" notice skips the archived rule only for the linked card, keyed on the link's resolved id. Keying it on the fetched copy flashed a false notice.
- A full board refresh refetches the linked archived card too; a full refresh does not return archived cards.
- Restoring a card from its window relies on the board's live updates to move it, the same as archiving does today. No new refresh path was added.
- The shortcut hint in the search box is dropped when the box is narrower than 8.5rem. At exactly 1280px with admin links and a very long board name the box is 135px and cut "Search…" short.
- The signed-out top bar is unchanged.
- Words are escaped for the public ideas search (`/ideas?q=`). Other places that put typed text into `.or()` without escaping were found and left alone: `members/page.tsx`, `ideas/add-collaborator-popover.tsx`, `mcp-server/src/tools/ideas.ts`, `mcp-server/src/tools/bots.ts`.
- Already broken before this work, not changed: at 375px the board banner about agents and workflows (`setup-completeness-banner.tsx`) squashes its text into a narrow column.

## How it was run
- No Docker on this machine, so the app ran against a local stand-in: Postgres with every migration applied, PostgREST and a small sign-in gateway, with made-up data. It has no live updates or file storage. The browser tests in `e2e/search/` pass against it; the online browser tests run the same ones on real local Supabase.

## Round 2: two faults found by the live check (28 Dec 2026)
PR 653 is merged. These fixes are a second PR from `master`.

Faults: (C7) "Search public ideas" used from the Ideas page showed the results, then went back to the old search; (C5) a filter-hidden card chosen a second time gave no card and no message, and opened by itself once the filter was cleared.

The kind behind both: screen state copied once from the address or the link, and never brought up to date. Fixed the same way everywhere it was reproduced:

| Where | What happened | Fix |
| --- | --- | --- |
| Ideas page search box | Put its old words back over an outside search, Back and the Ideas link | `use-search-box.ts`: takes what arrives from outside, ignores late answers to its own searches |
| Members page search box | Kept old words after Back | Same hook |
| Agents page tab | Stayed on Community after the Agents link | Follows the address |
| Board tabs | Choosing this board in search from Workflows showed nothing | Search result asks for the Board tab; the tabs follow an address that names one |
| Hidden-card message | Shown once per page | Forgets the card when the link is dropped |
| Card links to a hidden or missing card | Stayed in the address, so the same link did nothing the second time | Dropped links leave the address |
| "Open to review" on a hidden card | Step window opened later, unasked | The step is dropped with the card |
| Same step asked for twice, card window open | Nothing | Resets once the step is used up |
| Step link to an archived card | Card and step windows closed themselves at once | Opening the step uses up the step only, not the card |

Choices worth knowing:
- Late answers: the box remembers what it sent. An address value it sent is its own answer and is ignored; anything else is outside and wins. The list empties when nothing is pending, so an abandoned search cannot swallow a later outside one. Checked in the running app with replies held back 1.5 s (Playwright needs `serviceWorkers: "block"` for the hold to apply).
- A card link that names no tab leaves the board's tabs alone: the card opens over whichever tab is showing, as before.
- After the hidden-card message the address no longer names the card, so reloading or copying the address no longer carries it. "Clear filters" still opens it.

How checked: each fault reproduced in the running stand-in app before the fix and rerun after. `e2e/search/` covers them; the new tests fail on the old code. Six other browser tests (chat mention bell, idea cards, and two phone-width board tests) fail on the stand-in both with and without this change.

The online run failed one new test (desktop, all three tries): a card link followed as soon as the board appeared did nothing. Cause is in Next.js 16.1.6, not this change: a move made while a first-load server call is still out, followed by a second server call, is overwritten by the old screen. Reproduced on a build of `master` by holding those calls back (link lost twice; opens normally when not held). Left alone here (out of scope). The test now marks its board as already visited, so the second call (the chat's read mark) is not made. Waiting for a quiet network, or counting the calls, did not work (the page is quiet before it wakes up; the background worker hides the calls from the test tool). Holding the calls back in the test brought the online failure back on an unvisited board; on a visited one it passes.

## Stage 2: three small fixes (plan and mock approved 28 Dec 2026; built the same day)
Branch `feat/4adddb9c-search-stage-2`, from `master` at a12ec7ba. Mock: `docs/search-stage-2-mock.html` (attached to the card, names made up). Full plan: the stage 2 Plan step's write-up on the card.

Plan:
1. Loading sign: the top-bar box's magnifying glass becomes the spinner and reads "Opening #42…" ("Opening…" for boards, ideas, public search) until the page changes. Icon buttons swap to the spinner. Same pattern as the Ideas page's own search box. The transition lives in `navbar.tsx`, which stays on screen.
2. `visibility=public` on the "Search public ideas" link. The Ideas page limits results and tag chips only when the view is All; removable "Public only" label; any tab click drops it; never saved to preferences.
3. `src/lib/text-filter.ts` (no imports, so `mcp-server` can use it): `likePattern` moved there, plus `orContains(columns, text)`. Used by the members page, add-collaborator and `mcp-server/src/tools/ideas.ts`.

Measured live, 28 Dec 2026 (click to card open):
- From another page or board: grey board within 0.3 s, card at 1.7 to 3.2 s.
- Same board: nothing at all for 2.7 s; archived card 3.0 s. This is the real gap.
- Board to its own idea page 1.3 s, public search from the Ideas page 1.2 s: also nothing shown.
- The Ideas page's own spinner lasts until its page changes, and also ends when a second search overtakes the first. So the pattern holds for moves within one page.

Reproduced live: members `?q=nick, (x` says "No members found"; `?q=%` lists everybody; the agents' `list_ideas` search with `website, (x` fails with "failed to parse logic tree". Add-collaborator has the same query shape but was read, not run.

Ruled out:
- Keeping the search window open with the spinner on the row: covers the page for the whole wait and closes as the card opens, so two windows compete for focus. Shown in the mock as the alternative.
- A corner message (toast): no loading toasts exist in the app.
- Opening a card on the same board without asking the server: faster, but a different and larger change.
- Limiting the Ideas page to public ideas always: people find their own private ideas there.

Left alone: `mcp-server/src/tools/bots.ts` drops `.,()` from its search text rather than breaking; a fourth place, outside what was agreed.
Live checks that cannot be done safely: pressing Cmd+K inside a running terminal (counts as typing into it; stage 4 did this with a separate test terminal); a completed project (none exists on production).

### As built (28 Dec 2026)
All three as planned. Choices and findings:
- Opening sign: `navbar.tsx` keeps the transition and the label, so the sign outlives the search window and lasts exactly as long as the move. No timer. Screen readers hear it from one hidden status line; the icon button is still named "Search".
- "Clear filters" on the Ideas page did not end the public-only limit: 0.3 s later the search box sent its emptied text again from the old address, bringing the cleared limit back. The same old fault hit tags and statuses. `use-search-box.ts` now says which text is already on its way (`expected`), and "Clear filters" makes one move instead of two. Two moves with a save behind them lose both (next point).
- Next.js 16.1.6 loses moves (`dispatchAction` in `app-router-instance.js`): a move made while another move or save is waiting does not become the end of the queue, so a save made after it is attached to the abandoned one, never runs, and holds the page still until the next click. Two ways to meet it, both the same on the build before this change:
  - Choosing a card within the first second or so on a board never visited before: the card may not open. The sign still ends.
  - Choosing a card on the Ideas page, then changing the sort, status or tab before it opens: neither happens. The page's own spinner has always stuck here; the new sign sticks beside it. The next link clicked frees both.
  Not hidden with a time limit, as the plan asks. A real fix is a newer Next.js or a change to how the Ideas page saves its filters.
- A card deleted meanwhile, chosen from its own board: the sign ends, with no message. Same as before this change (from another page the message shows).
- "All statuses", or "All Ideas" straight after "Collaborating", can still show the previously saved choice, because the page may read it before the new one is saved. Code untouched here.
- Browser tests mark their boards as visited, for the first case above.

## Stage 3: two small faults on the Ideas page (approved and built 29 Dec 2026)
Branch `fix/4adddb9c-search-stage-3`, from `master` at 3c14eef6. Mock: `docs/search-stage-3-mock.html` (attached to the card, names made up; the stage 2 mock shows only one short search at desktop width). Full plan: the stage 3 Plan step's write-up on the card. No database change.

1. "All" is left out of the address, so the page falls back to the saved choice, which is saved after the page has read it.
2. The "Showing results for" row does not wrap, and a label never shrinks.

Plan:
- `idea-feed.tsx`: name "all" for tab and status in every move that chooses it (tabs, status picker, status cross, Browse ideas, Clear filters). What is saved keeps its shape: "all" is still stored as nothing.
- `ideas/page.tsx`: `status=all` means no status, after the fallback. An address that leaves tab or status out still means "the remembered one".
- While a move is on its way, build the next move and save on what was just asked for, not on the old address.
- The row wraps; search and tag labels shorten with "…", full text on hover, cross always whole.

Measured live, 29 Dec 2026 (own tab, saved choice put back and confirmed):
- All Ideas landed on the old tab 2 of 4; All statuses 2 of 4; status cross 2 of 3; Clear filters 3 of 4. Tabs named in the address: right every time. The page request leaves at 1-2 ms, the save at 3-8 ms.
- Same moves with `view=all` named: 8 of 8 right. `status=all` on today's site lists nothing (the column is an enum).
- Naming "all" alone makes quick clicking worse: My Ideas, then typing within a second, ends on My Ideas 5 of 6 when the old address names no tab, 0 of 6 when it says `view=all`, because the search is built from the old address. Building on the address just asked for: 6 of 6 right. It also ends "press the Public only cross, then type, and the limit returns": today 0 of 3 right, then 3 of 3.
- Row at 375px: crosses at 296/457/563/667 with every label on, edge at 359. Wrapping alone puts them all inside, except one 80-letter word (574); with shortening, 350. At 768 and 1280 it takes about 150 letters to reach the edge once wrapped.

Ruled out:
- Save first, then move: adds about half a second to each click.
- Naming tab and status in every address: turns the plain link's remembered tab into a pinned one, and makes quick clicking worse.
- Breaking a long word over several lines: tall label; one line reads better.

Left alone: a remembered status still narrows "Search public ideas" and the dashboard's two links (its label shows, one press removes it); the stuck "Opening…" sign; two windows changing each other's remembered tab.

### Decided by Nick (29 Dec 2026)
- A search too long for the row is shortened in its label with "…".
- "Public only" coming back when its cross is pressed and the person types at once is fixed here too. Accepted with it: a filter pressed, then the top bar, then Ideas again, all within about a second, could bring the earlier filters back.

### As built (29 Dec 2026)
As planned, no database change. Choices and findings:
- The address just asked for is kept in a ref (`onItsWayRef` in `idea-feed.tsx`), used only while a move is on its way and dropped when it lands. What is saved is read from that same address, so the two cannot disagree.
- Clear filters now saves through the same function as the other controls. Still one move, and still saves the tab and sort but no status.
- Browser tests (`e2e/ideas/feed-filters.spec.ts`) hold the save for a second, so the old code fails every time instead of about half. Each test makes its own account: the choice is remembered on the account, and tests run side by side. The sign-in cookie code moved out of `global-setup.ts` to share it.
- Quick clicking, 0.1 / 0.5 / 1 s apart with replies taking 0.35 s, three goes each: 17 of 18 cases right, 13 of 18 before. The one left is a tab, then the sort 0.1 s later: neither happens until the next press. Same before this change, and the Next.js fault described under stage 2. New: that next press now brings back both choices, where they used to be lost.
- The "Public only" limit has only ever applied on All Ideas, so its label does not show on the other tabs even when the address names it.

## Stage 4: Cmd+K from the in-app terminal (approved 29 Dec 2026)
Branch `fix/4adddb9c-search-stage-4`, from `master` at 917f16d1. No database change, no change of look.

### Approved (Nick, 29 Dec 2026)
1. Cmd+K opens the search while the terminal has the keyboard, and nothing is typed into the session.
2. Closing the search puts the keyboard back in the terminal, ready to type.
3. Ctrl+K still goes to the terminal, so Windows and Linux users click the search box when they are in it.
4. Other text boxes stay as they are: Cmd+K does nothing there.

This replaces, for the terminal only, stage 1's "ignored in text boxes".

### Cause
- The terminal takes its typing through a hidden textarea (`xterm-helper-textarea`). `use-keyboard-shortcut.ts` ignores every textarea, so Cmd+K was dropped. The terminal sent nothing for it either, so the key did nothing at all.
- The rule dates from the Cmd+B board switcher (c57fd5fe, 7 May 2026). Search took it over on the day it shipped (89a2515b, 28 Dec 2026), so Cmd+K has never worked there. It was a choice, not a slip.
- Cmd+B has the same cause. Not in the plan, so unchanged.

### The guard, written before any code
Rule: from a terminal, only Cmd+K alone (no Ctrl, Option or Shift) opens the search. Neither that key, nor anything typed from then until the search is closed, may reach the session. Every other key reaches it exactly as before.

Must hold against:
- Ctrl+K, Ctrl+Cmd+K, Cmd+Shift+K, Cmd+Option+K, Caps Lock.
- Typing at once: the search window's code is fetched on first use, so there is a gap before it appears. The terminal must give up the keyboard on the key press, not when the window arrives.
- Holding the keys down or pressing them twice, before and after the window appears.
- The Escape that closes the search: it must not reach the session, where it would interrupt the agent.
- Another window already open: nothing opens, and the terminal keeps the keyboard.
- Split view: the keyboard returns to the half it came from.
- Other boxes in the terminal bar (renaming a tab): ordinary text boxes, so nothing happens.

Out of scope, accepted:
- A program that asks to be told when its terminal gains or loses the keyboard is told, as it already is on any click elsewhere. That is not typing.
- Letters half-composed in a Japanese or Chinese keyboard when Cmd+K is pressed.
- The pop-out terminal window: it has no top bar, so no search.
- Someone who has set their browser or Mac to use Cmd+K for something else; the page never sees the key.

Can the check be complete? The key test is: one key and four modifier keys, every case can be listed. "Nothing leaks" cannot be proved for every timing; it rests on the terminal not having the keyboard, which is checked in a real browser with a slowed-down window.

### As built (29 Dec 2026)
As planned. Choices and findings:
- The key test lives in `src/lib/terminal/search-shortcut.ts`, used by both sides: the terminal (`use-terminal-session.ts`) sends nothing for it, and `use-keyboard-shortcut.ts` lets it through only when asked (`inTerminal`, used by the search alone). A test opens a real xterm to prove the class name the check relies on.
- The terminal gives up the keyboard on the key press (`global-search.tsx`), not when the window appears. With the window's code held back 1.5 s, letters typed meanwhile went nowhere.
- The keyboard goes back the moment the search closes, not after its 0.2 s fade. The first version waited, and "hello" typed straight after Escape lost letters.
- An Escape held down a little too long is dropped until the next real key press. Otherwise its repeats would reach the terminal and interrupt the agent.
- Cmd+K again during the 0.2 s fade does nothing and the terminal keeps the keyboard. The window is still on its way out and would not take the typing.
- Choosing a result does not send the keyboard back: it belongs to what was opened, as from anywhere else.
- Opening the search by clicking its box from the terminal still puts the keyboard on the box afterwards, not in the terminal. The plan covers Cmd+K only.
- Checked in a separate test terminal that records every byte it is sent: split view both halves, read-only, a dropped connection with the search open, chat, tab rename, board search and comment boxes, a card open on top, 375 and 1280 wide.
