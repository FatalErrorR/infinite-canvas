import localforage from "localforage";
import { cancelYurenTask, generateYurenImages, readYurenTask, submitYurenTask, type ImageInput, type ImagePlatform } from "@infinite-canvas/model-runtime/yuren-images";
import { assertModelTaskTarget, modelAssetUrl, ModelExecutionError, type ModelAsset, type ModelTask } from "@infinite-canvas/shared/model-http";
import { credential } from "@workbench/services/channels/browser";
import { blobToDataUrl, fetchImageBlob, saveImageBlob } from "@workbench/services/image-storage";
import { appDatabase } from "@workbench/utils/indexed-db";
import { subscribeModelTaskChanges } from "./task-events";
import type { ModelAdapter, ModelRequestOptions } from "./types";

// A picture takes minutes, and a connection that is silent for that long may be cut without
// notice. So the gateway draws it as a task and this page only asks for the result: it can lose
// the network, be left or be reloaded, and still pick the picture up.
type ImageTask = ModelTask & { groupId: string; remoteId?: string };

const POLL_MS = 3_000;
const LIMIT_MS = 600_000;
const UNSAVED_MS = 60_000;
const KEEP_MS = 7 * 24 * 3_600_000;
const receipts = localforage.createInstance({ name: appDatabase, storeName: "image_tasks", driver: localforage.INDEXEDDB });
const jobs = new Map<string, { done: Promise<ImageTask>; controller: AbortController }>();
// Groups whose pictures the gateway drew but could not store. They are drawn directly from then on.
const unsaved = new Set<string>();
const lost = new ModelExecutionError("MODEL_TASK_INTERRUPTED", "页面已离开或重新打开，无法确认这张图片的结果。请先到 YurenAPI 用量记录查看，再决定是否重新生成。");

// A finished picture waits in the gateway's private storage, and this site's server has to pass it
// on. A site that is not set up for that (see deploy/yuren/README.md) draws directly instead.
let forwarded: Promise<boolean> | undefined;
function canUseTasks() {
    forwarded ??= fetch("/task-images/", { method: "HEAD", cache: "no-store" }).then(({ status }) => status === 204, () => false);
    return forwarded;
}

// Safari fails the requests of a page as soon as it starts to be left. That says nothing about
// the picture, so wait before recording it: a page that is really gone never gets there.
let leaving: Promise<void> | undefined;
for (const event of ["beforeunload", "pagehide"]) window.addEventListener(event, () => {
    const wait = new Promise<void>((resolve) => { setTimeout(resolve, POLL_MS); });
    leaving = wait;
    void wait.then(() => { if (leaving === wait) leaving = undefined; });
});

async function save(task: ImageTask, patch: Partial<ImageTask>): Promise<ImageTask> {
    const next = { ...task, ...patch, revision: String(Number(task.revision) + 1), updatedAt: Date.now() };
    await receipts.setItem(task.taskId, next);
    return next;
}

function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return work;
    signal.throwIfAborted();
    const { promise, reject } = Promise.withResolvers<never>();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    return Promise.race([work, promise]).finally(() => signal.removeEventListener("abort", abort));
}

// Returning to the tab or to the network asks again at once.
function pause(signal: AbortSignal) {
    const { promise, resolve } = Promise.withResolvers<void>();
    const timer = setTimeout(resolve, POLL_MS);
    const unsubscribe = subscribeModelTaskChanges(() => resolve());
    return untilAborted(promise, signal).finally(() => { clearTimeout(timer); unsubscribe(); });
}

/** Waits for the pictures, or for the reason why there will be none. */
async function poll({ remoteId, groupId, createdAt }: ImageTask, signal: AbortSignal): Promise<Blob[] | "failed" | "unknown" | "unsaved"> {
    let answered = Date.now();
    let unsavedSince = 0;
    for (;;) {
        const key = credential(groupId);
        if (!key) throw new ModelExecutionError("MODEL_INVALID_KEY");
        try {
            const task = await readYurenTask(remoteId!, key, signal);
            if (task.state === "failed" || task.state === "unknown") return task.state;
            if (task.state === "succeeded") return await Promise.all(task.urls.map((url) => fetchImageBlob(url, { signal })));
            answered = Date.now();
            if (task.state !== "unsaved") unsavedSince = 0;
            else if (Date.now() - (unsavedSince ||= Date.now()) > UNSAVED_MS) {
                unsaved.add(groupId);
                return task.state;
            }
            // Only a task that has not started can be cancelled, and it is never charged.
            if (task.state === "queued" && Date.now() - createdAt > LIMIT_MS && await cancelYurenTask(remoteId!, key)) {
                throw new ModelExecutionError("MODEL_TIMEOUT", "排队超过 10 分钟，已自动取消，不会扣费。请稍后重试。");
            }
        } catch (error) {
            signal.throwIfAborted();
            // Not reaching the gateway or the picture says nothing about the task: ask again.
            if (error instanceof ModelExecutionError && error.code !== "MODEL_UNAVAILABLE") throw error;
            if (Date.now() - answered > LIMIT_MS) throw new ModelExecutionError("MODEL_UNAVAILABLE", "暂时无法取回生图结果，请检查网络。重新打开页面会继续取回，不会重复生成。");
        }
        await pause(signal);
    }
}

async function saveImage(picture: Blob | string): Promise<ModelAsset> {
    let blob: Blob;
    try { blob = typeof picture === "string" ? await fetchImageBlob(picture) : picture; }
    catch (error) {
        // Some upstreams answer with a link that only an image element may load. Keep the link then.
        if (typeof picture !== "string" || !picture.startsWith("https://")) throw error;
        return { collection: "images", key: picture, mimeType: "" };
    }
    return { collection: "images", key: await saveImageBlob(blob), mimeType: blob.type };
}

function start(task: ImageTask, draw: (signal: AbortSignal) => Promise<(Blob | string)[]>) {
    const controller = new AbortController();
    const done = (async () => {
        try {
            const pictures = await draw(controller.signal);
            // Another tab may be waiting for the same task. The first one saves the picture for both.
            return await navigator.locks.request("yuren-image-" + task.taskId, async () => {
                const current = (await receipts.getItem<ImageTask>(task.taskId)) ?? task;
                if (current.status === "completed") return current;
                const result = await Promise.all(pictures.map(saveImage)).catch(() => {
                    // A task still has the picture, so opening the page again can fetch it.
                    throw current.remoteId ? new ModelExecutionError("MODEL_UNAVAILABLE", "图片已生成，但浏览器暂时无法保存。请释放空间后重新打开页面，会自动取回。")
                        : new ModelExecutionError("MODEL_FAILED", "图片已生成，但浏览器无法保存。请释放空间后重新生成。");
                });
                return save(current, { status: "completed", result });
            });
        } catch (error) {
            const cut = leaving;
            await cut;
            const { code, message } = cut ? lost : error instanceof ModelExecutionError ? error : new ModelExecutionError("MODEL_FAILED");
            const current = (await receipts.getItem<ImageTask>(task.taskId)) ?? task;
            if (code === "MODEL_UNAVAILABLE" && current.remoteId) throw error;
            return save(current, { status: code === "MODEL_TASK_CANCELLED" ? "cancelled" : "failed", code, message });
        }
    })().finally(() => jobs.delete(task.taskId));
    done.catch(() => {});
    const job = { done, controller };
    jobs.set(task.taskId, job);
    return job;
}

async function read(taskId: string): Promise<ImageTask> {
    const task = await receipts.getItem<ImageTask>(taskId);
    if (!task) throw new ModelExecutionError("MODEL_TASK_MISSING", "没有找到这次生成的提交记录，请重新生成。");
    return task;
}

async function follow(taskId: string): Promise<{ done: Promise<ImageTask>; controller?: AbortController }> {
    const running = jobs.get(taskId);
    if (running) return running;
    const task = await read(taskId);
    if (jobs.has(taskId) || task.status !== "running") return jobs.get(taskId) ?? { done: Promise.resolve(task) };
    if (task.remoteId) return start(task, async (signal) => {
        const pictures = await poll(task, signal);
        if (Array.isArray(pictures)) return pictures;
        throw new ModelExecutionError("MODEL_FAILED", "这张图片没有生成成功。请到 YurenAPI 用量记录确认没有扣费后重新生成。");
    });
    // The page that sent this request is gone, and nothing says how it ended.
    return { done: save(task, { status: "interrupted", code: lost.code, message: lost.message }) };
}

export const imageTasks: NonNullable<ModelAdapter["tasks"]> = {
    read,
    async wait(taskId, { signal, target, onTerminalFailure } = {}) {
        const task = await untilAborted((async () => (await follow(taskId)).done)(), signal);
        assertModelTaskTarget(task, taskId, target);
        if (task.status === "completed") return task;
        onTerminalFailure?.(task);
        throw new ModelExecutionError(task.code!, task.message);
    },
    async cancel(taskId, target) {
        const { done, controller } = await follow(taskId);
        const task = await read(taskId);
        assertModelTaskTarget(task, taskId, target);
        const key = credential(task.groupId);
        if (task.status === "running" && task.remoteId && key) await cancelYurenTask(task.remoteId, key).catch(() => false);
        controller?.abort(new ModelExecutionError("MODEL_TASK_CANCELLED"));
        return done;
    },
};

export async function drawAsTask(platform: ImagePlatform, key: string, groupId: string, input: ImageInput, { taskId, target, signal, beforeSubmit, onTaskSubmission, onTerminal }: ModelRequestOptions & { taskId: string }) {
    await beforeSubmit?.();
    signal?.throwIfAborted();
    const now = Date.now();
    const task: ImageTask = { taskId, target, action: "image", status: "running", revision: "0", createdAt: now, updatedAt: now, model: input.model, groupId };
    try { await receipts.setItem(taskId, task); }
    catch {
        onTerminal?.();
        throw new ModelExecutionError("MODEL_FAILED", "浏览器无法保存生成记录，尚未请求生成。请释放空间后重试。");
    }
    const submitted = Promise.withResolvers<ModelTask>();
    submitted.promise.catch(() => {});
    const { done } = start(task, async (stop) => {
        // The gateway offers tasks only for GPT and Grok on the Images API.
        const remoteId = input.endpoint !== "v1beta" && platform !== "gemini" && (platform === "grok" || /^gpt-image-/i.test(input.model))
            && !unsaved.has(groupId) && await canUseTasks()
            ? await submitYurenTask(platform, key, input, blobToDataUrl, stop) : null;
        const accepted = remoteId ? await save(task, { remoteId }).catch(() => ({ ...task, remoteId })) : task;
        submitted.resolve(accepted);
        if (!remoteId) return generateYurenImages(platform, key, input, blobToDataUrl, stop);
        const pictures = await poll(accepted, stop);
        if (Array.isArray(pictures)) return pictures;
        // A task gives up after one upstream account, while a direct request tries the others. If the
        // task was rejected, asking for data may be the reason.
        await save(accepted, { remoteId: undefined }).catch(() => {});
        return generateYurenImages(platform, key, input, blobToDataUrl, stop, pictures !== "failed");
    });
    void done.then(submitted.resolve, submitted.reject);
    onTaskSubmission?.(submitted.promise);
    const result = await imageTasks.wait(taskId, { signal, target, onTerminalFailure: () => onTerminal?.() });
    return (result.result as ModelAsset[]).map(modelAssetUrl);
}

/** 网关只保留 7 天内的任务，更早的提交记录没有用处。 */
export async function forgetOldImageTasks() {
    const old: string[] = [];
    await receipts.iterate<ImageTask, void>((task, id) => { if (Date.now() - task.createdAt > KEEP_MS) old.push(id); });
    await Promise.all(old.map((id) => receipts.removeItem(id)));
}
