import localforage from "localforage";
import { appDatabase } from "@workbench/utils/indexed-db";
import { ImportError, listYurenImages, YUREN_ORIGIN } from "@infinite-canvas/model-runtime/yuren-images";
import type { ChannelAdapter } from "./runtime";
import type { ModelChannel } from "@infinite-canvas/shared/channels";

export const CANVAS_ORIGIN = "https://canvas.yurenapi.com";
export const secretSlot = (groupId: string) => "infinite-canvas-v1:yuren-key:" + groupId;

export function credential(groupId: string) {
    if (location.origin !== CANVAS_ORIGIN || !window.isSecureContext) return null;
    try {
        return localStorage.getItem(secretSlot(groupId));
    } catch {
        throw new ImportError("storage");
    }
}

export function createBrowserChannels(): ChannelAdapter {
    const db = localforage.createInstance({ name: appDatabase, storeName: "channels", driver: localforage.INDEXEDDB });
    const read = async () => (await db.getItem<ModelChannel[]>("channels")) ?? [];
    // Keep any unrelated channel records intact. Never activate a legacy channel
    // or use its secret against this edition's fixed endpoint.
    const managed = (channel: ModelChannel) => channel.id.startsWith("yuren-") && channel.baseUrl === YUREN_ORIGIN && channel.groups.length === 1;
    return {
        async load() {
            return (await read()).filter(managed).map((channel) => ({
                ...channel,
                groups: channel.groups.map((group) => ({ ...group, apiKey: "", hasApiKey: Boolean(credential(group.id)) })),
            }));
        },
        async save(channels) {
            if (!channels.every(managed)) throw new ImportError("storage");
            const others = (await read()).filter((channel) => !managed(channel));
            const safe = channels.map(({ id, name, groups }) => ({
                id, name, baseUrl: YUREN_ORIGIN,
                groups: groups.map(({ id, name, models, hasApiKey, v1betaModels }) => ({ id, name, models, apiKey: "", hasApiKey, v1betaModels })),
            }));
            await db.setItem("channels", [...others, ...safe]);
            return safe;
        },
        async listModels(channel, group, _format, signal) {
            const key = managed(channel) && credential(group.id);
            if (!key) throw new ImportError("invalid");
            return (await listYurenImages(key, signal)).map((model) => model.name);
        },
    };
}
