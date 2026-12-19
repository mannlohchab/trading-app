// Pictures from a file, a paste or a drop, shrunk and re-encoded in the browser before upload.

/** A data URL of the picture with its longest side at most `maxSide` pixels. */
export async function shrinkImage(file: Blob, maxSide: number): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Only pictures can be added here.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That picture couldn't be read.");
  });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("That picture couldn't be read.");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // WebP keeps chart lines and text sharp at a small size; browsers that can't write it give JPEG.
  const webp = canvas.toDataURL("image/webp", 0.9);
  if (webp.startsWith("data:image/webp")) return webp;
  return canvas.toDataURL("image/jpeg", 0.88);
}
