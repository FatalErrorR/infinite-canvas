import type { CreateMode } from "@workbench/services/create/logs";

export type PendingCreateDraft = {
    type: CreateMode;
    files: File[];
    submittedPrompt?: string;
};

let pending: PendingCreateDraft | undefined;

export function stageCreateDraft(draft: PendingCreateDraft) {
    pending = draft;
}

export function takeCreateDraft() {
    const current = pending;
    pending = undefined;
    return current;
}
