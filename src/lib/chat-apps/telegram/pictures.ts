import { TELEGRAM_PHOTO_MAX_BYTES, type ChatPicture } from "@/lib/team-chat/pictures";

/** Telegram's caption limit, counted after its own markup is read. */
export const TELEGRAM_CAPTION_LIMIT = 1024;
/** Telegram fetches a photo from a link up to 5 MB and a file up to 20 MB; bigger ones must be uploaded to it. */
export const LINK_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const LINK_FILE_MAX_BYTES = 20 * 1024 * 1024;

export interface PictureUpload {
  /** The name Telegram is told to read the bytes from ("attach://<name>"). */
  attach: string;
  path: string;
  filename: string;
  mime: string;
}

export interface PictureCall {
  method: "sendMessage" | "sendPhoto" | "sendDocument" | "sendMediaGroup";
  payload: Record<string, unknown>;
  uploads: PictureUpload[];
}

/** A photo, unless one of the pictures is over 10 MB: then every picture goes as a file. */
export function sendsAsFiles(pictures: ChatPicture[]): boolean {
  return pictures.some((p) => p.size > TELEGRAM_PHOTO_MAX_BYTES);
}

/** Which pictures Telegram must be given the bytes of (it cannot fetch them from a link). */
export function needsUpload(p: ChatPicture, asFile: boolean): boolean {
  return p.size > (asFile ? LINK_FILE_MAX_BYTES : LINK_PHOTO_MAX_BYTES);
}

/**
 * The Telegram calls that deliver one chat message with pictures, in order.
 * - One picture: sendPhoto (10 MB or less) or sendDocument; two to ten: one album.
 * - The words go in the first picture's caption. When they are over the caption limit they go
 *   first as a normal message and the pictures follow with no caption.
 * `links` maps each picture's storage path to a short-lived link Telegram can fetch.
 */
export function buildPictureCalls(input: {
  chatId: string;
  text: string;
  pictures: ChatPicture[];
  links: Record<string, string>;
}): PictureCall[] {
  const { chatId, pictures, links } = input;
  const text = input.text.trimEnd();
  const asFile = sendsAsFiles(pictures);
  const calls: PictureCall[] = [];
  let caption: string | undefined = text;
  if (text.length > TELEGRAM_CAPTION_LIMIT) {
    calls.push({
      method: "sendMessage",
      payload: { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } },
      uploads: [],
    });
    caption = undefined;
  }
  const capFields = (first: boolean) => (first && caption ? { caption, parse_mode: "HTML" } : {});
  const uploads: PictureUpload[] = [];
  const refFor = (p: ChatPicture, i: number): string => {
    if (!needsUpload(p, asFile)) return links[p.path];
    const attach = `file${i}`;
    uploads.push({ attach, path: p.path, filename: p.name, mime: p.mime });
    return `attach://${attach}`;
  };
  if (pictures.length === 1) {
    const p = pictures[0];
    const ref = refFor(p, 0);
    const field = asFile ? "document" : "photo";
    calls.push({
      method: asFile ? "sendDocument" : "sendPhoto",
      payload: { chat_id: chatId, [field]: ref, ...capFields(true) },
      uploads,
    });
  } else {
    const media = pictures.map((p, i) => ({
      type: asFile ? "document" : "photo",
      media: refFor(p, i),
      ...capFields(i === 0),
    }));
    calls.push({ method: "sendMediaGroup", payload: { chat_id: chatId, media }, uploads });
  }
  return calls;
}

/** The ids of the Telegram messages a send created (one for most calls, several for an album). */
export function messageIdsFrom(result: unknown): string[] {
  const list = Array.isArray(result) ? result : [result];
  const ids: string[] = [];
  for (const r of list) {
    const id = (r as { message_id?: number } | null)?.message_id;
    if (typeof id === "number") ids.push(String(id));
  }
  return ids;
}
