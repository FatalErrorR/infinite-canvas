import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { cancelYurenTask, generateYurenImages, imageCatalog, imageEndpoint, ImportError, listYurenImages, parseImageScores, readYurenTask, sortImages, submitYurenTask } from "@infinite-canvas/model-runtime/yuren-images";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";

const key = randomUUID();
const ref = new Blob(["test"], { type: "image/png" });
const dataUrl = async () => "data:image/png;base64,dGVzdA==";
const input = { model: "gpt-image-2", images: [] as Blob[], prompt: "测试", options: { count: 1, size: "1024x1024" } };
const grok = { ...input, model: "grok-imagine-image-2.0" };
function stub(t: TestContext, callback: (url: string, init: RequestInit) => Response) {
    return t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        assert.equal(init.cache, "no-store");
        assert.equal(init.referrerPolicy, "no-referrer");
        assert(new Headers(init.headers).get("Authorization") === "Bearer " + key);
        return callback(url, init);
    });
}

test("同一密钥保留各平台的生图模型和明确支持图片输出的别名，排除视频、仅识图和不明别名", () => {
    const data = [
        null, {}, { id: "unknown-image" }, { id: "grok-imagine-video" },
        { id: "gpt-image-unknown" }, { id: "gpt-image-vision", image_generation: true },
        { id: "gpt-image-1.5", capabilities: { output_modalities: ["text"], input_modalities: ["image"] } },
        { id: "gpt-image-1", owned_by: "xai" }, { id: "gpt-image-1-mini", image_generation: false },
        { id: "gpt-image-2", owned_by: "openai" }, { id: "GPT-IMAGE-2" },
        { id: "gpt-image-verified", owned_by: "custom", capabilities: { output_modalities: ["image"] } },
        { id: "grok-imagine-image", owned_by: "xai" }, { id: "grok-imagine-edit" },
        { id: "studio", owned_by: "custom", capabilities: { output_modalities: ["image"] } },
        { id: "example.com/redirect", image_generation: true }, { id: "alias", image_generation: true },
        { id: "gemini-3-pro-image", owned_by: "openai" }, { id: "gemini-3.1-flash-image", owned_by: "google" },
    ];
    assert.deepEqual(imageCatalog(data).map(m => m.name), [
        "gpt-image-1", "gpt-image-2", "gpt-image-verified", "grok-imagine-image", "grok-imagine-edit",
        "studio", "alias", "gemini-3-pro-image", "gemini-3.1-flash-image",
    ]);
});

const sorted = (ids: string[], rows: unknown) => sortImages(imageCatalog(ids.map((id) => ({ id, image_generation: true }))), parseImageScores(rows)).map((m) => m.name);
const table = Object.entries({ "gpt-image-2.5-sunburst": 1428, "gpt-image-2.6-flare": 1376, "gpt-image-2.6-sunburst": 1415, "gpt-image-2": 1380, "grok-imagine-image": 1169, "grok-imagine-image-2.0": 1318 })
    .map(([id, quality]) => ({ id, quality }));

test("生图模型先分系列，再按版本号，同版本按分数排列", () => {
    assert.deepEqual(sorted(["gpt-image-2", "gpt-image-2.5-sunburst", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "grok-imagine-image", "grok-imagine-image-2.0"], table),
        ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-sunburst", "gpt-image-2", "grok-imagine-image-2.0", "grok-imagine-image"]);
});

test("没有分数的模型也按版本号排列，新模型在同版本最上面，旧模型和别名不会升到前面", () => {
    assert.deepEqual(sorted(["gpt-image-1", "gpt-image-1.5", "gpt-image-2.10-flare", "gpt-image-2.6-nova", "gpt-image-2.6-sunburst", "gpt-image-2.7-flare"], table),
        ["gpt-image-2.10-flare", "gpt-image-2.7-flare", "gpt-image-2.6-nova", "gpt-image-2.6-sunburst", "gpt-image-1.5", "gpt-image-1"]);
    assert.deepEqual(sorted(["grok-imagine", "grok-imagine-edit", "grok-imagine-image", "grok-imagine-image-3.0"], table),
        ["grok-imagine-image-3.0", "grok-imagine-image", "grok-imagine", "grok-imagine-edit"]);
});

test("模型表缺失或格式不对时，生图模型只按版本号排列", () => {
    for (const rows of [[], null, {}, "[]", [...table, null], [...table, { id: "gpt-image-1" }], [...table, { id: "gpt-image-1", quality: "1400" }]]) {
        assert.equal(parseImageScores(rows).size, 0);
        assert.deepEqual(sorted(["gpt-image-1", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"], rows), ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "gpt-image-1"]);
    }
});

test("带版本号或已写入模型表的新模型直接收录，不明别名和明确非出图的仍排除", () => {
    const names = (data: object[], ...known: string[]) => imageCatalog(data, new Map(known.map((id) => [id, 1]))).map((m) => m.name);
    const pro = { id: "grok-imagine-image-pro", owned_by: "xai" };
    assert.deepEqual(names([{ id: "gpt-image-2.7-flare", owned_by: "custom" }, { id: "grok-imagine-image-3.0", owned_by: "xai" }]), ["gpt-image-2.7-flare", "grok-imagine-image-3.0"]);
    assert.deepEqual(names([{ id: "gpt-image-new" }, pro, { id: "gpt-image-3-video" }, { id: "gpt-image-3", image_generation: false }, { id: "nova-image-3" }]), []);
    assert.deepEqual(names([pro], pro.id), [pro.id]);
});

test("随站点发布的生图模型表可用、没有重复，每行都有分数和来源", () => {
    const rows: { id: string; source: string }[] = JSON.parse(readFileSync(new URL("../public/models/image-models.json", import.meta.url), "utf8"));
    assert(rows.length > 0);
    assert.equal(parseImageScores(rows).size, rows.length);
    for (const { id, source } of rows) {
        assert.equal(id, id.toLowerCase());
        assert(source.startsWith("https://"), id);
    }
});

test("YurenAPI 模型查询固定源、禁用重定向，不允许非法密钥触发网络访问", async t => {
    const mock = stub(t, (url, init) => {
        assert.equal(url, "https://yurenapi.cn/v1/models");
        assert.equal(init.method, "GET");
        assert.equal(init.body, undefined);
        return Response.json({ data: [{ id: input.model }, { id: "gpt-image-" + key, image_generation: true }] });
    });
    for (const invalid of ["", "a b", "a\nb", "中文"]) await assert.rejects(listYurenImages(invalid), { code: "invalid" });
    assert.deepEqual((await listYurenImages(key)).map(m => m.name), [input.model]);
    assert.equal(mock.mock.callCount(), 1);
});

test("YurenAPI 不回显模型接口错误正文、异常响应或错误中的凭据", async t => {
    for (const [status, code] of [[401, "unauthorized"], [403, "forbidden"], [429, "limited"], [500, "service"]] as const) {
        const mock = stub(t, () => Response.json({ error: { message: key } }, { status }));
        await assert.rejects(listYurenImages(key), e => e instanceof ImportError && e.code === code && !e.message.includes(key));
        assert.equal(mock.mock.callCount(), 1);
        mock.mock.restore();
    }
    for (const body of ["<html>", "null", "{}", '{"data":{}}', '{"data":[],"error":"failed"}']) {
        const mock = stub(t, () => new Response(body));
        await assert.rejects(listYurenImages(key), { code: "service" });
        mock.mock.restore();
    }
});

test("YurenAPI OpenAI 多图编辑使用 multipart 表单，引用图不携带外站地址", async t => {
    stub(t, (url, init) => {
        assert.equal(url, "https://yurenapi.cn/v1/images/edits");
        assert.equal(init.method, "POST");
        assert(init.body instanceof FormData);
        assert.equal(init.body.get("model"), input.model);
        assert.equal(init.body.getAll("image[]").length, 2);
        assert.equal(init.body.get("n"), "1");
        assert(!new Headers(init.headers).has("content-type"));
        return Response.json({ data: [{ b64_json: "dGVzdA==" }] });
    });
    assert.deepEqual(await generateYurenImages("openai", key, { ...input, images: [ref, ref] }, dataUrl), [await dataUrl()]);
});

test("YurenAPI Grok 2.0 画质检查、多图 JSON 引用与响应内容", async t => {
    const mock = stub(t, (url, init) => {
        assert.equal(url, "https://yurenapi.cn/v1/images/edits");
        const body = JSON.parse(String(init.body));
        assert.equal(body.model, grok.model);
        assert.equal(body.response_format, "b64_json");
        assert.equal(body.quality, "medium");
        assert.equal(body.image, undefined);
        assert.equal(body.images.length, 2);
        assert.equal(body.images[0].type, "image_url");
        assert.ok(body.images[0].url.startsWith("data:image/png;base64,"));
        return Response.json({ data: [{ b64_json: "/9j/AA==" }] });
    });
    const build = (quality: string) => generateYurenImages("grok", key, { ...grok, options: { count: 1, quality }, images: [ref, ref] }, dataUrl);
    await assert.rejects(build("low"), { code: "MODEL_FAILED" });
    assert.deepEqual(await build("medium"), ["data:image/jpeg;base64,/9j/AA=="]);
    assert.equal(mock.mock.callCount(), 1);
});

test("YurenAPI 生图失败不重试，禁用上游错误回显及带密钥的结果", async t => {
    for (const [status, code] of [[200, "MODEL_RESULT_MISSING"], [401, "MODEL_INVALID_KEY"], [403, "MODEL_AUTH"], [429, "MODEL_LIMITED"], [502, "MODEL_FAILED"]] as const) {
        const mock = stub(t, (url, init) => {
            assert.equal(url, "https://yurenapi.cn/v1/images/generations");
            assert.equal(JSON.parse(String(init.body)).model, input.model);
            return Response.json({ data: [{ url: "https://example.org/" + key }, { b64_json: key }], message: key }, { status });
        });
        await assert.rejects(generateYurenImages("openai", key, input, dataUrl), e => e instanceof ModelExecutionError && e.code === code && !e.message.includes(key));
        assert.equal(mock.mock.callCount(), 1);
        mock.mock.restore();
    }
});

const banana = { ...input, model: "gemini-3.1-flash-image", options: { count: 1 } };
const picture = { inlineData: { mimeType: "image/png", data: "dGVzdA==" } };
const answer = (...parts: object[]) => Response.json({ candidates: [{ content: { parts } }] });

test("Banana 不要求分组或所有者标签，同一个目录中的 GPT、Grok 仍可用", () => {
    const rows = ["gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-2.5-flash-image", "gemini-3.8-flash", "gemini-4-carbon", "nano-banana-2"].map((id) => ({ id, owned_by: "google" }));
    const models = sortImages(imageCatalog([...rows, { id: "gemini-4-flash-image", owned_by: "custom" }, { id: "gpt-image-2.6-flare" }, { id: "grok-imagine-image-2.0" }]), new Map());
    assert.deepEqual(models.map((m) => [m.name, m.scriptId]), [
        ["gpt-image-2.6-flare", "openai-image"], ["grok-imagine-image-2.0", "grok-image"],
        ...["gemini-4-flash-image", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-2.5-flash-image", "nano-banana-2"].map((id) => [id, "gemini-image"]),
    ]);
    assert.deepEqual(imageCatalog(rows.map(({ id }) => ({ id }))), imageCatalog(rows));
    const aliases = ["nanobanana", "NanoBanana2", "nano_banana_pro"];
    assert.deepEqual(imageCatalog(aliases.map(id => ({ id }))).map(m => m.name), aliases);
});

test("默认经 OpenAI 传递 Gemini 的原始模型 ID，文生图用 JSON，改图用 multipart", async t => {
    const mock = stub(t, (url, init) => {
        const edit = init.body instanceof FormData;
        assert.equal(url, "https://yurenapi.cn/v1/images/" + (edit ? "edits" : "generations"));
        assert.equal(init.method, "POST");
        if (init.body instanceof FormData) {
            assert.equal(init.body.get("model"), banana.model);
            assert.equal(init.body.get("prompt"), banana.prompt);
            assert(init.body.get("image") instanceof Blob);
        } else {
            const body = JSON.parse(String(init.body));
            assert.equal(body.model, banana.model);
            assert.equal(body.prompt, banana.prompt);
            assert.equal(body.contents, undefined);
        }
        return Response.json({ data: [{ b64_json: "dGVzdA==" }] });
    });
    assert.deepEqual(await generateYurenImages("gemini", key, banana, dataUrl), [await dataUrl()]);
    assert.deepEqual(await generateYurenImages("gemini", key, { ...banana, endpoint: "v1", images: [ref] }, dataUrl), [await dataUrl()]);
    assert.equal(mock.mock.callCount(), 2);
});

test("同名模型按密钥选择端点，非 Gemini 名称的别名也能显式使用原生协议", async t => {
    const first = { id: "a", name: "工作", apiKey: "", models: [], v1betaModels: ["studio"] };
    const second = { id: "b", name: "个人", apiKey: "", models: [] };
    assert.equal(imageEndpoint(first, banana.model), "v1");
    assert.equal(imageEndpoint(second, "studio"), "v1");
    stub(t, (url, init) => {
        assert.equal(url, "https://yurenapi.cn/v1beta/models/studio:generateContent");
        assert.equal(JSON.parse(String(init.body)).contents[0].parts[0].text, input.prompt);
        return answer(picture);
    });
    const alias = { ...input, model: "studio", endpoint: imageEndpoint(first, "studio") };
    assert.deepEqual(await generateYurenImages("openai", key, alias, dataUrl), [await dataUrl()]);
});

test("模型端点不兼容时只提示检查设置，不跨端点重发或暴露上游错误", async t => {
    for (const endpoint of ["v1", "v1beta"] as const) {
        const mock = stub(t, () => Response.json({ error: { message: key } }, { status: 404 }));
        await assert.rejects(generateYurenImages("gemini", key, { ...banana, endpoint }, dataUrl),
            (error) => error instanceof ModelExecutionError && error.message.includes("模型端点") && !error.message.includes(key));
        assert.equal(mock.mock.callCount(), 1);
        mock.mock.restore();
    }
});

test("Banana 选用 /v1beta 时使用 generateContent 接口，参考图随请求发送，自动分辨率明确写成 1K", async t => {
    const bodies: { contents: { parts: object[] }[]; generationConfig: { imageConfig: object } }[] = [];
    const mock = stub(t, (url, init) => {
        assert.match(url, /^https:\/\/yurenapi\.cn\/v1beta\/models\/gemini-[\w.-]+:generateContent$/);
        assert.equal(init.method, "POST");
        bodies.push(JSON.parse(String(init.body)));
        return answer({ text: "好的" }, { ...picture, thought: true }, picture);
    });
    const draw = (model: string, options: object, images: Blob[] = []) => generateYurenImages("gemini", key, { ...banana, endpoint: "v1beta", model, images, options: { count: 1, ...options } }, dataUrl);
    assert.deepEqual(await draw("gemini-3.1-flash-image", { quality: "high" }, [ref]), [await dataUrl()]);
    await draw("gemini-3-pro-image", { ratio: "16:9", resolution: "4K" });
    await draw("gemini-2.5-flash-image", { ratio: "9:16", resolution: "1K" });
    assert.deepEqual(bodies.map((body) => body.generationConfig.imageConfig), [{ imageSize: "1K" }, { aspectRatio: "16:9", imageSize: "4K" }, { aspectRatio: "9:16" }]);
    assert.deepEqual(bodies[0].contents[0].parts, [{ text: input.prompt }, picture]);
    await assert.rejects(draw("gemini-2.5-flash-image", { resolution: "4K" }), { code: "MODEL_FAILED" });
    await assert.rejects(draw("gemini-3-pro-image", { ratio: "9:21" }), { code: "MODEL_FAILED" });
    assert.equal(mock.mock.callCount(), 3);
});

test("Banana 被拦截或只返回文字时提示原因，失败不重试也不回显密钥", async t => {
    for (const reply of [() => answer({ text: "无法生成" }), () => Response.json({ promptFeedback: { blockReason: "SAFETY" } }), () => Response.json({ candidates: [{ finishReason: "IMAGE_SAFETY" }] })]) {
        const mock = stub(t, reply);
        await assert.rejects(generateYurenImages("gemini", key, { ...banana, endpoint: "v1beta" }, dataUrl), (e) => e instanceof ModelExecutionError && e.message.includes("安全策略"));
        mock.mock.restore();
    }
    for (const [status, code] of [[401, "MODEL_INVALID_KEY"], [403, "MODEL_AUTH"], [429, "MODEL_LIMITED"], [502, "MODEL_FAILED"]] as const) {
        const mock = stub(t, () => Response.json({ error: { message: key } }, { status }));
        await assert.rejects(generateYurenImages("gemini", key, { ...banana, endpoint: "v1beta" }, dataUrl), (e) => e instanceof ModelExecutionError && e.code === code && !e.message.includes(key));
        assert.equal(mock.mock.callCount(), 1);
        mock.mock.restore();
    }
});

test("异步生图与直接生图的请求内容相同，只是 GPT 要求返回图片数据", async t => {
    const sent: string[] = [];
    stub(t, (url, init) => {
        assert.equal(init.method, "POST");
        sent.push(url.replace("https://yurenapi.cn", ""));
        const body = init.body instanceof FormData ? Object.fromEntries(init.body) : JSON.parse(String(init.body));
        assert.equal(body.prompt, input.prompt);
        assert.equal(body.response_format, "b64_json");
        if (init.body instanceof FormData) assert.equal(init.body.getAll("image[]").length, 2);
        return Response.json({ id: "media_1", status: "queued" }, { status: 202 });
    });
    assert.equal(await submitYurenTask("openai", key, input, dataUrl), "media_1");
    assert.equal(await submitYurenTask("openai", key, { ...input, images: [ref, ref] }, dataUrl), "media_1");
    assert.equal(await submitYurenTask("grok", key, grok, dataUrl), "media_1");
    assert.deepEqual(sent, ["/v1/images/generations/async", "/v1/images/edits/async", "/v1/images/generations/async"]);
});

test("网关没有接受任务时交回直接请求；无法确认是否已提交时不重发", async t => {
    for (const status of [400, 401, 403, 404, 405, 413, 429, 501, 503]) {
        const mock = stub(t, () => Response.json({}, { status }));
        assert.equal(await submitYurenTask("openai", key, input, dataUrl), null);
        assert.equal(mock.mock.callCount(), 1);
        mock.mock.restore();
    }
    for (const reply of [() => { throw new TypeError("Load failed"); }, () => new Response("<html>"), () => Response.json({ id: "../x" }), () => Response.json({ error: key }, { status: 502 }), () => Response.json({}, { status: 504 })]) {
        const mock = stub(t, reply);
        await assert.rejects(submitYurenTask("openai", key, input, dataUrl), (e) => e instanceof ModelExecutionError && e.message.includes("用量记录") && !e.message.includes(key));
        assert.equal(mock.mock.callCount(), 1);
        mock.mock.restore();
    }
});

test("上游不接受返回图片数据的要求时，按原来的内容再请求一次", async t => {
    const asked: unknown[] = [];
    const mock = stub(t, (_, init) => {
        const { response_format } = JSON.parse(String(init.body));
        asked.push(response_format);
        return response_format ? Response.json({ error: { param: "response_format" } }, { status: 400 }) : Response.json({ data: [{ b64_json: "/9j/AA==" }] });
    });
    assert.deepEqual(await generateYurenImages("openai", key, input, dataUrl, undefined, true), ["data:image/jpeg;base64,/9j/AA=="]);
    await generateYurenImages("openai", key, input, dataUrl);
    assert.deepEqual(asked, ["b64_json", undefined, undefined]);
    mock.mock.restore();
    // 其他拒绝不重试，例如提示词违规。
    const refused = stub(t, () => Response.json({ error: { message: "violates our content policy" } }, { status: 400 }));
    await assert.rejects(generateYurenImages("openai", key, input, dataUrl, undefined, true), { code: "MODEL_FAILED" });
    assert.equal(refused.mock.callCount(), 1);
});

test("查询任务时区分没有生成、无法存储和查询失败", async t => {
    const read = async (reply: () => Response) => {
        const mock = stub(t, (url, init) => {
            assert.equal(url, "https://yurenapi.cn/v1/images/tasks/media_1");
            assert.equal(init.method, "GET");
            return reply();
        });
        try { return await readYurenTask("media_1", key); } finally { mock.mock.restore(); }
    };
    for (const status of ["submitting", "submitted", "processing", "reconciling"]) assert.deepEqual(await read(() => Response.json({ status })), { state: "running" });
    assert.deepEqual(await read(() => Response.json({ status: "queued", last_error: { type: "account_selection_failed" } })), { state: "queued" });
    assert.deepEqual(await read(() => Response.json({ status: "processing", last_error: { type: "artifact_storage_pending" } })), { state: "unsaved" });
    for (const status of ["failed", "unknown"]) assert.deepEqual(await read(() => Response.json({ status, last_error: { type: "provider_error", message: key } })), { state: status });
    for (const last_error of [{ type: "moderation_blocked", message: key }, { type: "invalid_request_error", message: "非常抱歉，生成的图片可能违反了我们的内容政策。" + key }]) {
        await assert.rejects(read(() => Response.json({ status: "failed", last_error })), (e) => e instanceof ModelExecutionError && e.message.includes("内容政策") && !e.message.includes(key));
    }
    // 私有存储的链接改由本站转发，签名参数保持原样。
    assert.deepEqual(await read(() => Response.json({ status: "succeeded", result: { data: [{ url: "https://storage.example.com/media/media-artifacts/a.png?X-Amz-Credential=a%2Fb&X-Amz-Signature=c" }] } })),
        { state: "succeeded", urls: ["/task-images/media/media-artifacts/a.png?X-Amz-Credential=a%2Fb&X-Amz-Signature=c"] });
    assert.deepEqual(await read(() => Response.json({ status: "succeeded", result: { data: [{ b64_json: "/9j/AA==" }] } })), { state: "succeeded", urls: ["data:image/jpeg;base64,/9j/AA=="] });
    for (const reply of [() => { throw new TypeError("Load failed"); }, () => new Response("<html>"), () => Response.json({}, { status: 502 }), () => Response.json({}, { status: 429 }),
        () => Response.json({ status: "succeeded", result_unavailable: true })]) await assert.rejects(read(reply), { code: "MODEL_UNAVAILABLE" });
    for (const status of ["cancelled", "expired"]) {
        await assert.rejects(read(() => Response.json({ status, last_error: { message: key } })), (e) => e instanceof ModelExecutionError && e.code === "MODEL_FAILED" && !e.message.includes(key));
    }
    await assert.rejects(read(() => Response.json({}, { status: 404 })), { code: "MODEL_TASK_MISSING" });
    await assert.rejects(read(() => Response.json({ status: "succeeded" })), { code: "MODEL_RESULT_MISSING" });
    await assert.rejects(read(() => Response.json({}, { status: 401 })), { code: "MODEL_INVALID_KEY" });
});

test("只有未开始的任务可以取消", async t => {
    for (const [status, cancelled] of [[200, true], [409, false]] as const) {
        const mock = stub(t, (_, init) => { assert.equal(init.method, "DELETE"); return Response.json({}, { status }); });
        assert.equal(await cancelYurenTask("media_1", key), cancelled);
        mock.mock.restore();
    }
});
