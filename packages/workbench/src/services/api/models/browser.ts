import { generateYurenImages, imageEndpoint, YUREN_ORIGIN, type ImagePlatform } from "@infinite-canvas/model-runtime/yuren-images";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { computeMediaSize } from "@workbench/lib/media-size";
import { credential } from "@workbench/services/channels/browser";
import { blobToDataUrl, readImageBlob } from "@workbench/services/image-storage";
import { findModelGroup, useConfigStore } from "@workbench/stores/use-config-store";
import { observeModels } from "./observe";
import { drawAsTask, forgetOldImageTasks, imageTasks } from "./yuren-tasks";
import type { ModelAdapter } from "./types";

async function unavailable(): Promise<never> {
    throw new ModelExecutionError("MODEL_CONFIG_MISSING", "此站仅支持 YurenAPI 生图渠道，请选择图片创作。");
}

export function createBrowserModels(): ModelAdapter {
    void forgetOldImageTasks().catch(() => {});
    return observeModels({
        tasks: imageTasks,
        async generateImages({ call, images, options, prompt }, request = {}) {
            const { signal, taskId } = request;
            const target = findModelGroup(useConfigStore.getState().config.channels, call.groupId);
            const model = target?.group.models.find((item) => item.name === call.model);
            if (!target || target.channel.baseUrl !== YUREN_ORIGIN || call.baseUrl !== YUREN_ORIGIN
                || model?.capability !== "image" || call.scriptId !== model.scriptId
                || !["openai-image", "grok-image", "gemini-image"].includes(call.scriptId)) return unavailable();

            const references = await Promise.all(images.map((media) => readImageBlob(media.storageKey, media.url, { signal })));
            signal?.throwIfAborted();
            const key = credential(target.group.id);
            if (!key) throw new ModelExecutionError("MODEL_INVALID_KEY");
            const size = options.size || (options.ratio ? computeMediaSize(options.resolution || "1k", options.ratio) : undefined);
            const platform = call.scriptId.replace("-image", "") as ImagePlatform;
            const input = { model: model.name, endpoint: imageEndpoint(target.group, model.name), prompt, images: references, options: { ...options, size } };
            return taskId ? drawAsTask(platform, key, target.group.id, input, { ...request, taskId }) : generateYurenImages(platform, key, input, blobToDataUrl, signal);
        },
        fetchText: unavailable,
        generateText: unavailable,
        generateAudio: unavailable,
        createVideoTask: unavailable,
        queryVideoTask: unavailable,
    });
}
