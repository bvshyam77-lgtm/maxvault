export type NodeKind = "file" | "folder";

export type VaultNode = {
  id: string;
  parentId: string | null;
  name: string;
  kind: NodeKind;
  mime: string;
  size: number;
  createdAt: number;
  updatedAt: number;
  trashedAt: number | null;
  trashedFrom: string | null;
  starred: boolean;
  gitSha: string | null;
  contentDirty: boolean;
  localOnly: boolean;
  localOnlyReason: string | null;
};

export type VaultView = "drive" | "starred" | "recent" | "trash";
export type VaultLayout = "grid" | "list";

export type RateInfo = {
  remaining: number;
  limit: number;
  reset: number;
};

export type GithubSettings = {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  connected: boolean;
  login: string;
  autoSync: boolean;
  lastSyncAt: number | null;
  rate: RateInfo | null;
  repoSizeKb: number | null;
};

export type SyncStatus = {
  running: boolean;
  mode: "push" | "pull" | "idle";
  done: number;
  total: number;
  label: string;
  error: string | null;
};

export type UploadPlan = {
  file: File;
  folders: string[];
};

export const EMPTY_GITHUB: GithubSettings = {
  token: "",
  owner: "",
  repo: "",
  branch: "main",
  connected: false,
  login: "",
  autoSync: false,
  lastSyncAt: null,
  rate: null,
  repoSizeKb: null,
};

export const IDLE_SYNC: SyncStatus = {
  running: false,
  mode: "idle",
  done: 0,
  total: 0,
  label: "",
  error: null,
};
