import type { AttachmentDraft, AttachmentUploadInput } from "~/types/crew";

export const MAX_ATTACHMENTS = 12;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const IMAGE_MIME_RE = /^image\/(png|jpe?g|webp|gif|bmp)$/i;

let seq = 0;
function nextDraftId(): string {
  seq += 1;
  return `att-${Date.now()}-${seq}`;
}

export function isImageFile(name: string, mime = ""): boolean {
  if (IMAGE_EXT_RE.test(name)) return true;
  return IMAGE_MIME_RE.test(mime.split(";")[0]?.trim() ?? "");
}

export function formatAttachmentSize(bytes: number | undefined): string {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

export async function readFilesAsAttachmentDrafts(
  files: FileList | File[],
  existingCount: number,
): Promise<{ drafts: AttachmentDraft[]; error: string | null }> {
  const list = Array.from(files);
  if (!list.length) return { drafts: [], error: null };

  const remainingSlots = MAX_ATTACHMENTS - existingCount;
  if (remainingSlots <= 0) {
    return { drafts: [], error: "MAX_COUNT" };
  }

  let error: string | null = null;
  const accepted = list.slice(0, remainingSlots);
  if (list.length > remainingSlots) {
    error = "MAX_COUNT";
  }

  const drafts: AttachmentDraft[] = [];
  for (const file of accepted) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      error = "MAX_SIZE";
      continue;
    }
    const dataUrl = await readFileAsDataUrl(file);
    const comma = dataUrl.indexOf(",");
    const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    const rawName = file.name?.trim();
    const mime = file.type || "";
    const image = isImageFile(rawName || "", mime);
    const extFromMime =
      mime === "image/png"
        ? ".png"
        : mime === "image/jpeg"
          ? ".jpg"
          : mime === "image/webp"
            ? ".webp"
            : mime === "image/gif"
              ? ".gif"
              : ".png";
    const name = rawName || (image ? `screenshot-${Date.now()}${extFromMime}` : `file-${Date.now()}`);
    drafts.push({
      id: nextDraftId(),
      name,
      mime,
      size: file.size,
      kind: image ? "image" : "file",
      dataBase64,
      ...(image ? { previewUrl: dataUrl } : {}),
    });
  }

  return { drafts, error };
}

export function createLocalPathDraft(rawPath: string): AttachmentDraft | null {
  const trimmed = rawPath.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  const name = parts.at(-1) ?? trimmed;
  const image = isImageFile(name);
  return {
    id: nextDraftId(),
    name,
    mime: "",
    size: 0,
    kind: image ? "image" : "file",
    path: trimmed,
  };
}

export function extractClipboardFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  if (clipboardData.items?.length) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (!files.length && clipboardData.files?.length) {
    files.push(...Array.from(clipboardData.files));
  }
  return files;
}

export function serializeAttachmentDrafts(drafts: AttachmentDraft[]): AttachmentUploadInput[] {
  return drafts.map((d) =>
    d.dataBase64 !== undefined
      ? { name: d.name, ...(d.mime ? { mime: d.mime } : {}), dataBase64: d.dataBase64 }
      : { path: d.path ?? d.name, name: d.name },
  );
}
