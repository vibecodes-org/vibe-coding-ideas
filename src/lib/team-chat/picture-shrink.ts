import sharp from "sharp";

/** The longest side a session is given. Larger pictures cost the model more and add nothing. */
export const MODEL_PICTURE_MAX_EDGE = 1568;
/** A tool answer must stay well under the 4.5 MB reply cap of a serverless function once base64-encoded. */
export const MODEL_PICTURE_MAX_BYTES = 2 * 1024 * 1024;

export interface ShrunkPicture {
  data: Buffer;
  mime: "image/png" | "image/jpeg";
}

/**
 * Makes a chat picture small enough to hand to an AI session (card 1162, stage 2). Only the first
 * frame of an animation is kept. A picture with see-through parts stays a PNG; anything else
 * becomes a JPEG at about 80% quality. Metadata is stripped. Throws when the bytes are not a
 * readable picture.
 */
export async function shrinkForModel(input: Buffer): Promise<ShrunkPicture> {
  const base = () =>
    sharp(input, { animated: false, failOn: "error" })
      .rotate()
      .resize({ width: MODEL_PICTURE_MAX_EDGE, height: MODEL_PICTURE_MAX_EDGE, fit: "inside", withoutEnlargement: true });
  const meta = await sharp(input, { animated: false }).metadata();
  if (meta.hasAlpha) {
    const png = await base().png({ compressionLevel: 9 }).toBuffer();
    if (png.length <= MODEL_PICTURE_MAX_BYTES) return { data: png, mime: "image/png" };
    // A big see-through picture: flatten onto white rather than send something too large.
    const flat = await base().flatten({ background: "#ffffff" }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
    return { data: flat, mime: "image/jpeg" };
  }
  let quality = 80;
  let data = await base().jpeg({ quality, mozjpeg: true }).toBuffer();
  while (data.length > MODEL_PICTURE_MAX_BYTES && quality > 40) {
    quality -= 15;
    data = await base().jpeg({ quality, mozjpeg: true }).toBuffer();
  }
  if (data.length > MODEL_PICTURE_MAX_BYTES) throw new Error("That picture is too detailed to hand over. Use the download link instead.");
  return { data, mime: "image/jpeg" };
}
