import type { ChannelModel } from "@infinite-canvas/shared/channels";
import type { ImageModelRequest } from "@infinite-canvas/shared/model-execution";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";

export const YUREN_ORIGIN = "https://yurenapi.cn";
export type ImagePlatform = "openai" | "grok";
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

function record(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// public/models/image-models.json has one row per model with its score.
export function parseImageScores(data: unknown): Map<string, number> {
    const valid = Array.isArray(data) && data.every((row) => record(row) && typeof row.id === "string" && typeof row.quality === "number");
    return new Map(valid ? data.map((row) => [row.id, row.quality]) : []);
}

// GPT before Grok, then the higher version, then the higher score. A numbered model without
// a score is new and goes first within its version; the edit-only model is always last.
export function sortImages(models: ChannelModel[], scores: Map<string, number>): ChannelModel[] {
    return models.map((model) => {
        const id = model.name.toLowerCase();
        const version = /image-(\d+(?:\.\d+)*)/.exec(id)?.[1];
        return {
            model,
            family: id.split("-")[0],
            version: version ?? (id === "grok-imagine-edit" ? "" : "0"),
            score: scores.get(id) ?? (version ? Number.MAX_SAFE_INTEGER : 0),
        };
    }).sort((a, b) => a.family.localeCompare(b.family) || b.version.localeCompare(a.version, "en", { numeric: true }) || b.score - a.score)
        .map(({ model }) => model);
}

export function imageCatalog(data: unknown, platform?: ImagePlatform, scores = new Map<string, number>()): ChannelModel[] {
    if (!Array.isArray(data)) throw new ImportError("service");
    const models = new Map<string, ChannelModel>();
    for (const row of data) {
        if (!record(row) || typeof row.id !== "string") continue;
        const name = row.id.trim();
        const id = name.toLowerCase();
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || /(?:^|[._-])(video|vision|text|audio)(?:$|[._-])/.test(id)) continue;
        const provider = id.startsWith("gpt-image-") ? "openai"
            : knownGrok.has(id) || id.startsWith("grok-imagine-image-") ? "grok" : null;
        if (!provider || (platform && provider !== platform)) continue;
        const owner = row.owned_by;
        if (owner && owner !== "custom" && owner !== provider && !(provider === "grok" && owner === "xai")) continue;
        const caps = record(row.capabilities) ? row.capabilities : row;
        const outputs = caps.output_modalities;
        const imageOutput = Array.isArray(outputs) && outputs.includes("image") && !outputs.includes("video");
        if ((outputs !== undefined && !imageOutput) || caps.image_generation === false) continue;
        if (!/image-\d/.test(id) && !knownGrok.has(id) && !scores.has(id) && !imageOutput && caps.image_generation !== true) continue;
        if (!models.has(id)) models.set(id, { name, capability: "image", scriptId: provider + "-image" });
    }
    return [...models.values()];
}

export function validKey(value: unknown): value is string {
    return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

// Do not accept an absolute URL, proxy, endpoint override, cookies or redirects.
function request(path: "models" | "images/edits" | "images/generations", key: string, signal: AbortSignal | undefined, body?: FormData | string) {
    return fetch(YUREN_ORIGIN + "/v1/" + path, {
        method: body ? "POST" : "GET",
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

export async function listYurenImages(key: string, platform?: ImagePlatform, signal?: AbortSignal, scores?: Map<string, number>) {
    if (!validKey(key)) throw new ImportError("invalid");
    const timeout = AbortSignal.timeout(20_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
        const response = await request("models", key, deadline);
        if (response.status === 401) throw new ImportError("unauthorized");
        if (response.status === 403) throw new ImportError("forbidden");
        if (response.status === 429) throw new ImportError("limited");
        if (!response.ok) throw new ImportError("service");
        const body: unknown = await response.json();
        if (!record(body) || body.error || (body.code !== undefined && body.code !== 0)) throw new ImportError("service");
        const models = imageCatalog(body.data, platform, scores).filter(({ name }) => !name.includes(key));
        if (!models.length) throw new ImportError("empty");
        return models;
    } catch (error) {
        if (signal?.aborted) throw new ImportError("expired");
        if (timeout.aborted) throw new ImportError("timeout");
        if (error instanceof ImportError) throw error;
        throw new ImportError(error instanceof SyntaxError ? "service" : "network");
    }
}

type ImageInput = Pick<ImageModelRequest, "prompt" | "options"> & { model: string; images: Blob[] };

function openAIBody({ model, prompt, images, options }: ImageInput) {
    const fields: Record<string, string | number> = {
        model,
        prompt,
        n: options.count,
        size: options.size || options.resolution || "auto",
        output_format: "png",
    };
    if (options.quality && options.quality !== "auto") fields.quality = options.quality;
    if (options.background === "transparent") fields.background = options.background;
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

// This Web edition uses static, reviewed request builders. No dynamic script
// (including a saved override of a built-in ID) is ever given the credential.
export async function generateYurenImages(platform: ImagePlatform, key: string, input: ImageInput,
    toDataUrl: (blob: Blob) => Promise<string>, signal?: AbortSignal) {
    const body = platform === "grok" ? await grokBody(input, toDataUrl) : openAIBody(input);
    const timeout = platform === "openai" ? AbortSignal.timeout(600_000) : undefined;
    const deadline = timeout && signal ? AbortSignal.any([signal, timeout]) : (timeout ?? signal);
    try {
        const response = await request(input.images.length ? "images/edits" : "images/generations", key, deadline, body);
        if (response.status === 401) throw new ModelExecutionError("MODEL_INVALID_KEY");
        if (response.status === 403) throw new ModelExecutionError("MODEL_AUTH");
        if (response.status === 429) throw new ModelExecutionError("MODEL_LIMITED");
        if (!response.ok) throw new ModelExecutionError("MODEL_FAILED", "生图请求失败（HTTP " + response.status + "），请检查分组、参数和额度。");
        const result: unknown = await response.json();
        if (!record(result) || result.error || (result.code !== undefined && result.code !== 0) || !Array.isArray(result.data)) throw new ModelExecutionError("MODEL_RESULT_MISSING");
        const urls: string[] = [];
        for (const item of result.data) {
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
    } catch (error) {
        signal?.throwIfAborted();
        if (timeout?.aborted) throw new ModelExecutionError("MODEL_TIMEOUT");
        if (error instanceof ModelExecutionError) throw error;
        throw new ModelExecutionError(error instanceof SyntaxError ? "MODEL_RESULT_MISSING" : "MODEL_NETWORK");
    }
}
