import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import {
  PICTURE_BUCKET,
  MAX_PICTURES,
  MAX_PICTURE_BYTES,
  isPictureType,
  pictureFolder,
  cleanPictureName,
  type ChatPicture,
} from "./pictures";

type Client = SupabaseClient<Database>;

/** What the browser says about a picture it uploaded. Only the path and name are trusted as hints. */
export interface PictureRef {
  path: string;
  name: string;
}

const PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,100}$/i;

/**
 * Turns the browser's list of uploaded pictures into checked ones. Each path must sit in
 * `<idea>/<author>/`, and the file must exist: its size and kind come from storage, never from the
 * browser. Throws a message fit to show.
 */
export async function verifyChatPictures(service: Client, ideaId: string, authorId: string, refs: PictureRef[]): Promise<ChatPicture[]> {
  if (refs.length > MAX_PICTURES) throw new Error(`You can send up to ${MAX_PICTURES} pictures in one message`);
  const folder = pictureFolder(ideaId, authorId);
  const seen = new Set<string>();
  const out: ChatPicture[] = [];
  for (const ref of refs) {
    if (typeof ref?.path !== "string" || !PATH_RE.test(ref.path) || !ref.path.startsWith(folder)) {
      throw new Error("One of the pictures is not from this project, so the message was not sent");
    }
    if (seen.has(ref.path)) continue;
    seen.add(ref.path);
    const { data, error } = await service.storage.from(PICTURE_BUCKET).info(ref.path);
    if (error || !data) {
      logger.warn("chat picture not found in storage", { error: error?.message });
      throw new Error("A picture did not finish uploading, so the message was not sent. Remove it and add it again.");
    }
    const mime = data.contentType ?? "";
    const size = data.size ?? 0;
    if (!isPictureType(mime) || size <= 0 || size > MAX_PICTURE_BYTES) {
      throw new Error("One of the pictures is not a PNG, JPEG, GIF or WebP of 50 MB or less, so the message was not sent");
    }
    out.push({ path: ref.path, name: cleanPictureName(ref.name), mime, size });
  }
  return out;
}

/** Deletes picture files. Never throws: a failed clean-up is logged and the caller carries on. */
export async function removeChatPictureFiles(service: Client, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    const { error } = await service.storage.from(PICTURE_BUCKET).remove(paths);
    if (error) logger.error("could not remove chat pictures", { error: error.message, count: paths.length });
  } catch (e) {
    logger.error("could not remove chat pictures", { error: e instanceof Error ? e.message : String(e) });
  }
}
