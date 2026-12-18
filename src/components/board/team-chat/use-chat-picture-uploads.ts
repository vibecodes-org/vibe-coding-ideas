"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/client";
import { PICTURE_BUCKET, checkPictureFiles, extFor, formatSize, type PictureType } from "@/lib/team-chat/pictures";
import type { PictureRef } from "@/lib/team-chat/pictures-server";

/** What the person sees when a picture does not go up. The raw reason is logged, never shown. */
export const uploadFailureText = (name: string) => `Could not upload "${name}".`;

export interface PendingPicture {
  id: string;
  name: string;
  size: number;
  mime: PictureType;
  /** A small preview made in the browser, so nothing has to be fetched back. */
  previewUrl: string;
  status: "uploading" | "done" | "error";
  path: string;
  error?: string;
}

/**
 * The pictures someone is adding to the message they are writing. Each goes straight from the
 * browser to private storage (so the website's own size cap never applies), under the sender's
 * own folder. Progress is a spinner on the picture: the storage library reports no byte counts.
 */
export function useChatPictureUploads(ideaId: string, userId: string) {
  const [items, setItems] = useState<PendingPicture[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const itemsRef = useRef<PendingPicture[]>([]);
  const files = useRef(new Map<string, File>());
  const set = useCallback((next: PendingPicture[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);
  const patch = useCallback(
    (id: string, change: Partial<PendingPicture>) => set(itemsRef.current.map((p) => (p.id === id ? { ...p, ...change } : p))),
    [set]
  );

  const upload = useCallback(
    async (p: PendingPicture) => {
      const file = files.current.get(p.id);
      if (!file) return;
      try {
        const { error } = await createClient().storage.from(PICTURE_BUCKET).upload(p.path, file, { contentType: p.mime, upsert: false });
        if (!itemsRef.current.some((x) => x.id === p.id)) {
          // Taken off while it was going up: remove what arrived.
          if (!error) await createClient().storage.from(PICTURE_BUCKET).remove([p.path]);
          return;
        }
        if (error) throw error;
        patch(p.id, { status: "done", error: undefined });
      } catch (e) {
        logger.warn("Chat picture upload failed", { error: e instanceof Error ? e.message : String(e) });
        if (itemsRef.current.some((x) => x.id === p.id)) patch(p.id, { status: "error", error: uploadFailureText(p.name) });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- retry is defined below and only reads refs
    [patch]
  );

  function retry(id: string) {
    const p = itemsRef.current.find((x) => x.id === id);
    if (!p) return;
    patch(id, { status: "uploading", error: undefined });
    void upload({ ...p, status: "uploading" });
  }

  const add = useCallback(
    (list: File[]) => {
      const { accepted, errors } = checkPictureFiles(list, itemsRef.current.length);
      setProblems(errors);
      const made: PendingPicture[] = accepted.map(({ file: f, type }) => {
        const id = crypto.randomUUID();
        files.current.set(id, f);
        return {
          id,
          name: f.name || "picture",
          size: f.size,
          mime: type,
          previewUrl: URL.createObjectURL(f),
          status: "uploading",
          path: `${ideaId}/${userId}/${crypto.randomUUID()}.${extFor(type)}`,
        };
      });
      if (made.length === 0) return;
      set([...itemsRef.current, ...made]);
      made.forEach((p) => void upload(p));
    },
    [ideaId, userId, set, upload]
  );

  const forget = useCallback((p: PendingPicture) => {
    files.current.delete(p.id);
    URL.revokeObjectURL(p.previewUrl);
  }, []);

  const remove = useCallback(
    (id: string) => {
      const p = itemsRef.current.find((x) => x.id === id);
      if (!p) return;
      set(itemsRef.current.filter((x) => x.id !== id));
      forget(p);
      // A picture that already arrived is taken back out of storage; one still going up is cleaned when it lands.
      if (p.status === "done") void createClient().storage.from(PICTURE_BUCKET).remove([p.path]);
    },
    [set, forget]
  );

  /** Hands the finished pictures to a send and empties the tray (storage is left alone: they are now the message's). */
  const take = useCallback((): { refs: PictureRef[]; taken: PendingPicture[] } => {
    const taken = itemsRef.current.filter((p) => p.status === "done");
    set(itemsRef.current.filter((p) => p.status !== "done"));
    setProblems([]);
    return { refs: taken.map((p) => ({ path: p.path, name: p.name })), taken };
  }, [set]);

  /** A failed send puts its pictures back in the tray, still uploaded. */
  const putBack = useCallback((taken: PendingPicture[]) => set([...taken, ...itemsRef.current]), [set]);

  /** Pictures that did not go up, each shown as a problem line with Try again. */
  const failures = items.filter((p) => p.status === "error").map((p) => ({ id: p.id, text: uploadFailureText(p.name) }));
  const uploading = items.some((p) => p.status === "uploading");
  const failed = items.some((p) => p.status === "error");
  const ready = items.filter((p) => p.status === "done").length;

  useEffect(() => {
    const live = files.current;
    const tray = itemsRef;
    return () => {
      tray.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      live.clear();
    };
  }, []);

  return { items, problems, failures, add, remove, retry, take, putBack, uploading, failed, ready, formatSize };
}
