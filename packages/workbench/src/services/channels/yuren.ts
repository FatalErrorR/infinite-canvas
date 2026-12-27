import { nanoid } from "nanoid";
import { ImportError, listYurenImages, YUREN_ORIGIN, type ImagePlatform } from "@infinite-canvas/model-runtime/yuren-images";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { encodeGroupModel, useConfigStore, withChannels, type AiConfig } from "@workbench/stores/use-config-store";
import { CANVAS_ORIGIN, credential, secretSlot } from "./browser";
import { channels } from "./runtime";

export type ImportDetails = { platform?: ImagePlatform; groupName?: string; expiresAt?: number };

function assertActive(signal?: AbortSignal, expiresAt?: number) {
    if (signal?.aborted || (expiresAt !== undefined && Date.now() >= expiresAt)) throw new ImportError("expired");
}

// Re-read inside the lock: two handoffs can finish in different tabs.
async function changeChannels<T>(mutate: (saved: ModelChannel[]) => Promise<T>) {
    const run = async () => mutate(await channels.load() ?? []);
    try {
        return await (navigator.locks ? navigator.locks.request("yuren-canvas-channels", run) : run());
    } catch (error) {
        throw error instanceof ImportError ? error : new ImportError("storage");
    }
}

// Commit the secret and the channel metadata before publishing the new selection.
// Zustand writes preferences synchronously after changing its in-memory state.
async function commit(previous: ModelChannel[], next: ModelChannel[], groupId: string, key: string | null, selection: string, signal?: AbortSignal, expiresAt?: number) {
    const slot = secretSlot(groupId);
    const before = credential(groupId);
    const old = useConfigStore.getState().config;
    let saved = false;
    let published = false;
    assertActive(signal, expiresAt);
    try {
        if (key && !before) localStorage.setItem(slot, key);
        if (key && credential(groupId) !== key) throw new ImportError("storage");
        const metadata = await channels.save(next);
        saved = true;
        assertActive(signal, expiresAt);
        const config: AiConfig = withChannels({ ...old, model: "", imageModel: selection }, metadata);
        published = true;
        useConfigStore.setState({ config });
        if (!key) localStorage.removeItem(slot);
    } catch (error) {
        if (key && !before) localStorage.removeItem(slot);
        if (published) {
            try { useConfigStore.setState({ config: old }); } catch { /* State restored even if preferences are full. */ }
        }
        if (saved) await channels.save(previous);
        throw error;
    }
}

export async function importYurenKey(value: string, details: ImportDetails = {}, signal?: AbortSignal, refreshId?: string) {
    if (location.origin !== CANVAS_ORIGIN || !window.isSecureContext) throw new ImportError("expired");
    const key = value.trim();
    const models = await listYurenImages(key, details.platform, signal);
    return changeChannels(async (saved) => {
        const current = saved.find((item) => credential(item.groups[0].id) === key);
        if (refreshId && current?.id !== refreshId) throw new ImportError("expired");
        const groupId = current?.groups[0].id ?? nanoid();
        const groupName = details.groupName?.trim();
        const name = groupName && !groupName.includes(key) ? groupName
            : current?.groups[0].name || "生图 " + groupId.slice(0, 5);
        const channel: ModelChannel = {
            id: current?.id ?? "yuren-" + nanoid(),
            name: "YurenAPI",
            baseUrl: YUREN_ORIGIN,
            groups: [{ id: groupId, name, models, apiKey: "", hasApiKey: true }],
        };
        const next = current ? saved.map((item) => item === current ? channel : item) : [...saved, channel];
        const selected = useConfigStore.getState().config.imageModel;
        const model = models.find((item) => encodeGroupModel(groupId, item.name) === selected)
            ?? models.find((item) => item.name === "gpt-image-2")
            ?? models.find((item) => item.name !== "grok-imagine-edit") ?? models[0];
        await commit(saved, next, groupId, key, encodeGroupModel(groupId, model.name), signal, details.expiresAt);
        return { count: models.length, model: model.name };
    });
}

export function refreshYurenKey(channel: ModelChannel, signal?: AbortSignal) {
    const group = channel.groups[0];
    const key = credential(group.id);
    if (!key) throw new ImportError("invalid");
    const scripts = new Set(group.models.map((item) => item.scriptId));
    const platform = scripts.size !== 1 ? undefined : scripts.has("grok-image") ? "grok" : "openai";
    return importYurenKey(key, { platform }, signal, channel.id);
}

export function removeYurenKey(id: string) {
    return changeChannels(async (saved) => {
        const channel = saved.find((item) => item.id === id);
        if (!channel) throw new ImportError("expired");
        const groupId = channel.groups[0].id;
        const next = saved.filter((item) => item.id !== id);
        const current = useConfigStore.getState().config.imageModel;
        await commit(saved, next, groupId, null, current.startsWith(groupId + "::") ? "" : current);
    });
}
