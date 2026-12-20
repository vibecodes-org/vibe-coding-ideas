# Card 1166 "Which claude?" working notes

Repro: two Claude terminal tabs on one board and one Mac, never renamed. Type "@Claude hi" in team chat: the picker shows two rows, both "Claude / <Mac name>".

Root cause: `choiceLabels` (src/lib/team-chat/handover.ts) used the Mac name, or the tab name only when `terminal_sessions.display_name` (set only on rename) existed. Never-renamed tabs have no display_name (their tab text "<project> · <sid4>" is computed client-side by resolveSessionName), so both rows fell back to the Mac. The same labels feed the Telegram question (inbound.ts) and the composer hint (listMyChatSessions), so all three had the flaw.

Fix: build each session's name with `resolveSessionName` (the one naming rule the tabs use): display_name, else task_title, else "<project> · <sid4>". `listSessionsForChat` now reads task_title and the project title. Mac name is added in brackets only when Macs differ.

Ruled out: needing a new column or stored title; display_name + task_title already reach the server.
Note: a task title only shows as tab text in the dock the same way (precedence 2).
