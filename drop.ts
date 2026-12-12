import type { UploadPlan } from "@/lib/vault/types";

function plansFromFiles(files: File[]): UploadPlan[] {
  return files.map((file) => {
    const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
    const parts = relative.split("/").filter(Boolean);
    return { file, folders: parts.length > 1 ? parts.slice(0, -1) : [] };
  });
}

function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const read = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(all);
          return;
        }
        all.push(...batch);
        read();
      }, reject);
    };
    read();
  });
}

async function walkEntry(entry: FileSystemEntry, folders: string[]): Promise<UploadPlan[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    return [{ file, folders }];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children = await readEntries(reader);
  const plans: UploadPlan[] = [];
  for (const child of children) {
    plans.push(...(await walkEntry(child, [...folders, entry.name])));
  }
  return plans;
}

export async function plansFromDataTransfer(transfer: DataTransfer): Promise<UploadPlan[]> {
  const entries = [...transfer.items]
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (entries.length === 0) return plansFromFiles([...transfer.files]);
  const plans: UploadPlan[] = [];
  for (const entry of entries) plans.push(...(await walkEntry(entry, [])));
  return plans.length ? plans : plansFromFiles([...transfer.files]);
}

export function plansFromFileList(list: FileList | null): UploadPlan[] {
  if (!list) return [];
  return plansFromFiles([...list]);
}

export function isFileDrag(transfer: DataTransfer | null): boolean {
  return Array.from(transfer?.types ?? []).includes("Files");
}
