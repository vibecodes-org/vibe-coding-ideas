# Card 1186 (4adddb9c): search everything from the top bar

Full plan: the Plan step's write-up on the card. Mock: `docs/universal-search-mock.html` (also attached to the card; all names in it are made up). Status on 28 Dec 2026: waiting for Nick's approval. Nothing below is approved until he says so.

## Proposed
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
- Shortcut is ignored in text boxes, which also protects typing in the in-app terminal (its input is a textarea).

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
