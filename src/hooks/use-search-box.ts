import { useCallback, useState } from "react";

/**
 * The text of a search box whose search also lives in the page's address. It
 * takes a search that arrives from elsewhere (the top bar, Back, a link), and is
 * left alone when the address catches up with what the box itself sent, so a late
 * reply to "ab" never overwrites "abc" still being typed.
 *
 * `isPending` is the transition that wraps the box's own router.push: once
 * nothing is on its way, anything sent and never seen was overtaken.
 *
 * `expected` is what the address will say once everything sent has landed. Text
 * equal to it needs no sending: a repeat would be built from the old address and
 * bring back filters cleared along with it.
 */
export function useSearchBox(search: string, isPending: boolean) {
  const [text, setText] = useState(search);
  const [seen, setSeen] = useState(search);
  const [sent, setSent] = useState<string[]>([]);

  if (search !== seen) {
    setSeen(search);
    const own = sent.indexOf(search);
    if (own === -1) {
      setText(search);
      setSent([]);
    } else {
      setSent(sent.slice(own + 1));
    }
  } else if (!isPending && sent.length > 0) {
    setSent([]);
  }

  const noteSent = useCallback((value: string) => setSent((values) => [...values, value]), []);

  return { text, setText, noteSent, expected: sent.at(-1) ?? search };
}
