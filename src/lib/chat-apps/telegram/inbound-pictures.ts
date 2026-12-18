import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { callTelegram } from "./api";
import { getTelegramBotToken } from "./config";
import {
  PICTURE_BUCKET,
  PICTURE_TYPES,
  TELEGRAM_FETCH_MAX_BYTES,
  cleanPictureName,
  extFor,
  isPictureType,
  sniffImageType,
  type ChatPicture,
} from "@/lib/team-chat/pictures";

/** What we keep about a picture Telegram sent until the person has chosen a project. */
export interface TgPictureRef {
  file_id: string;
  name: string;
  mime: string;
  size: number;
}

interface TgPhotoSize { file_id: string; file_size?: number; width?: number; height?: number }
export interface TgPictureFields {
  photo?: TgPhotoSize[];
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
  caption?: string;
  media_group_id?: string;
}

export type FoundPicture =
  | { kind: "none" }
  | { kind: "picture"; ref: TgPictureRef }
  | { kind: "too_big" }
  | { kind: "other" };

/** The picture in one Telegram message: the largest photo, or a file that is one of the four kinds. */
export function findPicture(m: TgPictureFields): FoundPicture {
  if (m.photo && m.photo.length > 0) {
    const best = [...m.photo].sort((a, b) => (b.file_size ?? 0) - (a.file_size ?? 0))[0];
    if ((best.file_size ?? 0) > TELEGRAM_FETCH_MAX_BYTES) return { kind: "too_big" };
    // Telegram turns photos into JPEG; the real kind is checked again after download.
    return { kind: "picture", ref: { file_id: best.file_id, name: "photo.jpg", mime: "image/jpeg", size: best.file_size ?? 0 } };
  }
  if (m.document) {
    const mime = (m.document.mime_type ?? "").toLowerCase();
    if (!isPictureType(mime)) return { kind: "other" };
    if ((m.document.file_size ?? 0) > TELEGRAM_FETCH_MAX_BYTES) return { kind: "too_big" };
    return { kind: "picture", ref: { file_id: m.document.file_id, name: cleanPictureName(m.document.file_name ?? "", "picture"), mime, size: m.document.file_size ?? 0 } };
  }
  return { kind: "none" };
}

export function parseRefs(value: unknown): TgPictureRef[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is TgPictureRef => !!v && typeof v === "object" && typeof (v as TgPictureRef).file_id === "string");
}

/**
 * Fetches each picture from Telegram, checks the real kind from its first bytes (not what was
 * claimed) and saves it in chat storage under the sender's own folder. Throws when any step fails,
 * and removes what it had already saved so nothing is left behind.
 */
export async function saveTelegramPictures(
  db: SupabaseClient<Database>,
  call: typeof callTelegram,
  ideaId: string,
  userId: string,
  refs: TgPictureRef[],
  fetchImpl: typeof fetch = fetch,
): Promise<ChatPicture[]> {
  const saved: ChatPicture[] = [];
  try {
    for (const ref of refs) {
      const info = await call("getFile", { file_id: ref.file_id });
      const filePath = info.kind === "ok" ? (info.result as { file_path?: string })?.file_path : undefined;
      if (!filePath) throw new Error("Telegram would not give the file");
      const res = await fetchImpl(`https://api.telegram.org/file/bot${getTelegramBotToken()}/${filePath}`);
      if (!res.ok) throw new Error(`Telegram download answered ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > TELEGRAM_FETCH_MAX_BYTES) throw new Error("picture too big");
      const mime = sniffImageType(bytes);
      if (!mime || !(PICTURE_TYPES as readonly string[]).includes(mime)) throw new Error("not a picture");
      const path = `${ideaId}/${userId}/${crypto.randomUUID()}.${extFor(mime)}`;
      const { error } = await db.storage.from(PICTURE_BUCKET).upload(path, bytes, { contentType: mime });
      if (error) throw new Error(`saving the picture failed: ${error.message}`);
      saved.push({ path, name: ref.name, mime, size: bytes.length });
    }
  } catch (e) {
    if (saved.length) await db.storage.from(PICTURE_BUCKET).remove(saved.map((p) => p.path));
    throw e;
  }
  return saved;
}
