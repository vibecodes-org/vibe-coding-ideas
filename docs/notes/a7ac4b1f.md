# Card 1090: "Start in a new tab" bar missing though the server says shown

## What I found
- The server side works: rows in `terminal_session_offers` exist with status "offered" for the reported cases (for example the card #922 finish on 4 Dec, 14:30 UTC, next card #1101). The table is in the realtime publication and the read policy is per-user. So the offer is stored; it is lost between the stored row and the page.
- The page (`src/components/board/use-session-offers.ts`) read offers once on load, then relied only on the live feed. Nothing looked again if the feed went quiet without an error (long-open page, sleeping laptop, backgrounded tab, reconnect). Only TIMED_OUT / CHANNEL_ERROR triggered a retry; a reconnect never re-read the table. An offer saved during the gap never appears, while the server happily reports shown:true.
- Not confirmed live: I could not reproduce a dropped feed in a real browser, so this is the best-supported cause from code and data, not an observed repro. Ruled out: wrong tab id (Nick checked), storage failure, publication/policy missing, strip render condition (it needs status "connected", which the tab showed).
- Not caused by back-to-back finishes: one row per session is replaced by the next finish, which is fine.
- First finish said shown:false: in `raiseNextCardOffer` (mcp-server/src/tools/session-offers.ts) every failure (proof not accepted, card on another board than the session's, a thrown error) returns a bare `shown:false` with no reason, and a repeat finish of the same card returns shown:false if the row was already started/dismissed. Cause of that specific one not provable from the data; left unchanged.

## Fix
- The hook re-reads the offers on every (re)subscribe, when the tab becomes visible or focused, and every 30 seconds while visible.
- Tests: two new cases in `use-session-offers.test.ts` (failed before, pass after).

## Decisions / not done
- Server wording unchanged: the server cannot know whether a browser page is open, so "shown" means "stored for the tab". Said plainly here rather than changing agent-facing text.
- Helper "update" banner: not related to this path (offers go via the database, not the helper).

## Overlap with card 5f769707 (website finishes)
Different cause. That card is about finishes done on the website, where the board never learns which tab ran the card, so no row is written at all. Here the finish came from inside the session, the row was written (confirmed in the database), and the page missed it. Both fixes are needed; neither covers the other. I did not build tab-recording.
