import { nanoid } from "nanoid";
import { ImportError, listYurenImages, parseImageScores, sortImages, YUREN_ORIGIN, type ImagePlatform } from "@infinite-canvas/model-runtime/yuren-images";
import type { ChannelModel, ModelChannel, ModelGroup } from "@infinite-canvas/shared/channels";
import { encodeGroupModel, modelOptionName, useConfigStore, withChannels, type AiConfig } from "@workbench/stores/use-config-store";
import { CANVAS_ORIGIN, credential, secretSlot } from "./browser";
import { channels } from "./runtime";

// Each kind of model usually has its own key, so a key is named after what it draws with.
const kinds: Record<string, string> = { "openai-image": "GPT", "grok-image": "Grok", "gemini-image": "Banana" };
export const keyKind = (models: ChannelModel[]) => [...new Set(models.map((item) => kinds[item.scriptId ?? ""] ?? "生图"))].join(" / ");

function defaultName(models: ChannelModel[], others: ModelChannel[]) {
    const kind = keyKind(models);
    const taken = others.map((item) => item.groups[0].name);
    let name = kind;
    for (let index = 2; taken.includes(name); index++) name = kind + " " + index;
    return name;
}

export type ImportDetails = { platform?: ImagePlatform; groupName?: string; expiresAt?: number; background?: boolean };

// Served as a separate file, so replacing it is enough to update the scores. Without it,
// models are ordered by version number.
let scores: Promise<Map<string, number>> | undefined;
function imageScores() {
    return scores ??= fetch("/models/image-models.json", { cache: "no-cache", signal: AbortSignal.timeout(20_000) })
        .then(async (response) => parseImageScores(response.ok && await response.json()))
        .catch(() => new Map());
}

// The picked model stays for as long as the gateway offers it, and returns with it. A new
// model is listed first but only becomes the default once it has a score.
function chooseModel({ pickedImageModel }: AiConfig, { id, models }: Pick<ModelGroup, "id" | "models">, known: Map<string, number>) {
    const model = models.find(({ name }) => encodeGroupModel(id, name) === pickedImageModel)
        ?? models.find(({ name }) => known.has(name.toLowerCase())) ?? models[0];
    return encodeGroupModel(id, model.name);
}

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
async function commit(previous: ModelChannel[], next: ModelChannel[], groupId: string, key: string | null, select: (config: AiConfig) => string, signal?: AbortSignal, expiresAt?: number) {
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
        published = true;
        useConfigStore.setState(({ config }) => ({ config: withChannels({ ...config, model: "", imageModel: select(config) }, metadata) }));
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
    const known = await imageScores();
    const models = sortImages(await listYurenImages(key, details.platform, signal, known), known);
    return changeChannels(async (saved) => {
        const current = saved.find((item) => credential(item.groups[0].id) === key);
        if (refreshId && current?.id !== refreshId) throw new ImportError("expired");
        const groupId = current?.groups[0].id ?? nanoid();
        const groupName = details.groupName?.trim();
        // Earlier versions made up names ending in a random code. Replace those, keep any other.
        const named = current && !current.groups[0].name.endsWith("生图 " + groupId.slice(0, 5)) && current.groups[0].name;
        const name = named || (groupName && !groupName.includes(key) ? groupName : defaultName(models, saved.filter((item) => item !== current)));
        const channel: ModelChannel = {
            id: current?.id ?? "yuren-" + nanoid(),
            name: "YurenAPI",
            baseUrl: YUREN_ORIGIN,
            groups: [{ id: groupId, name, models, apiKey: "", hasApiKey: true }],
        };
        const next = current ? saved.map((item) => item === current ? channel : item) : [...saved, channel];
        // A background refresh never moves the user to another key.
        await commit(saved, next, groupId, key, (config) => details.background && !config.imageModel.startsWith(groupId + "::") ? config.imageModel
            : chooseModel(config, { id: groupId, models }, known), signal, details.expiresAt);
        return { count: models.length, model: modelOptionName(useConfigStore.getState().config.imageModel) };
    });
}

function platformOf(models: ChannelModel[]) {
    const [script, ...others] = new Set(models.map((item) => item.scriptId));
    return others.length ? undefined : script?.replace("-image", "") as ImagePlatform | undefined;
}

export function refreshYurenKey(channel: ModelChannel, signal?: AbortSignal) {
    const group = channel.groups[0];
    const key = credential(group.id);
    if (!key) throw new ImportError("invalid");
    return importYurenKey(key, { platform: platformOf(group.models) }, signal, channel.id);
}

// Runs once per page load, after the first render. A failed or empty answer keeps the saved list.
export async function refreshImageModels() {
    if (!(await imageScores()).size) return;
    for (const { id, groups: [group] } of useConfigStore.getState().config.channels) try {
        const key = credential(group.id);
        if (key) await importYurenKey(key, { platform: platformOf(group.models), background: true }, undefined, id);
    } catch { /* Updating by hand reports the reason. */ }
}

// An empty name goes back to the default one.
export function renameYurenKey(id: string, value: string) {
    return changeChannels(async (saved) => {
        const channel = saved.find((item) => item.id === id);
        if (!channel) throw new ImportError("expired");
        const group = channel.groups[0];
        const key = credential(group.id);
        const text = value.trim();
        const name = text && !(key && text.includes(key)) ? text : defaultName(group.models, saved.filter((item) => item !== channel));
        const metadata = await channels.save(saved.map((item) => item === channel ? { ...channel, groups: [{ ...group, name }] } : item));
        useConfigStore.setState(({ config }) => ({ config: withChannels(config, metadata) }));
    });
}

export function removeYurenKey(id: string) {
    return changeChannels(async (saved) => {
        const channel = saved.find((item) => item.id === id);
        if (!channel) throw new ImportError("expired");
        const groupId = channel.groups[0].id;
        const next = saved.filter((item) => item.id !== id);
        const known = await imageScores();
        await commit(saved, next, groupId, null, (config) => !config.imageModel.startsWith(groupId + "::") ? config.imageModel
            : next.length ? chooseModel(config, next[0].groups[0], known) : "");
    });
}
