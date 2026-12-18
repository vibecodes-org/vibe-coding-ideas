"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Download, X, ImageOff } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { PICTURE_BUCKET, formatSize, type ChatPicture } from "@/lib/team-chat/pictures";
import { cn } from "@/lib/utils";
import { logger } from "@/lib/logger";

const URL_SECONDS = 3600;
const cache = new Map<string, { url: string; until: number }>();

/** Seconds a download link stays good. */
export const DOWNLOAD_SECONDS = 300;

/**
 * A separate link that makes the browser save the file under its own name. The plain picture link
 * cannot do this: browsers ignore the `download` attribute on a link to another site, so it would
 * just open the picture. Returns null when the link cannot be made.
 */
export async function downloadLinkFor(path: string, name: string): Promise<string | null> {
  const { data, error } = await createClient().storage.from(PICTURE_BUCKET).createSignedUrl(path, DOWNLOAD_SECONDS, { download: name });
  if (error || !data?.signedUrl) {
    logger.warn("Could not make a picture download link", { error: error?.message });
    return null;
  }
  return data.signedUrl;
}

/** Short-lived links for private pictures, remembered per picture until just before they run out. */
export function usePictureUrls(pictures: ChatPicture[]) {
  const key = pictures.map((p) => p.path).join("|");
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let off = false;
    const paths = key ? key.split("|") : [];
    const now = Date.now();
    const known: Record<string, string> = {};
    const need: string[] = [];
    for (const p of paths) {
      const hit = cache.get(p);
      if (hit && hit.until > now) known[p] = hit.url;
      else need.push(p);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start from what is already remembered
    setUrls(known);
    setFailed(false);
    if (need.length === 0) return;
    void createClient()
      .storage.from(PICTURE_BUCKET)
      .createSignedUrls(need, URL_SECONDS)
      .then(({ data, error }) => {
        if (off) return;
        if (error || !data) return setFailed(true);
        const next = { ...known };
        for (const row of data) {
          if (row.path && row.signedUrl) {
            cache.set(row.path, { url: row.signedUrl, until: Date.now() + (URL_SECONDS - 300) * 1000 });
            next[row.path] = row.signedUrl;
          }
        }
        setUrls(next);
        if (need.some((p) => !next[p])) setFailed(true);
      });
    return () => {
      off = true;
    };
  }, [key]);
  return { urls, failed };
}

const SHOWN = 4;

export function ChatPictures({ pictures, who, when }: { pictures: ChatPicture[]; who: string; when: string }) {
  const { urls, failed } = usePictureUrls(pictures);
  const [open, setOpen] = useState<number | null>(null);
  if (pictures.length === 0) return null;
  const shown = pictures.slice(0, SHOWN);
  const extra = pictures.length - SHOWN;
  return (
    <>
      <div
        data-testid="chat-pictures"
        className={cn("mt-1 grid max-w-[260px] gap-1", pictures.length === 1 ? "grid-cols-1" : "grid-cols-2")}
      >
        {shown.map((p, i) => (
          <button
            key={p.path}
            type="button"
            onClick={() => setOpen(i)}
            aria-label={`Open ${p.name}`}
            className={cn(
              "relative overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950",
              pictures.length === 1 ? "h-[170px]" : "aspect-[4/3]"
            )}
          >
            {urls[p.path] ? (
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link to private storage
              <img src={urls[p.path]} alt={p.name} loading="lazy" className="h-full w-full object-cover" />
            ) : failed ? (
              <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-[11px] text-zinc-500">
                <ImageOff className="h-4 w-4" />
                Could not load
              </span>
            ) : (
              <span className="block h-full w-full animate-pulse bg-zinc-900" />
            )}
            {i === SHOWN - 1 && extra > 0 && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-lg font-semibold text-white">+{extra}</span>
            )}
          </button>
        ))}
      </div>
      {open !== null && <PictureViewer pictures={pictures} urls={urls} start={open} who={who} when={when} onClose={() => setOpen(null)} />}
    </>
  );
}

function PictureViewer({
  pictures,
  urls,
  start,
  who,
  when,
  onClose,
}: {
  pictures: ChatPicture[];
  urls: Record<string, string>;
  start: number;
  who: string;
  when: string;
  onClose: () => void;
}) {
  const [i, setI] = useState(start);
  const p = pictures[i];
  const step = useCallback((d: number) => setI((n) => Math.min(pictures.length - 1, Math.max(0, n + d))), [pictures.length]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, step]);
  const url = urls[p.path];
  const [saving, setSaving] = useState(false);
  async function download() {
    if (saving) return;
    setSaving(true);
    const link = await downloadLinkFor(p.path, p.name);
    setSaving(false);
    if (!link) {
      toast.error(`Could not download "${p.name}". Try again.`);
      return;
    }
    // A link with a saving header: it downloads without leaving the page.
    const a = document.createElement("a");
    a.href = link;
    a.rel = "noopener";
    a.download = p.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  // Drawn straight on the page (not inside the chat panel): the panel sits under the site's top and
  // bottom bars, which would otherwise cover the viewer's own buttons.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={p.name} className="fixed inset-0 z-[100] flex flex-col bg-black/85" onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <div className="flex items-center gap-2 px-3 py-2.5 text-[13px] text-white" onClick={(e) => e.stopPropagation()}>
        <div className="min-w-0 flex-1">
          <b className="block truncate font-semibold">{p.name}</b>
          <small className="block text-[11px] text-zinc-400">
            {who} · {when} · {formatSize(p.size)}
          </small>
        </div>
        {url && (
          <button type="button" onClick={() => void download()} disabled={saving} aria-label="Download" title="Download" className="flex h-9 w-9 items-center justify-center rounded-lg text-white hover:bg-white/10 disabled:opacity-60">
            <Download className="h-4 w-4" />
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close" title="Close" className="flex h-9 w-9 items-center justify-center rounded-lg text-white hover:bg-white/10">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-2.5">
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link to private storage
          <img src={url} alt={p.name} onClick={(e) => e.stopPropagation()} className="max-h-[80vh] max-w-[90vw] rounded-lg object-contain" />
        ) : (
          <span className="text-sm text-zinc-400">Loading...</span>
        )}
        {i > 0 && (
          <button type="button" aria-label="Previous picture" onClick={(e) => { e.stopPropagation(); step(-1); }} className="absolute left-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-zinc-800/85 text-white">
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
        {i < pictures.length - 1 && (
          <button type="button" aria-label="Next picture" onClick={(e) => { e.stopPropagation(); step(1); }} className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-zinc-800/85 text-white">
            <ChevronRight className="h-4 w-4" />
          </button>
        )}
      </div>
      {pictures.length > 1 && <div className="pb-3.5 text-center text-xs text-zinc-400">{i + 1} of {pictures.length}</div>}
    </div>,
    document.body,
  );
}
