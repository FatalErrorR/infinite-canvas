import type { ChannelModel, ModelGroup } from "@infinite-canvas/shared/channels";
import type { ImageModelRequest } from "@infinite-canvas/shared/model-execution";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";

export const YUREN_ORIGIN = "https://yurenapi.cn";
export type ImagePlatform = "openai" | "grok" | "gemini";
export type ImageEndpoint = "v1" | "v1beta";

export function imageEndpoint(group: ModelGroup, model: string): ImageEndpoint {
    return group.v1betaModels?.includes(model) ? "v1beta" : "v1";
}

export const importErrors = {
    invalid: "请输入有效的 YurenAPI Key。",
    unauthorized: "API Key 无效或已撤销（401），请检查后重试。",
    forbidden: "这把 Key 没有访问权限（403），请检查分组或订阅。",
    limited: "请求过于频繁或额度不足（429），请稍后重试。",
    empty: "没有可用的生图模型，请确认这把 Key 绑定了生图分组。",
    timeout: "获取模型超时，请检查网络后重试。",
    network: "无法连接 YurenAPI，请检查网络后重试。",
    service: "模型服务返回异常，请稍后重试。",
    storage: "浏览器无法保存配置，请允许网站存储或释放空间后重试。",
    expired: "连接已结束。可返回 YurenAPI 重新导入，或在这里手动粘贴。",
} as const;

export class ImportError extends Error {
    constructor(public code: keyof typeof importErrors) {
        super(importErrors[code]);
    }
}

// The gateway's Images endpoints accept gpt-image-* and grok-imagine-image*, so a
// numbered release is usable as soon as it is listed. Grok also has unnumbered IDs.
const knownGrok = new Set(["grok-imagine", "grok-imagine-edit", "grok-imagine-image", "grok-imagine-image-quality"]);
const families = ["openai-image", "grok-image", "gemini-image"];

function record(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// public/models/image-models.json has one row per model with its score.
export function parseImageScores(data: unknown): Map<string, number> {
    const valid = Array.isArray(data) && data.every((row) => record(row) && typeof row.id === "string" && typeof row.quality === "number");
    return new Map(valid ? data.map((row) => [row.id, row.quality]) : []);
}

// GPT, Grok, then Gemini (Banana); within each the higher version, then the higher score. A numbered model without
// a score is new and goes first within its version; the edit-only model is always last.
export function sortImages(models: ChannelModel[], scores: Map<string, number>): ChannelModel[] {
    return models.map((model) => {
        const id = model.name.toLowerCase();
        const version = /(?:image|gemini|banana)-(\d+(?:\.\d+)*)/.exec(id)?.[1];
        return {
            model,
            family: families.indexOf(model.scriptId ?? ""),
            version: version ?? (id === "grok-imagine-edit" ? "" : "0"),
            score: scores.get(id) ?? (version ? Number.MAX_SAFE_INTEGER : 0),
        };
    }).sort((a, b) => a.family - b.family || b.version.localeCompare(a.version, "en", { numeric: true }) || b.score - a.score)
        .map(({ model }) => model);
}

// A key can list several providers and aliases. Only use the family for ordering
// and provider-specific options. The user chooses the endpoint independently.
export function imageCatalog(data: unknown, scores = new Map<string, number>()): ChannelModel[] {
    if (!Array.isArray(data)) throw new ImportError("service");
    const models = new Map<string, ChannelModel>();
    for (const row of data) {
        if (!record(row) || typeof row.id !== "string") continue;
        const name = row.id.trim();
        const id = name.toLowerCase();
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || /(?:^|[._-])(video|vision|text|audio)(?:$|[._-])/.test(id)) continue;
        const caps = record(row.capabilities) ? row.capabilities : row;
        const outputs = caps.output_modalities;
        const imageOutput = Array.isArray(outputs) && outputs.includes("image") && !outputs.includes("video");
        if ((outputs !== undefined && !imageOutput) || caps.image_generation === false) continue;
        const grok = knownGrok.has(id) || id.startsWith("grok-imagine-image-");
        const banana = /^gemini-\d.*-image|(?:^|[-_.])(?:nano)?banana(?:[-_.]|\d|$)/.test(id);
        if (!imageOutput && caps.image_generation !== true && !scores.has(id) && !banana && !knownGrok.has(id)
            && !/^(?:gpt|grok-imagine)-image-\d/.test(id)) continue;
        const provider = grok ? "grok" : banana ? "gemini" : "openai";
        if (!models.has(id)) models.set(id, { name, capability: "image", scriptId: provider + "-image" });
    }
    return [...models.values()];
}

export function validKey(value: unknown): value is string {
    return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

// Do not accept an absolute URL, proxy, endpoint override, cookies or redirects.
type ImagePath = "v1/images/edits" | "v1/images/generations";
function request(path: "v1/models" | ImagePath | `${ImagePath}/async` | `v1/images/tasks/${string}` | `v1beta/models/${string}:generateContent`, key: string, signal: AbortSignal | undefined,
    body?: FormData | string, method = body ? "POST" : "GET") {
    return fetch(YUREN_ORIGIN + "/" + path, {
        method,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: {
            Authorization: "Bearer " + key,
            ...(typeof body === "string" && { "Content-Type": "application/json" }),
        },
        signal,
        body,
    });
}

export async function listYurenImages(key: string, signal?: AbortSignal, scores?: Map<string, number>) {
    if (!validKey(key)) throw new ImportError("invalid");
    const timeout = AbortSignal.timeout(20_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
        const response = await request("v1/models", key, deadline);
        if (response.status === 401) throw new ImportError("unauthorized");
        if (response.status === 403) throw new ImportError("forbidden");
        if (response.status === 429) throw new ImportError("limited");
        if (!response.ok) throw new ImportError("service");
        const body: unknown = await response.json();
        if (!record(body) || body.error || (body.code !== undefined && body.code !== 0)) throw new ImportError("service");
        const models = imageCatalog(body.data, scores).filter(({ name }) => !name.includes(key));
        if (!models.length) throw new ImportError("empty");
        return models;
    } catch (error) {
        if (signal?.aborted) throw new ImportError("expired");
        if (timeout.aborted) throw new ImportError("timeout");
        if (error instanceof ImportError) throw error;
        throw new ImportError(error instanceof SyntaxError ? "service" : "network");
    }
}

export type ImageInput = Pick<ImageModelRequest, "prompt" | "options"> & { model: string; images: Blob[]; endpoint?: ImageEndpoint };

function openAIBody({ model, prompt, images, options }: ImageInput, asData = false) {
    const fields: Record<string, string | number> = {
        model,
        prompt,
        n: options.count,
        size: options.size || options.resolution || "auto",
        output_format: "png",
    };
    if (options.quality && options.quality !== "auto") fields.quality = options.quality;
    if (options.background === "transparent") fields.background = options.background;
    // Some upstreams answer with a link unless asked for data, others reject the question.
    if (asData) fields.response_format = "b64_json";
    if (!images.length) return JSON.stringify(fields);
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, String(value));
    for (const image of images) {
        const extension = image.type === "image/jpeg" ? "jpg" : image.type === "image/webp" ? "webp" : "png";
        data.append(images.length === 1 ? "image" : "image[]", image, "ref." + extension);
    }
    return data;
}

async function grokBody({ model, prompt, images, options }: ImageInput, toDataUrl: (blob: Blob) => Promise<string>) {
    const references = await Promise.all(images.map(async (image) => ({ type: "image_url", url: await toDataUrl(image) })));
    const quality = options.quality;
    if (quality && quality !== "auto" && (model === "grok-imagine-image-2.0" ? quality !== "medium" : !["low", "medium"].includes(quality))) {
        throw new ModelExecutionError("MODEL_FAILED", "该 Grok 模型不支持所选画质，请将画质改为自动。");
    }
    return JSON.stringify({
        model,
        prompt,
        n: options.count,
        response_format: "b64_json",
        aspect_ratio: options.ratio,
        resolution: options.resolution?.toLowerCase(),
        quality: quality === "auto" ? undefined : quality,
        image: references.length === 1 ? references[0] : undefined,
        images: references.length > 1 ? references : undefined,
    });
}

const geminiRatios = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];

async function geminiBody({ model, prompt, images, options }: ImageInput, toDataUrl: (blob: Blob) => Promise<string>) {
    // Gemini 2.5 always draws 1K and rejects a size. For the others the gateway bills a
    // request without a size as 2K although Gemini draws 1K, so state it.
    const sizes = model.startsWith("gemini-2.5-") ? ["1K"] : ["1K", "2K", "4K"];
    const size = options.resolution ?? "1K";
    if (!sizes.includes(size)) throw new ModelExecutionError("MODEL_FAILED", "该模型的 Gemini 原生端点不支持所选分辨率，请改为 " + sizes.join("、") + " 或自动。");
    if (options.ratio && !geminiRatios.includes(options.ratio)) {
        throw new ModelExecutionError("MODEL_FAILED", "Gemini 原生端点不支持所选宽高比或自定义尺寸，请改为 1:1、3:4、9:16、16:9 等比例。");
    }
    const references = await Promise.all(images.map(async (image) => {
        const [header, data] = (await toDataUrl(image)).split(",");
        return { inlineData: { mimeType: header.slice(5, -7), data } };
    }));
    return JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }, ...references] }],
        generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
            imageConfig: {
                aspectRatio: options.ratio,
                imageSize: sizes.length > 1 ? size : undefined,
            },
        },
    });
}

// Brings the answer into the shape of the Images endpoints. Drafts are marked as thoughts.
function geminiImages({ candidates }: Record<string, unknown>) {
    const parts = (Array.isArray(candidates) ? candidates : [])
        .flatMap((item) => record(item) && record(item.content) && Array.isArray(item.content.parts) ? item.content.parts : []);
    const images = parts.flatMap((part) => record(part) && !part.thought && record(part.inlineData) ? [{ b64_json: part.inlineData.data }] : []);
    if (!images.length) throw new ModelExecutionError("MODEL_FAILED", "Gemini 原生端点没有返回图片，提示词可能被安全策略拦截，请调整后重试。");
    return images;
}

function assertAccepted(status: number) {
    if (status === 401) throw new ModelExecutionError("MODEL_INVALID_KEY");
    if (status === 403) throw new ModelExecutionError("MODEL_AUTH");
    if (status === 429) throw new ModelExecutionError("MODEL_LIMITED");
    if (status < 200 || status > 299) throw new ModelExecutionError("MODEL_FAILED", "生图请求失败（HTTP " + status + "），请检查分组、参数和额度。");
}

function imageUrls(data: unknown, key: string) {
    if (!Array.isArray(data)) throw new ModelExecutionError("MODEL_RESULT_MISSING");
    const urls: string[] = [];
    for (const item of data) {
        if (!record(item)) continue;
        if (typeof item.b64_json === "string" && item.b64_json && !item.b64_json.includes(key)) {
            const mime = item.b64_json.startsWith("/9j/") ? "jpeg" : item.b64_json.startsWith("UklGR") ? "webp" : "png";
            urls.push("data:image/" + mime + ";base64," + item.b64_json);
        } else if (typeof item.url === "string" && !item.url.includes(key)
            && (item.url.startsWith("https://") || /^data:image\/(png|webp|jpeg);base64,/i.test(item.url))) {
            urls.push(item.url);
        }
    }
    if (!urls.length) throw new ModelExecutionError("MODEL_RESULT_MISSING");
    return urls;
}

// This Web edition uses static, reviewed request builders. No dynamic script
// (including a saved override of a built-in ID) is ever given the credential.
// asData asks GPT upstreams for the picture itself, and does without if that is rejected.
export async function generateYurenImages(platform: ImagePlatform, key: string, input: ImageInput,
    toDataUrl: (blob: Blob) => Promise<string>, signal?: AbortSignal, asData = false) {
    const gemini = input.endpoint === "v1beta";
    const body = gemini ? await geminiBody(input, toDataUrl) : platform === "grok" ? await grokBody(input, toDataUrl) : openAIBody(input, asData);
    const path = gemini ? `v1beta/models/${encodeURIComponent(input.model)}:generateContent` as const : input.images.length ? "v1/images/edits" : "v1/images/generations";
    const timeout = platform === "grok" && !gemini ? undefined : AbortSignal.timeout(600_000);
    const deadline = timeout && signal ? AbortSignal.any([signal, timeout]) : (timeout ?? signal);
    try {
        let response = await request(path, key, deadline, body);
        if (response.status === 400 && !gemini && asData && platform === "openai" && (await response.text()).includes("response_format")) {
            response = await request(path, key, deadline, openAIBody(input));
        }
        if ([400, 404, 405].includes(response.status)) {
            const endpoint = gemini ? "Gemini /v1beta" : "OpenAI /v1";
            throw new ModelExecutionError("MODEL_FAILED", endpoint + " 生图请求失败（HTTP " + response.status + "）。请检查参数，或在「设置 → 生图渠道 → 模型端点」核对这把密钥支持的端点。");
        }
        assertAccepted(response.status);
        const result: unknown = await response.json();
        if (!record(result) || result.error || (result.code !== undefined && result.code !== 0)) throw new ModelExecutionError("MODEL_RESULT_MISSING");
        return imageUrls(gemini ? geminiImages(result) : result.data, key);
    } catch (error) {
        signal?.throwIfAborted();
        if (timeout?.aborted) throw new ModelExecutionError("MODEL_TIMEOUT");
        if (error instanceof ModelExecutionError) throw error;
        throw new ModelExecutionError(error instanceof SyntaxError ? "MODEL_RESULT_MISSING" : "MODEL_NETWORK");
    }
}

// Leaves the drawing to the gateway and returns the number to ask for it with, or null if the
// gateway did not take it. Never sent twice: a lost answer may already have been charged.
export async function submitYurenTask(platform: "openai" | "grok", key: string, input: ImageInput,
    toDataUrl: (blob: Blob) => Promise<string>, signal?: AbortSignal): Promise<string | null> {
    const body = platform === "grok" ? await grokBody(input, toDataUrl) : openAIBody(input, true);
    const timeout = AbortSignal.timeout(600_000);
    try {
        const response = await request(input.images.length ? "v1/images/edits/async" : "v1/images/generations/async", key, signal ? AbortSignal.any([signal, timeout]) : timeout, body);
        if (response.ok) {
            const task: unknown = await response.json();
            if (record(task) && typeof task.id === "string" && /^[\w-]+$/.test(task.id)) return task.id;
        } else if (response.status < 500 || response.status === 501 || response.status === 503) return null;
    } catch { signal?.throwIfAborted(); }
    throw new ModelExecutionError("MODEL_NETWORK", "提交时网络中断，无法确认是否已开始生成。请先到 YurenAPI 用量记录查看，再决定是否重试。");
}

/**
 * failed: rejected by the upstream. unknown: the upstream was busy or broke off. Neither is ever
 * charged. unsaved: drawn, but the gateway fails to store it, and gives up after half an hour.
 */
export type YurenTask = { state: "queued" | "running" | "failed" | "unknown" | "unsaved" } | { state: "succeeded"; urls: string[] };

// MODEL_UNAVAILABLE means the question failed, not the picture: ask again.
export async function readYurenTask(id: string, key: string, signal?: AbortSignal): Promise<YurenTask> {
    const late = new AbortController();
    let timer = setTimeout(() => late.abort(), 20_000);
    let task: unknown;
    try {
        const response = await request(`v1/images/tasks/${encodeURIComponent(id)}`, key, signal ? AbortSignal.any([signal, late.signal]) : late.signal);
        // The answer may contain the finished picture and take a while on a slow line.
        clearTimeout(timer);
        timer = setTimeout(() => late.abort(), 600_000);
        if (response.status === 404) throw new ModelExecutionError("MODEL_TASK_MISSING", "网关已找不到这个生图任务，请到 YurenAPI 用量记录查看后再决定是否重试。");
        if (response.status === 401 || response.status === 403) assertAccepted(response.status);
        if (!response.ok) throw new ModelExecutionError("MODEL_UNAVAILABLE");
        task = await response.json();
    } catch (error) {
        signal?.throwIfAborted();
        throw error instanceof ModelExecutionError ? error : new ModelExecutionError("MODEL_UNAVAILABLE");
    } finally { clearTimeout(timer); }
    if (!record(task) || typeof task.status !== "string") throw new ModelExecutionError("MODEL_UNAVAILABLE");
    if (task.status === "succeeded") {
        if (task.result_unavailable) throw new ModelExecutionError("MODEL_UNAVAILABLE");
        if (!record(task.result)) throw new ModelExecutionError("MODEL_RESULT_MISSING", "图片已超过网关的保留时间，无法取回。");
        // A link leads to the gateway's private storage, which does not answer other sites. This site passes it on.
        return { state: "succeeded", urls: imageUrls(task.result.data, key).map((url) => url.replace(/^https:\/\/[^/]+/, "/task-images")) };
    }
    if (task.status === "cancelled" || task.status === "expired") throw new ModelExecutionError("MODEL_FAILED", "这个生图任务已取消或过期，没有扣费，可以重新生成。");
    const error = record(task.last_error) ? task.last_error : {};
    if (task.status === "failed" && /moderation|policy|safety|违反|防护限制/i.test(error.type + " " + error.message)) {
        throw new ModelExecutionError("MODEL_FAILED", "提示词或参考图可能违反内容政策，没有生成图片，也没有扣费。请修改后重试。");
    }
    if (task.status === "failed" || task.status === "unknown" || task.status === "queued") return { state: task.status };
    return { state: error.type === "artifact_storage_pending" ? "unsaved" : "running" };
}

/** Only a task that has not started can be cancelled. */
export async function cancelYurenTask(id: string, key: string) {
    return (await request(`v1/images/tasks/${encodeURIComponent(id)}`, key, AbortSignal.timeout(20_000), undefined, "DELETE")).ok;
}
