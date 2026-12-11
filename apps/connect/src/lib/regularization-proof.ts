/** Phone galleries often send image/jpg, empty MIME, or HEIC. Match by type or file name. */
const PROOF_BY_MIME = new Map([
  ["image/jpeg", ".jpg"],
  ["image/jpg", ".jpg"],
  ["image/pjpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["image/heic", ".heic"],
  ["image/heif", ".heif"]
]);

const PROOF_BY_EXTENSION = new Map([
  [".jpg", ".jpg"],
  [".jpeg", ".jpg"],
  [".png", ".png"],
  [".webp", ".webp"],
  [".heic", ".heic"],
  [".heif", ".heif"]
]);

export const REGULARIZATION_PROOF_ACCEPT = "image/jpeg,image/jpg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif";

export function regularizationProofExtension(file: { type?: string; name?: string }) {
  const mime = String(file.type ?? "").trim().toLowerCase();
  if (PROOF_BY_MIME.has(mime)) return PROOF_BY_MIME.get(mime)!;
  const name = String(file.name ?? "").trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  return PROOF_BY_EXTENSION.get(name.slice(dot)) ?? "";
}

export function isRegularizationProofFile(file: { type?: string; name?: string }) {
  return Boolean(regularizationProofExtension(file));
}

const MAX_PROOF_BYTES = 5 * 1024 * 1024;
const MAX_PROOF_DIMENSION = 1920;
const PROOF_JPEG_QUALITY = 0.85;

/**
 * Resizes a proof image to fit within MAX_PROOF_DIMENSION on the longest side
 * and re-encodes as JPEG if the file exceeds MAX_PROOF_BYTES.
 * HEIC/HEIF files are returned unchanged (browser cannot draw them on canvas).
 * Returns the original file when no resizing is needed.
 */
export async function resizeProofImage(file: File): Promise<File> {
  const ext = regularizationProofExtension(file);
  // Cannot resize HEIC on canvas; return as-is and let the server reject if too large.
  if (ext === ".heic" || ext === ".heif") return file;
  if (file.size <= MAX_PROOF_BYTES) return file;

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > MAX_PROOF_DIMENSION || height > MAX_PROOF_DIMENSION) {
        if (width >= height) {
          height = Math.round((height * MAX_PROOF_DIMENSION) / width);
          width = MAX_PROOF_DIMENSION;
        } else {
          width = Math.round((width * MAX_PROOF_DIMENSION) / height);
          height = MAX_PROOF_DIMENSION;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) { resolve(file); return; }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) { resolve(file); return; }
          const resized = new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" });
          resolve(resized);
        },
        "image/jpeg",
        PROOF_JPEG_QUALITY,
      );
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}
