// Which kind of picture a file is, from its first bytes (card 1162, stage 3). The same rules as
// sniffImageType in src/lib/team-chat/pictures.ts; a test runs both on the same samples.

/** @param {Uint8Array} b @returns {"image/png"|"image/jpeg"|"image/gif"|"image/webp"|null} */
export function sniffPictureType(b) {
  if (!b || typeof b.length !== "number") return null;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const head = (from, to) => String.fromCharCode(...b.slice(from, to));
  if (b.length >= 6 && (head(0, 6) === "GIF87a" || head(0, 6) === "GIF89a")) return "image/gif";
  if (b.length >= 12 && head(0, 4) === "RIFF" && head(8, 12) === "WEBP") return "image/webp";
  return null;
}
