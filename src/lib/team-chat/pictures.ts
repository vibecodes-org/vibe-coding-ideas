/**
 * Pictures in team chat (card 1162). Pure helpers shared by the browser, the server, the Telegram
 * code and the AI tools, so every place agrees on what a picture is and what is allowed.
 */

export const PICTURE_BUCKET = "team-chat-pictures";
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type PictureType = (typeof PICTURE_TYPES)[number];
export const MAX_PICTURE_BYTES = 50 * 1024 * 1024;
export const MAX_PICTURES = 10;
/** Telegram: a bot sends a photo up to 10 MB (bigger goes as a file) and fetches files up to 20 MB. */
export const TELEGRAM_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const TELEGRAM_FETCH_MAX_BYTES = 20 * 1024 * 1024;
export const PICTURE_ACCEPT = PICTURE_TYPES.join(",");

export interface ChatPicture {
  /** `<idea_id>/<author_id>/<uuid>.<ext>` in the team-chat-pictures bucket. */
  path: string;
  name: string;
  mime: PictureType;
  size: number;
  width?: number;
  height?: number;
}

const EXT: Record<PictureType, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const MIME_BY_EXT: Record<string, PictureType> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

export function extFor(mime: PictureType): string {
  return EXT[mime];
}

export function isPictureType(t: unknown): t is PictureType {
  return typeof t === "string" && (PICTURE_TYPES as readonly string[]).includes(t);
}

export function formatPictureCount(n: number): string {
  return n === 1 ? "1 picture" : `${n} pictures`;
}

/** "[2 pictures: a.png, b.png]" for the AI tools' chat listing. */
export function pictureNamesLine(pictures: ChatPicture[]): string {
  return `[${formatPictureCount(pictures.length)}: ${pictures.map((p) => p.name).join(", ")}]`;
}

/** Whole megabytes, rounded to the nearest, never "0 MB" (used in the too-big message). */
function mb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface CandidateFile {
  name: string;
  type: string;
  size: number;
}

/**
 * Checks files someone picked, pasted or dropped. Returns those to add (with the type filled in
 * from the extension when the browser gave none) and one message per problem, worded as in the
 * approved mock.
 */
export function checkPictureFiles<T extends CandidateFile>(
  files: T[],
  alreadyCount: number
): { accepted: Array<{ file: T; type: PictureType }>; errors: string[] } {
  const errors: string[] = [];
  const ok: Array<{ file: T; type: PictureType }> = [];
  for (const file of files) {
    let type = file.type;
    if (!type) type = MIME_BY_EXT[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "";
    if (!isPictureType(type)) {
      errors.push(`"${file.name}" is not a picture, so it was not added. You can send PNG, JPEG, GIF or WebP pictures.`);
      continue;
    }
    if (file.size > MAX_PICTURE_BYTES) {
      errors.push(`"${file.name}" is ${mb(file.size)}. Pictures can be up to 50 MB.`);
      continue;
    }
    // A real File's type cannot be set, so the type found is carried beside it.
    ok.push({ file, type });
  }
  const room = Math.max(0, MAX_PICTURES - alreadyCount);
  const accepted = ok.slice(0, room);
  const left = ok.length - accepted.length;
  if (left > 0) {
    errors.push(
      `You can send up to ${MAX_PICTURES} pictures in one message, so the last ${left === 1 ? "one was" : `${left} were`} not added.`
    );
  }
  return { accepted, errors };
}

/** Which of the four kinds these first bytes are, or null. Used on files fetched from outside. */
export function sniffImageType(b: Uint8Array): PictureType | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const head = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (b.length >= 6 && (head(0, 6) === "GIF87a" || head(0, 6) === "GIF89a")) return "image/gif";
  if (b.length >= 12 && head(0, 4) === "RIFF" && head(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Reads the jsonb column safely: anything malformed is dropped rather than shown. */
export function parsePictures(value: unknown): ChatPicture[] {
  if (!Array.isArray(value)) return [];
  const out: ChatPicture[] = [];
  for (const v of value) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (typeof o.path !== "string" || typeof o.name !== "string" || !isPictureType(o.mime) || typeof o.size !== "number") continue;
    const p: ChatPicture = { path: o.path, name: o.name, mime: o.mime, size: o.size };
    if (typeof o.width === "number") p.width = o.width;
    if (typeof o.height === "number") p.height = o.height;
    out.push(p);
  }
  return out;
}

export function pictureFolder(ideaId: string, authorId: string): string {
  return `${ideaId}/${authorId}/`;
}

/** A readable file name for storage and for what people see: no path pieces, at most 120 characters. */
export function cleanPictureName(name: string, fallback = "picture"): string {
  const base = name.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
  return (base || fallback).slice(0, 120);
}
