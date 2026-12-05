# Changelog entries

The public `/changelog` page and `/feed.xml` are built from the JSON files in this folder. There is no central list: add one file per change.

## Who writes one, and when

Whoever builds a change that users can see writes the entry in the same pull request. A pull request that changes the live site without one gets a red "Changelog entry" check. If a change really has nothing for users (an internal tidy-up), put this line in the pull request description instead:

    Changelog: none - <reason>

A follow-up pull request on the same day may add items to the earlier file instead of making a new one.

## Format

File name: `YYYY-MM-DD-short-slug.json`. The date is the day the change goes live. The slug uses a-z, 0-9 and hyphens, 3-60 characters.

```json
{
  "title": "Every card gets a short number like #42",
  "items": [
    { "type": "feature", "description": "Each card now shows a short number for its board." }
  ]
}
```

- `type` is `feature`, `improvement`, `fix` or `breaking`.
- Title up to 100 characters; each description up to 600.
- Write for people who use the site, in plain English. Say what changed for them, not how it was built.
- Only `.json` files are read. A bad file fails `npm run test` and `npm run build`, naming the file.

## What must never appear

The test in `src/lib/changelog.test.ts` rejects card ids, the word "card" followed by an id, email addresses, absolute paths, `src/`, file names ending `.ts`, `.tsx`, `.sql`, `.mjs` or `.json`, links to other sites, `PR #`, "stage 2"-style wording and "worktree".

The test cannot know private board names (listing them in the repo would publish them). Before pushing, list the owner's private boards live (read-only query, as the project guide requires) and check the entry names none. The code reviewer repeats this check and says so in the review.
