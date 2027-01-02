import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { join, resolve, extname } from "node:path";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = resolve(import.meta.dirname, "../..");
const frontend = process.env.YUREN_FRONTEND || root;
const mainDist = process.env.YUREN_DIST;
if (mainDist && !existsSync(join(mainDist, "index.html"))) throw new Error("Set YUREN_DIST to a built dashboard directory");
const { [process.env.CANVAS_BROWSER || "chromium"]: browserType, expect } = createRequire(join(frontend, "package.json"))("@playwright/test");
const canvasDist = join(root, "apps/web/dist");
const report = process.env.CANVAS_REPORT;
const live = process.env.CANVAS_LIVE === "1";
// WebKit is the engine of Safari. Playwright cannot answer it with a redirect.
const webkit = process.env.CANVAS_BROWSER === "webkit";
const assets = new Map();
if (report) mkdirSync(report, { recursive: true });
const SITE = "https://yurenapi.cn";
const CANVAS = "https://canvas.yurenapi.com";
// Where the gateway keeps finished task pictures, and a file host an upstream may point to.
const STORAGE = "https://storage.example.com";
const FILES = "https://files.example.com";
const USER = { id: 1, username: "test", email: "test@example.org", role: "user", balance: 9, concurrency: 2, status: "active", allowed_groups: null, created_at: "2026-01-01T00:00:00Z" };
const groups = [
    { id: 1, platform: "openai", name: "Text", status: "active", allow_image_generation: true },
    { id: 2, platform: "openai", name: "生图工作室", status: "active", allow_image_generation: true },
    { id: 3, platform: "grok", name: "Grok 生圖", status: "active" },
    { id: 4, platform: "openai", name: "过期生图", status: "inactive", allow_image_generation: true },
    { id: 5, platform: "anthropic", name: "Image", status: "active", allow_image_generation: true },
];
// Fixed scores keep the expected order independent of the published table. The gateway
// also lists older models and aliases that have no score.
const table = Object.entries({
    "gpt-image-2.5-sunburst": 1428, "gpt-image-2.6-sunburst": 1415, "gpt-image-2.5-flare": 1399, "gpt-image-2": 1380,
    "gpt-image-2.6-flare": 1376, "grok-imagine-image-2.0": 1318, "grok-imagine-image": 1169,
}).map(([id, quality]) => ({ id, quality }));
const known = ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-sunburst", "gpt-image-2.5-flare", "gpt-image-2", "gpt-image-1.5", "gpt-image-1"];
const grok = ["grok-imagine-image-2.0", "grok-imagine-image", "grok-imagine", "grok-imagine-image-quality", "grok-imagine-edit"];
const noise = [
    { id: "gpt-5", capabilities: { input_modalities: ["image"], output_modalities: ["text"] } },
    { id: "unknown-image" }, { id: "gpt-image-foo" }, { id: "gpt-image-vision", capabilities: { image_generation: true } },
    { id: "image-to-video" }, { id: "grok-imagine-video-1.5" }, { id: "gpt-image-1-mini", capabilities: { output_modalities: ["text"] } },
];
// The gateway answers alphabetically.
const models = [...known, known[0], ...grok].sort().map(id => ({ id, owned_by: id.startsWith("grok") ? "xai" : "openai" })).concat(noise);
const checks = [];
function pass(label) {
    checks.push(label);
    console.log("PASS", label);
}
const data = (data) => ({ json: { code: 0, data } });
const at = (page, name) => page.locator('[data-test="' + name + '"]');
const button = (page, name) => page.getByRole("button", { name, exact: true });
const keys = [randomUUID(), randomUUID(), randomUUID()];
const leaks = [];
const opened = [];
function inspect(value, source) {
    if (keys.some(key => String(value).includes(key))) leaks.push(source);
}
const csp = "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: data: https:; connect-src 'self' https://yurenapi.cn https://raw.githubusercontent.com data: blob:; worker-src 'self' blob:; font-src 'self' data:";
const browser = await browserType.launch({headless: true});
async function setup({ mobile = false, lang = "zh", mode = "normal" } = {}) {
    const options = {
        viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 910 },
        isMobile: mobile, hasTouch: mobile, locale: lang === "zh" ? "zh-CN" : "en-US",
        serviceWorkers: "block",
    };
    const context = process.env.CANVAS_PROFILE ? await browserType.launchPersistentContext(mkdtempSync(join(process.env.CANVAS_PROFILE, "profile-")), options) : await browser.newContext(options);
    opened.push(context);
    context.setDefaultTimeout(live ? 120000 : 10000);
    const stats = { status: 200, table, modelData: models, models: 0, paid: [], tasks: new Map(), asked: 0, fetched: 0, cancelled: 0, creates: 0, groupId: 0, mode, errors: [] };
    await context.addInitScript(({ site, user, lang, mode }) => {
        if (location.origin === site) {
            localStorage.setItem("sub2api_locale", lang);
            localStorage.setItem("auth_user", JSON.stringify(user));
            localStorage.setItem("auth_token", "e2e-only");
            localStorage.setItem("user_guide_1_user_v4_interactive", "true");
            if (mode === "blocked") window.open = () => null;
            Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { window.testCopy = value; } } });
        }
    }, { site: SITE, user: USER, lang, mode });
    if (live) context.on("response", async response => {
        const url = new URL(response.url());
        if (url.origin !== CANVAS || !url.pathname.startsWith("/assets/") || response.status() !== 200
            || !response.headers()["cache-control"]?.includes("immutable") || assets.has(url.href)) return;
        const body = await response.body().catch(() => null);
        if (!body) return;
        const local = join(canvasDist, url.pathname);
        if (!existsSync(local) || !body.equals(readFileSync(local))) {
            leaks.push("unexpected-deployment-version");
            return;
        }
        assets.set(url.href, { body, contentType: response.headers()["content-type"] });
    });
    context.on("page", page => {
        page.on("console", msg => {
            inspect(msg.text(), "console");
            if (msg.type() === "error" && /content security policy|uncaught/i.test(msg.text())) stats.errors.push(msg.text().slice(0, 90));
        });
        page.on("pageerror", err => {
            inspect(err.message, "exception");
            // WebKit reports requests that a reload cuts short.
            if (!/raw\.githubusercontent\.com.*access control checks/.test(err.message)) stats.errors.push(err.name + " " + err.message.slice(0, 100));
        });
    });
    await context.route("**/*", async route => {
        const req = route.request();
        const url = new URL(req.url());
        // WebKit also reports blob: addresses, which never leave the browser.
        if (!/^https?:$/.test(url.protocol)) return route.continue();
        const { origin, pathname } = url;
        const headers = req.headers();
        inspect(url.href, "url");
        inspect(req.postData(), "payload");
        const gemini = pathname.startsWith("/v1beta/models/") && pathname.endsWith(":generateContent");
        const submit = /^\/v1\/images\/(generations|edits)\/async$/.test(pathname);
        const asked = /^\/v1\/images\/tasks\/([\w-]+)$/.exec(pathname);
        const api = origin === SITE && (gemini || submit || asked || ["/v1/models", "/v1/images/generations", "/v1/images/edits"].includes(pathname));
        for (const [name, val] of Object.entries(headers)) if (name !== "authorization" || !api) inspect(val, "header-" + name);
        if (api) {
            if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": CANVAS, "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "DELETE,GET,POST" } });
            const keyIndex = keys.findIndex(key => headers.authorization === "Bearer " + key);
            if (keyIndex < 0 || headers.referer || headers.cookie) leaks.push("incorrect-auth-context");
            const cors = { "access-control-allow-origin": CANVAS };
            if (pathname === "/v1/models") {
                stats.models++;
                if (req.method() !== "GET") leaks.push("invalid-list-method");
                if (stats.status === "offline") return route.abort("failed");
                if (stats.status === "hang") return;
                if (stats.status === 302) return route.fulfill({ status: 302, headers: { ...cors, location: "https://example.org/blocked-redirect" } });
                return route.fulfill({ headers: cors, status: stats.status, json: stats.status === 200 ? { object: "list", data: stats.modelsByKey?.[keyIndex] ?? stats.modelData } : { error: { message: keys[0] } } });
            }
            if (asked) {
                const task = stats.tasks.get(asked[1]);
                if (task?.keyIndex !== keyIndex) leaks.push("wrong-key-for-task");
                if (stats.offline) return route.abort("failed");
                stats.asked++;
                if (req.method() === "DELETE") {
                    stats.cancelled++;
                    if (!stats.queued) return route.fulfill({ headers: cors, status: 409, json: { error: { type: "conflict_error", message: "started" } } });
                    task.end = "cancelled";
                    return route.fulfill({ headers: cors, json: { id: asked[1], status: "cancelled" } });
                }
                const status = task.end ?? (stats.queued ? "queued" : Date.now() < task.ready ? "submitting" : stats.unsaved ? "processing" : stats.end ?? "succeeded");
                const type = stats.unsaved ? "artifact_storage_pending" : stats.banned ? "moderation_blocked" : "provider_error";
                return route.fulfill({ headers: cors, json: { id: asked[1], object: "image.task", status,
                    ...(status === "succeeded" ? { result: { created: 1, data: [{ url: STORAGE + "/media/media-artifacts/tasks/" + asked[1] + ".png?X-Amz-Credential=a%2Fb&X-Amz-Signature=signed" }] } }
                        : status !== "submitting" && { last_error: { type, message: keys[keyIndex] } }) } });
            }
            if (submit && stats.noTasks) return route.fulfill({ headers: cors, status: 404, json: { error: { type: "not_found_error", message: "none" } } });
            const mime = headers["content-type"];
            const multipart = mime?.startsWith("multipart/form-data");
            const body = multipart ? req.postDataBuffer().toString("latin1") : req.postDataJSON();
            stats.paid.push({ path: pathname, keyIndex, multipart, body, method: req.method() });
            if (submit && stats.cut) return route.abort("connectionreset");
            if (stats.delay && !submit) await new Promise(done => setTimeout(done, stats.delay));
            if (stats.refused && !submit) return route.fulfill({ headers: cors, status: 400, json: { error: { message: keys[keyIndex] } } });
            if (stats.strict && !submit && body.response_format) return route.fulfill({ headers: cors, status: 400, json: { error: { param: "response_format" } } });
            if (stats.revoked === keyIndex) return route.fulfill({ headers: cors, status: 401, json: { error: { message: keys[keyIndex] } } });
            if (submit) {
                const id = "media_" + randomUUID().replaceAll("-", "");
                stats.tasks.set(id, { keyIndex, ready: Date.now() + (stats.delay ?? 0) });
                return route.fulfill({ headers: cors, status: 202, json: { id, object: "image.task", status: "queued" } });
            }
            return route.fulfill({ headers: cors, json: gemini ? { candidates: [{ content: { parts: [{ text: "Done" }, { inlineData: { mimeType: "image/png", data: stats.png } }] } }] }
                : { data: [stats.link ? { url: FILES + "/drawn.png" } : { b64_json: stats.png }] } });
        }
        // An image element may show such a file, but scripts of another site may not read it.
        if (origin === FILES) return route.fulfill({ contentType: "image/png", body: Buffer.from(stats.png, "base64") });
        if (origin === STORAGE) leaks.push("storage-read-directly");
        if (origin === CANVAS && pathname.startsWith("/task-images/")) {
            if (pathname === "/task-images/") return route.fulfill({ status: stats.unforwarded ? 404 : 204 });
            stats.fetched++;
            if (stats.offline) return route.abort("failed");
            const signed = url.search === "?X-Amz-Credential=a%2Fb&X-Amz-Signature=signed" && stats.tasks.has(/\/(media_\w+)\.png$/.exec(pathname)?.[1]);
            return route.fulfill(signed ? { contentType: "image/png", body: Buffer.from(stats.png, "base64") } : { status: 403, body: "" });
        }
        if (origin === SITE && pathname === "/setup/status") return route.fulfill({ json: { needs_setup: false, step: "done" } });
        if (origin === SITE && pathname.startsWith("/api/")) {
            const path = pathname.replace(/^\/api\/v1/, "");
            if (path === "/keys" && req.method() === "POST") {
                const input = req.postDataJSON();
                stats.creates++;
                stats.groupId = input.group_id;
                return route.fulfill(data({ id: 9, ...input, key: keys[input.group_id === 3 ? 1 : 0] }));
            }
            const results = {
                "/auth/me": USER,
                "/groups/available": groups,
                "/settings/public": { site_name: "YurenAPI", custom_menu_items: [], custom_endpoints: [], table_page_size_options: [10,20], hide_ccs_import_button: false },
                "/announcements": [], "/subscriptions/progress": [], "/subscriptions/active": [], "/groups/rates": {},
                "/usage/dashboard/stats": { today_requests: 0, total_requests: 0, total_tokens: 0, today_tokens: 0, total_cost: 0, today_cost: 0 },
                "/usage/dashboard/trend": { trend: [] }, "/usage/dashboard/models": { models: [] },
                "/usage": { items: [], total: 0 }, "/keys": { items: [], total: 0 },
            };
            return route.fulfill(data(results[path] ?? {}));
        }
        if (origin === "https://raw.githubusercontent.com") return route.fulfill({ json: [], headers: { "access-control-allow-origin": "*" } });
        if (![SITE, CANVAS].includes(origin)) {
            if (pathname === "/blocked-redirect") leaks.push("followed-redirect");
            return route.abort();
        }
        if (origin === CANVAS && pathname === "/models/image-models.json") {
            return route.fulfill(typeof stats.table === "number" ? { status: stats.table, body: "" } : { json: stats.table });
        }
        if (origin === CANVAS && live) {
            if (leaks.length || req.method() !== "GET" || headers.authorization) return route.abort();
            // Playwright routing disables the browser cache. Reuse only immutable
            // files already downloaded over HTTPS and identical to this build.
            if (assets.has(url.href)) return route.fulfill(assets.get(url.href));
            return route.continue();
        }
        if (origin === SITE && !mainDist) return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Mock opener</title>" });
        const file = join(origin === SITE ? mainDist : canvasDist, extname(pathname) ? pathname : "index.html");
        if (!existsSync(file)) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({ path: file, headers: origin === CANVAS ? { "content-security-policy": csp, "referrer-policy": "no-referrer" } : {} });
    });
    return { context, stats };
}

async function prepare({ context, stats }, isGrok = false) {
    const page = await context.newPage();
    await page.goto(SITE + "/dashboard");
    await at(page, "quick-connect-open").click();
    await at(page, "quick-connect-target-canvas").click();
    await at(page, "quick-connect-guide-continue").click();
    await expect(at(page, "quick-connect-target-canvas")).toHaveAttribute("aria-pressed", "true");
    const select = at(page, "quick-connect-group");
    assert.equal(await select.locator("option").count(), 2);
    await select.selectOption(isGrok ? "3" : "2");
    await at(page, "quick-connect-submit").click();
    await at(page, "quick-connect-image-ready").waitFor();
    assert.equal(context.pages().length, 1);
    assert.equal(stats.creates, 1);
    assert.equal(stats.groupId, isGrok ? 3 : 2);
    await expect(at(page, "import-canvas")).toBeVisible();
    return page;
}
async function handoff(page) {
    const next = page.waitForEvent("popup");
    await at(page, "import-canvas").click();
    return next;
}
async function snap(page, name) {
    if (!report) return;
    inspect(await page.locator("body").innerText(), "visible");
    assert.equal(leaks.length, 0);
    assert(!await page.locator('input[type="password"]').evaluateAll(fields => fields.some(field => field.value)));
    await page.screenshot({ path: join(report, name + ".png"), animations: "disabled" });
}
async function stored(page) {
    return page.evaluate(async secrets => {
        const local = Object.entries(localStorage);
        const slots = local.filter(([name]) => name.startsWith("infinite-canvas-v1:yuren-key:"));
        const safe = value => !secrets.some(key => JSON.stringify(value)?.includes(key));
        let privateOk = safe(local.filter(([name]) => !name.startsWith("infinite-canvas-v1:yuren-key:"))) && safe(Object.entries(sessionStorage));
        let channels = [];
        for (const { name } of await indexedDB.databases()) {
            const db = await new Promise((resolve, reject) => { const open = indexedDB.open(name); open.onsuccess = () => resolve(open.result); open.onerror = reject; });
            for (const table of db.objectStoreNames) {
                const rows = await new Promise((resolve, reject) => { const find = db.transaction(table).objectStore(table).getAll(); find.onsuccess = () => resolve(find.result); find.onerror = reject; });
                if (!safe(rows)) privateOk = false;
                if (table === "channels") channels = rows.flat();
            }
            db.close();
        }
        const prefs = JSON.parse(localStorage.getItem("infinite-canvas-v1:ai_config_store") || "{}");
        return { privateOk, count: slots.length, valid: slots.every(([, value]) => secrets.includes(value)), channels: channels.length,
            models: channels.map(item => item.groups.flatMap(group => group.models.map(model => model.name))),
            chosen: prefs.state?.config.imageModel, defaults: prefs.state?.config.size + " x" + prefs.state?.config.count, detached: !window.opener, fits: document.body.scrollWidth <= innerWidth && document.documentElement.scrollWidth <= innerWidth };
    }, keys);
}

async function testImageCalls(page, stats, isGrok) {
    stats.png = await page.evaluate(() => {
        const c = document.createElement("canvas");
        c.width = c.height = 1024;
        const ctx = c.getContext("2d");
        const fill = ctx.createLinearGradient(0, 0, 1024, 1024);
        fill.addColorStop(0, "#8fd3f4");
        fill.addColorStop(1, "#354688");
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, 1024, 1024);
        ctx.fillStyle = "#f8c397";
        ctx.beginPath();
        ctx.arc(618, 372, 160, 0, Math.PI * 2);
        ctx.fill();
        return c.toDataURL("image/png").split(",")[1];
    });
    const model = isGrok ? grok[0] : known[0];
    const prompt = page.locator('[contenteditable="true"]').first();
    const results = page.locator('img[alt^="生成结果"]');
    const submit = button(page, "生成");
    await prompt.fill("A blue sky with an orange sun");
    await submit.click();
    await expect.poll(() => stats.paid.length).toBe(1);
    const creation = stats.paid[0];
    assert.equal(creation.path, "/v1/images/generations/async");
    assert.equal(creation.keyIndex, Number(isGrok));
    assert.equal(creation.method, "POST");
    assert.equal(creation.multipart, false);
    assert.equal(creation.body.model, model);
    assert.equal(creation.body.n, 1);
    assert.equal(creation.body.prompt, "A blue sky with an orange sun");
    if (isGrok) assert.equal(creation.body.response_format, "b64_json");
    else assert.equal(creation.body.size, "1024x1024");
    await expect(results.first()).toBeVisible();
    await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: Buffer.from(stats.png, "base64") });
    await page.locator('[aria-label^="查看reference"]').first().waitFor();
    await prompt.fill("Add a small white cloud");
    await submit.click();
    await expect.poll(() => stats.paid.length).toBe(2);
    const edit = stats.paid[1];
    assert.equal(edit.path, "/v1/images/edits/async");
    assert.equal(edit.method, "POST");
    assert.equal(edit.keyIndex, Number(isGrok));
    assert.equal(edit.multipart, !isGrok);
    if (isGrok) {
        assert.equal(edit.body.model, model);
        assert.equal(edit.body.image?.type, "image_url");
        assert(edit.body.image.url.startsWith("data:image/png;base64,"));
        assert(edit.body.prompt.endsWith("Add a small white cloud"));
    } else {
        assert(edit.body.includes('name="image"; filename="ref.png"'));
        assert(edit.body.includes("Content-Type: image/png"));
        assert(edit.body.includes("Add a small white cloud"));
        assert(edit.body.includes(model));
    }
    await expect(results).toHaveCount(2);
    await page.reload();
    await expect(results).toHaveCount(2);
    assert((await stored(page)).privateOk);
    assert.equal(stats.paid.length, 2);
    pass((isGrok ? "Grok JSON" : "OpenAI JSON/multipart") + " generation, reference editing and saved results (simulated)");
}

const connect = async (page) => {
    await page.goto(CANVAS + "/connect");
    await page.locator("#yuren-key").waitFor();
};
async function submitKey(page, value = keys[0]) {
    await page.locator("#yuren-key").fill(value);
    await page.locator('form button[type="submit"]').click();
}
async function imported(page) {
    await page.waitForURL(CANVAS + "/create**");
    await page.locator('[contenteditable="true"]').first().waitFor();
}
async function manualCheck() {
    const { context, stats } = await setup({ mode: "blocked" });
    if (mainDist) {
        const main = await prepare({ context, stats });
        await at(main, "import-canvas").click();
        await expect(at(main, "canvas-status")).toContainText("阻止");
        await at(main, "copy-image-key").click();
        await expect.poll(() => main.evaluate(secret => window.testCopy === secret, keys[0])).toBe(true);
        await at(main, "import-canvas").click();
        assert.equal(stats.creates, 1);
        assert.equal(context.pages().length, 1);
        pass("Blocked popup and copy/retry with one key");
    }
    const page = await context.newPage();
    await page.goto(CANVAS + "/");
    await button(page, "连接 YurenAPI · 导入 API Key").click();
    await expect(page.locator("#yuren-key")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#yuren-key")).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem("infinite-canvas-v1:theme_store", JSON.stringify({ state: { baseTheme: "light", selection: null }, version: 1 })));
    await connect(page);
    await snap(page, "manual-light");
    await submitKey(page);
    await imported(page);
    const original = await stored(page);
    assert.equal(original.count, 1);
    assert.deepEqual(original.models, [[...known, ...grok]]);
    assert.ok(original.chosen.endsWith("::" + known[0]));
    await page.close();
    const reopened = await context.newPage();
    await connect(reopened);
    const restored = await stored(reopened);
    assert.deepEqual(restored, original);
    pass("Keyboard dismissal, manual import, light theme and reopening");
    stats.modelData = models.filter(m => m.id !== "gpt-image-1");
    await submitKey(reopened);
    await imported(reopened);
    const updated = await stored(reopened);
    assert.equal(updated.chosen, original.chosen);
    assert.equal(updated.count, 1);
    assert.equal(updated.channels, 1);
    assert.equal(updated.models[0].length, original.models[0].length - 1);
    stats.modelData = [{ id: "gpt-image-1", owned_by: "custom" }];
    await connect(reopened);
    await button(reopened, "更新模型").click();
    await imported(reopened);
    const refreshed = await stored(reopened);
    assert.deepEqual(refreshed.models, [["gpt-image-1"]]);
    assert.equal(refreshed.chosen.split("::")[0], original.chosen.split("::")[0]);
    assert(refreshed.chosen.endsWith("::gpt-image-1"));
    await connect(reopened);
    stats.modelData = [{ id: "grok-imagine-image", owned_by: "xai" }];
    await submitKey(reopened, keys[1]);
    await imported(reopened);
    const more = await stored(reopened);
    assert(more.privateOk && more.valid && more.chosen.endsWith("::grok-imagine-image"));
    assert.equal(more.channels, 2);
    assert.equal(more.count, 2);
    assert.deepEqual(more.models, [["gpt-image-1"], ["grok-imagine-image"]]);
    await connect(reopened);
    await button(reopened, "移除密钥").last().click();
    await button(reopened, "确认移除").click();
    await expect(button(reopened, "确认移除")).toHaveCount(0);
    await expect(button(reopened, "移除密钥")).toHaveCount(1);
    assert.deepEqual(await stored(reopened), refreshed);
    await button(reopened, "移除密钥").click();
    await button(reopened, "确认移除").click();
    await expect(button(reopened, "确认移除")).toHaveCount(0);
    await expect(button(reopened, "移除密钥")).toHaveCount(0);
    await connect(reopened);
    const clean = await stored(reopened);
    assert(clean.privateOk && clean.channels === 0 && clean.count === 0 && !clean.chosen);
    assert.equal(stats.paid.length, 0);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("Same-key update, model refresh, two credentials, preserve other channel and remove from both stores");
    await context.close();
}
async function modelTableCheck() {
    const { context, stats } = await setup();
    const page = await context.newPage();
    // New releases arrive without capabilities, as GPT Image 2.6 did.
    const list = (...names) => names.sort().map(id => ({ id, owned_by: id.startsWith("grok") ? "xai" : "custom" }));
    const state = async () => {
        const { chosen, models } = await stored(page);
        return { chosen: chosen.split("::")[1], grok: models[0], gpt: models[1] };
    };
    let tableWorks = true;
    const reopen = async (...names) => {
        if (names.length) stats.modelsByKey = [list(...names.filter(name => name.startsWith("gpt-"))), list(...names.filter(name => name.startsWith("grok-")))];
        const calls = stats.models;
        await page.goto(CANVAS + "/create");
        if (tableWorks) await expect.poll(() => stats.models).toBe(calls + 2);
        await page.waitForTimeout(400);
        if (!tableWorks) assert.equal(stats.models, calls);
        return state();
    };
    const picker = page.locator('button[title*="YurenAPI /"]').first();
    const pick = async name => {
        await picker.click();
        await page.getByRole("option").filter({ hasText: name }).click();
        await expect(picker).toContainText(name);
    };
    for (const [key, names] of [[keys[1], grok], [keys[0], known]]) {
        stats.modelData = list(...names);
        await connect(page);
        await submitKey(page, key);
        await imported(page);
    }
    const all = [...known, ...grok];
    assert.deepEqual(await state(), { chosen: known[0], grok, gpt: known });
    // A list saved by the previous version: oldest first, gpt-image-2 by default, nothing pinned.
    await page.evaluate(async () => {
        const slot = "infinite-canvas-v1:ai_config_store";
        const prefs = JSON.parse(localStorage.getItem(slot));
        prefs.state.config.imageModel = prefs.state.config.imageModel.split("::")[0] + "::gpt-image-2";
        delete prefs.state.config.pickedImageModel;
        delete prefs.state.config.createOptions;
        localStorage.setItem(slot, JSON.stringify(prefs));
        for (const { name } of await indexedDB.databases()) {
            const db = await new Promise(resolve => { const open = indexedDB.open(name); open.onsuccess = () => resolve(open.result); });
            if (db.objectStoreNames.contains("channels")) await new Promise(resolve => {
                const rows = db.transaction("channels", "readwrite").objectStore("channels");
                rows.get("channels").onsuccess = event => {
                    for (const channel of event.target.result) channel.groups[0].models.sort((a, b) => a.name < b.name ? -1 : 1);
                    rows.put(event.target.result, "channels").onsuccess = resolve;
                };
            });
            db.close();
        }
    });
    assert.deepEqual((await state()).gpt, [...known].sort());
    assert.deepEqual(await reopen(...all), { chosen: known[0], grok, gpt: known });
    // New releases are listed first, but do not become the default before they have a score.
    const news = ["gpt-image-2.7-flare", "grok-imagine-image-3.0"];
    const withNews = { grok: [news[1], ...grok], gpt: [news[0], ...known] };
    assert.deepEqual(await reopen(...news, ...all), { chosen: known[0], ...withNews });
    // The list is grouped by key, in the same order as it was fetched.
    await picker.click();
    const rows = (await page.getByRole("option").allInnerTexts()).map(text => text.split("\n"));
    assert.deepEqual(rows.map(([name]) => name), [...withNews.grok, ...withNews.gpt]);
    assert.equal(new Set(rows.slice(0, withNews.grok.length).map(([, key]) => key)).size, 1);
    assert.equal(new Set(rows.map(([, key]) => key)).size, 2);
    await page.keyboard.press("Escape");
    const scored = [...table, { id: news[0], quality: 1300 }];
    stats.table = scored;
    assert.deepEqual(await reopen(...news, ...all), { chosen: news[0], ...withNews });
    // A picked model stays when another one is released and scored.
    await pick("gpt-image-2.5-flare");
    stats.table = [...scored, { id: "gpt-image-3", quality: 1500 }];
    const picked = { chosen: "gpt-image-2.5-flare", grok: withNews.grok, gpt: ["gpt-image-3", ...withNews.gpt] };
    assert.deepEqual(await reopen("gpt-image-3", ...news, ...all), picked);
    // Whatever the gateway stops offering is gone, and the picked model returns with it.
    assert.deepEqual(await reopen("gpt-image-2", "gpt-image-1", "grok-imagine"), { chosen: "gpt-image-2", grok: ["grok-imagine"], gpt: ["gpt-image-2", "gpt-image-1"] });
    assert.deepEqual(await reopen("gpt-image-3", ...news, ...all), picked);
    // An empty or failed answer says nothing about the models, so the saved list stays.
    stats.modelsByKey = [[], []];
    assert.deepEqual(await reopen(), picked);
    for (const status of [503, 401, "offline"]) {
        stats.status = status;
        assert.deepEqual(await reopen(), picked);
        await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    }
    stats.status = 200;
    for (const broken of [404, [], [{ id: "gpt-image-2" }]]) {
        stats.table = broken;
        tableWorks = false;
        assert.deepEqual(await reopen(...known.slice(0, 2)), picked);
    }
    tableWorks = true;
    // New scores only reorder models of the same version, and never replace a picked model.
    stats.table = table.map(row => row.id === "gpt-image-2.6-flare" ? { ...row, quality: 1450 } : row);
    const swapped = [known[1], known[0], ...known.slice(2)];
    assert.deepEqual(await reopen(...all), { chosen: "gpt-image-2.5-flare", grok, gpt: swapped });
    await page.evaluate(() => {
        const slot = "infinite-canvas-v1:ai_config_store";
        const prefs = JSON.parse(localStorage.getItem(slot));
        prefs.state.config.pickedImageModel = "";
        localStorage.setItem(slot, JSON.stringify(prefs));
    });
    assert.deepEqual(await reopen(...all), { chosen: "gpt-image-2.6-flare", grok, gpt: swapped });
    // Removing the key in use falls back to the default of the remaining one, not to an unscored model.
    await reopen(...news, ...all);
    await connect(page);
    await button(page, "移除密钥").last().click();
    await button(page, "确认移除").click();
    await expect(button(page, "确认移除")).toHaveCount(0);
    const left = await stored(page);
    assert.deepEqual([left.chosen.split("::")[1], left.models], [grok[0], [withNews.grok]]);
    assert.equal(stats.paid.length, 0);
    assert.deepEqual(stats.errors.filter(text => !/404|503|401|Failed to load/.test(text)), []);
    assert.deepEqual(leaks, []);
    pass("Order by key, version and score, saved lists from the previous version, new releases, picked models, withdrawn models, gateway failures, a broken table and key removal");
    await context.close();
}
async function rememberCheck() {
    const { context, stats } = await setup();
    stats.png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let page = await context.newPage();
    const params = () => page.getByRole("button", { name: "生成参数" });
    const picker = () => page.locator('button[title*="YurenAPI /"]').first();
    const choose = async (...labels) => {
        await params().click();
        for (const label of labels) await page.locator("[data-radix-popper-content-wrapper]").getByText(label, { exact: true }).first().click();
        await page.keyboard.press("Escape");
    };
    const reopen = async path => {
        await page.close();
        page = await context.newPage();
        await page.goto(CANVAS + path);
        await params().waitFor();
    };
    await connect(page);
    await submitKey(page);
    await imported(page);
    await expect(params()).toContainText("1:1 · 1 张");
    const { defaults } = await stored(page);
    await choose("16:9", "高", "4 张");
    await picker().click();
    await page.getByRole("option").filter({ hasText: "gpt-image-2.6-flare" }).click();
    for (const path of ["/create", "/"]) {
        await reopen(path);
        await expect(picker()).toContainText("gpt-image-2.6-flare");
        await expect(params()).toContainText("16:9 · 4 张");
    }
    // Nor does a new release with the best score touch them.
    stats.table = [...table, { id: "gpt-image-3", quality: 1600 }];
    stats.modelData = [...models, { id: "gpt-image-3", owned_by: "openai" }];
    for (let visit = 0; visit < 2; visit++) {
        await reopen("/create");
        await expect.poll(async () => (await stored(page)).models[0][0]).toBe("gpt-image-3");
        await expect(picker()).toContainText("gpt-image-2.6-flare");
        await expect(params()).toContainText("16:9 · 4 张");
    }
    // The home page shares the same memory, and canvas defaults stay as they were.
    await choose("2 张");
    await reopen("/create");
    await expect(params()).toContainText("16:9 · 2 张");
    if (report) {
        await params().click();
        await page.waitForTimeout(400);
        await snap(page, "remembered-settings");
        await page.keyboard.press("Escape");
    }
    assert.equal((await stored(page)).defaults, defaults);
    await page.locator('[contenteditable="true"]').first().fill("A lighthouse at dawn");
    await button(page, "生成").click();
    await expect.poll(() => stats.paid.length).toBe(2);
    for (const { body } of stats.paid) {
        assert.equal(body.model, "gpt-image-2.6-flare");
        assert.equal(body.quality, "high");
        const [width, height] = body.size.split("x").map(Number);
        assert(Math.abs(width / height - 16 / 9) < 0.02, body.size);
    }
    // Changing a default in settings wins over what was remembered for that option only.
    await button(page, "设置").first().click();
    await page.getByRole("tab", { name: /偏好/ }).or(page.getByRole("button", { name: /偏好/ })).first().click();
    await page.getByRole("combobox", { name: "图片张数默认值" }).click();
    await page.getByRole("option", { name: "3 张", exact: true }).click();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(params()).toContainText("16:9 · 3 张");
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("Model, size, quality and count survive reopening on both pages, reach the request, and yield to a new default in settings");
    await context.close();
}
async function keysCheck() {
    const { context, stats } = await setup();
    stats.png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    stats.table = [...table, { id: "gemini-3.1-flash-image", quality: 1257 }, { id: "gemini-3-pro-image", quality: 1246 }];
    const banana = ["gemini-3.1-flash-image", "gemini-3-pro-image"];
    stats.modelsByKey = [
        known.map(id => ({ id, owned_by: "openai" })), grok.map(id => ({ id, owned_by: "xai" })),
        ["gemini-3-pro-image", "gemini-3.1-flash-image", "gemini-3.8-flash"].map(id => ({ id, owned_by: "google" })),
    ];
    const page = await context.newPage();
    const picker = page.locator('button[title*="YurenAPI /"]').first();
    const pick = async name => {
        await picker.click();
        await page.getByRole("option").filter({ has: page.getByText(name, { exact: true }) }).click();
        await expect(picker).toContainText(name);
    };
    const prompt = page.locator('[contenteditable="true"]').first();
    const draw = async () => {
        const count = stats.paid.length;
        await prompt.fill("A red paper boat");
        await button(page, "生成").click();
        await expect.poll(() => stats.paid.length).toBe(count + 1);
        await expect(button(page, "停止")).toHaveCount(0);
        return stats.paid.at(-1);
    };
    // One key per kind of model, all kept side by side.
    for (const key of keys) {
        await connect(page);
        await submitKey(page, key);
        await imported(page);
    }
    const saved = await stored(page);
    assert.deepEqual([saved.count, saved.channels, saved.valid, saved.models], [3, 3, true, [known, grok, banana]]);
    assert.ok(saved.chosen.endsWith("::" + banana[0]));
    await picker.click();
    const labels = (await page.getByRole("option").allInnerTexts()).map(text => text.split("\n")[1]);
    assert.deepEqual([...new Set(labels)], ["YurenAPI-生图渠道", "YurenAPI-生图渠道 2", "YurenAPI-生图渠道 3"]);
    if (report) {
        await page.getByRole("option").last().scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
        await snap(page, "three-keys");
    }
    await page.keyboard.press("Escape");
    // Only one of this key's two Gemini models uses the native format.
    await button(page, "设置").first().click();
    await button(page, "模型端点").nth(2).click();
    const selector = page.getByRole("combobox", { name: banana[0] + " 请求端点" });
    await expect(selector).toHaveText("OpenAI /v1");
    await selector.click();
    await page.getByRole("option", { name: "Gemini /v1beta", exact: true }).click();
    await expect(selector).toHaveText("Gemini /v1beta");
    await expect(page.getByRole("combobox", { name: banana[1] + " 请求端点" })).toHaveText("OpenAI /v1");
    await page.keyboard.press("Escape");
    await expect(selector).toHaveCount(0);
    // Whichever model is picked, the request carries the key that offers it.
    const generations = "/v1/images/generations/async";
    for (const [model, keyIndex, path] of [
        [known[0], 0, generations], [grok[0], 1, generations], [banana[0], 2, "/v1beta/models/" + banana[0] + ":generateContent"],
        [known[1], 0, generations], [banana[1], 2, "/v1/images/generations"], [grok[1], 1, generations],
    ]) {
        await pick(model);
        const sent = await draw();
        assert.deepEqual([sent.path, sent.keyIndex], [path, keyIndex]);
        if (model !== banana[0]) assert.equal(sent.body.model, model);
        else assert.deepEqual(sent.body.generationConfig.imageConfig, { aspectRatio: "1:1", imageSize: "1K" });
    }
    // Editing a reference image follows the same rule, and so does the choice kept for the next visit.
    await pick(banana[0]);
    await page.goto(CANVAS + "/create");
    await expect(picker).toContainText(banana[0]);
    await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: Buffer.from(stats.png, "base64") });
    await page.locator('[aria-label^="查看reference"]').first().waitFor();
    const edit = await draw();
    assert.equal(edit.keyIndex, 2);
    assert.deepEqual(edit.body.contents[0].parts[1], { inlineData: { mimeType: "image/png", data: stats.png } });
    // A revoked key only affects its own models.
    stats.revoked = 2;
    await draw();
    await expect(page.getByText(/密钥|API Key/).first()).toBeVisible();
    await pick(known[0]);
    assert.equal((await draw()).keyIndex, 0);
    assert.equal(stats.paid.length, 9);
    assert((await stored(page)).privateOk);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("GPT, Grok and Banana keys side by side: every model uses its own key and endpoint, and a revoked key leaves the others working");
    await context.close();
}
async function mixedKeyCheck() {
    const { context, stats } = await setup();
    const page = await context.newPage();
    const name = "gemini-3.1-flash-image";
    const gemini = { id: name, owned_by: "custom" };
    const gpt = { id: known[0], owned_by: "openai" };
    const mixed = [gpt, gemini, { id: grok[0], owned_by: "xai" }, { id: "studio", capabilities: { image_generation: true } }];
    stats.modelsByKey = [[gpt], [gemini]];
    const selector = (id) => page.getByRole("combobox", { name: id + " 请求端点", exact: true });
    const expand = async index => {
        await button(page, "模型端点").nth(index).click();
        await expect(selector(name)).toBeVisible();
    };
    const draw = async (keyIndex, path) => {
        const count = stats.paid.length;
        await page.locator('[contenteditable="true"]').first().fill("A paper crane");
        await button(page, "生成").click();
        await expect.poll(() => stats.paid.length).toBe(count + 1);
        await expect(button(page, "停止")).toHaveCount(0);
        const sent = stats.paid.at(-1);
        assert.deepEqual([sent.keyIndex, sent.path], [keyIndex, path]);
        return sent;
    };
    await connect(page);
    await submitKey(page);
    await imported(page);
    stats.png = await drawn(page);
    // A key first seen as GPT-only can gain models from other providers.
    stats.modelsByKey[0] = mixed;
    await connect(page);
    await button(page, "更新模型").click();
    await imported(page);
    assert.deepEqual((await stored(page)).models, [[known[0], "studio", grok[0], name]]);
    await button(page, "设置").first().click();
    await expand(0);
    await expect(selector(name)).toHaveText("OpenAI /v1");
    await selector(name).press("Enter");
    await page.getByRole("option", { name: "Gemini /v1beta" }).click();
    await expect(selector(name)).toHaveText("Gemini /v1beta");
    for (const model of [known[0], "studio", grok[0]]) await expect(selector(model)).toHaveText("OpenAI /v1");
    await selector(name).scrollIntoViewIfNeeded();
    if (report) {
        await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
        await snap(page, "mixed-endpoints");
    }
    await page.keyboard.press("Escape");
    assert.equal(stats.paid.length, 0);
    // The choice survives catalog refresh, temporary removal and reimport.
    for (const rows of [[gpt], mixed]) {
        stats.modelsByKey[0] = rows;
        await connect(page);
        await submitKey(page);
        await imported(page);
    }
    await connect(page);
    await submitKey(page, keys[1]);
    await imported(page);
    await page.reload();
    await imported(page);
    assert.equal((await stored(page)).count, 2);
    assert.equal((await draw(1, "/v1/images/generations")).body.model, name);
    await page.locator('button[title*="YurenAPI /"]').first().click();
    await page.getByRole("option").filter({ has: page.getByText(name, { exact: true }) }).first().click();
    await draw(0, "/v1beta/models/" + name + ":generateContent");
    await button(page, "设置").first().click();
    await expand(1);
    await expect(selector(name)).toHaveText("OpenAI /v1");
    await expand(0);
    await expect(selector(name)).toHaveText("Gemini /v1beta");
    await selector(name).click();
    await page.getByRole("option", { name: "OpenAI /v1", exact: true }).click();
    await expect(selector(name)).toHaveText("OpenAI /v1");
    await page.keyboard.press("Escape");
    await page.reload();
    await imported(page);
    // Restoring the conversation replaces the empty page's file input.
    await expect(page.locator('img[alt^="生成结果"]')).toHaveCount(2);
    await expect(page.locator('button[title*="YurenAPI /"]').first()).toContainText(name);
    await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles({ name: "ref.png", mimeType: "image/png", buffer: Buffer.from(stats.png, "base64") });
    await page.locator('[aria-label^="查看ref"]').first().waitFor();
    const edit = await draw(0, "/v1/images/edits");
    assert(edit.multipart && edit.body.includes(name));
    assert.equal(stats.paid.length, 3);
    assert((await stored(page)).privateOk);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("Mixed key, same Gemini ID on two keys, per-model choices across removal and reimport, switch back to OpenAI editing");
    await context.close();
}
async function namesCheck() {
    const { context, stats } = await setup();
    stats.modelsByKey = [known, grok, known].map((ids, index) => ids.map(id => ({ id, owned_by: index === 1 ? "xai" : "openai" })));
    const page = await context.newPage();
    const names = () => page.locator("li p:first-child").allInnerTexts();
    const picker = page.locator('button[title*="YurenAPI /"]').first();
    // What the model list shows below each model, once per key.
    const sources = async () => {
        await page.goto(CANVAS + "/create");
        await page.waitForTimeout(600);
        await picker.click();
        const rows = await page.getByRole("option").allInnerTexts();
        await page.keyboard.press("Escape");
        return [...new Set(rows.map(text => text.split("\n")[1]))];
    };
    const rename = async (index, name) => {
        await connect(page);
        await button(page, "重命名").nth(index).click();
        await page.getByLabel("渠道名称").fill(name);
        await button(page, "保存").click();
        await expect(page.getByLabel("渠道名称")).toHaveCount(0);
        return names();
    };
    for (const key of keys) {
        await connect(page);
        await submitKey(page, key);
        await imported(page);
    }
    await connect(page);
    const defaults = ["生图渠道", "生图渠道 2", "生图渠道 3"];
    const renamed = ["公司 GPT", ...defaults.slice(1)];
    assert.deepEqual(await names(), defaults);
    await expect(page.locator("li p:nth-child(2)").first()).toHaveText(known.length + " 个生图模型 · OpenAI /v1");
    // Names with a random code from earlier versions are replaced on the next visit.
    await page.evaluate(async () => {
        for (const { name } of await indexedDB.databases()) {
            const db = await new Promise(resolve => { const open = indexedDB.open(name); open.onsuccess = () => resolve(open.result); });
            if (db.objectStoreNames.contains("channels")) await new Promise(resolve => {
                const rows = db.transaction("channels", "readwrite").objectStore("channels");
                rows.get("channels").onsuccess = event => {
                    event.target.result.forEach(({ groups: [group] }, index) => { group.name = ["", "Grok ", "GPT "][index] + "生图 " + group.id.slice(0, 5); });
                    rows.put(event.target.result, "channels").onsuccess = resolve;
                };
            });
            db.close();
        }
    });
    await connect(page);
    assert((await names()).every(name => /生图 \S{5}$/.test(name)));
    assert.deepEqual(await sources(), defaults.map(name => "YurenAPI-" + name));
    // A chosen name survives visits, updates and importing the same key again.
    assert.deepEqual(await rename(0, "  公司 GPT  "), renamed);
    if (report) await snap(page, "key-names");
    assert.deepEqual(await sources(), renamed.map(name => "YurenAPI-" + name));
    await connect(page);
    await button(page, "更新模型").first().click();
    await imported(page);
    await connect(page);
    await submitKey(page, keys[0]);
    await imported(page);
    await connect(page);
    assert.deepEqual(await names(), renamed);
    // Cancelling changes nothing, clearing restores the default, and a pasted key is never kept as a name.
    await button(page, "重命名").first().click();
    await page.getByLabel("渠道名称").fill("不保存");
    await button(page, "取消").click();
    assert.deepEqual(await names(), renamed);
    assert.deepEqual(await rename(0, ""), defaults);
    await connect(page);
    await button(page, "重命名").nth(1).click();
    await page.getByLabel("渠道名称").evaluate(field => { field.maxLength = 100; });
    await page.getByLabel("渠道名称").fill(keys[1]);
    await button(page, "保存").click();
    await expect(page.getByLabel("渠道名称")).toHaveCount(0);
    assert.deepEqual(await names(), defaults);
    const saved = await stored(page);
    assert(saved.privateOk && saved.valid);
    assert.equal(saved.count, 3);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("Keys have distinct neutral names and retain a chosen name until it is cleared");
    await context.close();
}
async function leaveCheck() {
    const { context, stats } = await setup();
    stats.png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const page = await context.newPage();
    const results = page.locator('img[alt^="生成结果"]');
    const pending = page.getByText("正在生成", { exact: false });
    const visit = async path => {
        await page.locator('a[href="' + path + '"]').first().click();
        await page.waitForURL(CANVAS + path + "**");
    };
    const start = async () => {
        const count = stats.paid.length;
        await page.locator('[contenteditable="true"]').first().fill("A small red kite");
        await button(page, "生成").click();
        await expect.poll(() => stats.paid.length).toBe(count + 1);
    };
    await connect(page);
    await submitKey(page);
    await imported(page);
    // Leaving the page must not lose the answer, whether it arrives after the return, or before it.
    for (const [index, back] of [[1, 300], [2, 3500]]) {
        stats.delay = 2500;
        await start();
        await visit("/assets");
        await page.waitForTimeout(back);
        await page.goBack();
        if (back < stats.delay) await expect(pending.first()).toBeVisible();
        await expect(results).toHaveCount(index);
        await expect(pending).toHaveCount(0);
    }
    // A failure while away is shown as well.
    stats.end = "failed";
    stats.refused = true;
    await start();
    await visit("/assets");
    await page.goBack();
    await expect(pending.first()).toBeVisible();
    await expect(pending).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByText("HTTP 400", { exact: false })).toBeVisible();
    await expect(results).toHaveCount(2);
    assert.equal(stats.paid.length, 4);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("A picture or an error that arrives after leaving the page is shown on return");
    await context.close();
}
const drawn = page => page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ink = canvas.getContext("2d");
    ink.fillStyle = "#c0392b";
    ink.fillRect(0, 0, 256, 256);
    return canvas.toDataURL("image/png").split(",")[1];
});
async function disconnectCheck() {
    const { context, stats } = await setup();
    stats.table = [...table, { id: "gemini-3.1-flash-image", quality: 1257 }];
    stats.modelsByKey = [[{ id: known[0], owned_by: "openai" }], [], [{ id: "gemini-3.1-flash-image", owned_by: "google" }]];
    const page = await context.newPage();
    const results = page.locator('img[alt^="生成结果"]');
    const pending = page.getByText("正在生成", { exact: false });
    const ready = () => page.locator('[contenteditable="true"]').first().waitFor();
    const start = async () => {
        const count = stats.paid.length;
        await page.locator('[contenteditable="true"]').first().fill("A small red kite");
        await button(page, "生成").click();
        await expect.poll(() => stats.paid.length).toBe(count + 1);
    };
    await connect(page);
    await submitKey(page);
    await imported(page);
    stats.png = await drawn(page);
    // The page can be reloaded while the gateway draws. It asks for the same picture again, once drawn.
    stats.delay = 4000;
    await start();
    await expect.poll(() => stats.asked).toBeGreaterThan(0);
    await page.reload();
    await ready();
    await expect(pending.first()).toBeVisible();
    await expect(results).toHaveCount(1, { timeout: 12000 });
    // Losing the network while waiting costs nothing but time.
    stats.delay = 500;
    await start();
    stats.offline = true;
    await page.waitForTimeout(5000);
    await expect(pending.first()).toBeVisible();
    stats.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(results).toHaveCount(2, { timeout: 2500 });
    assert.equal(stats.paid.length, 2);
    // The same goes for the picture itself.
    await context.route(CANVAS + "/task-images/media/**", route => route.abort("connectionreset"), { times: 2 });
    const { fetched } = stats;
    await start();
    await expect(results).toHaveCount(3, { timeout: 12000 });
    assert.equal(stats.fetched, fetched + 1);
    assert.equal(stats.paid.length, 3);
    const paths = () => stats.paid.splice(0).map(call => call.path.replace("/v1/images/", ""));
    assert.deepEqual(paths(), Array(3).fill("generations/async"));
    // A gateway without tasks gets the direct request, once.
    stats.noTasks = true;
    await start();
    await expect(results).toHaveCount(4);
    assert.deepEqual(paths(), ["generations"]);
    stats.noTasks = false;
    // So does a task that ends without a picture. The upstream may refuse to give data, or only
    // give a link that the page can show but not read.
    let shown = 4;
    for (const [end, answer, direct] of [["failed", "strict", 1], ["unknown", "strict", 2], ["unknown", "link", 1]]) {
        Object.assign(stats, { end, strict: false, link: false, [answer]: true });
        await start();
        await expect(results).toHaveCount(++shown, { timeout: 12000 });
        assert.deepEqual(paths(), ["generations/async", ...Array(direct).fill("generations")]);
    }
    // A prompt that breaks the rules is not sent again.
    Object.assign(stats, { end: "failed", banned: true });
    await start();
    await expect(page.getByText("可能违反内容政策", { exact: false })).toBeVisible({ timeout: 12000 });
    assert.deepEqual(paths(), ["generations/async"]);
    assert.equal(await results.evaluateAll((all, files) => all.filter(image => image.src.startsWith(files) && image.naturalWidth === 256).length, FILES), 1);
    assert(stats.errors.splice(0).every(text => text.includes(FILES)));
    Object.assign(stats, { end: undefined, link: false, strict: false, banned: false });
    // If the submission itself is cut, it may have been accepted: say so and do not send it again.
    stats.cut = true;
    await start();
    await expect(page.getByText("提交时网络中断", { exact: false })).toBeVisible();
    await page.waitForTimeout(1500);
    assert.deepEqual(paths(), ["generations/async"]);
    stats.cut = false;
    // Two tabs with the same conversation wait for the same task, and keep one picture.
    const kept = () => page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open("infinite-canvas-v1");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const count = request.result.transaction("image_files").objectStore("image_files").count();
            count.onsuccess = () => { request.result.close(); resolve(count.result); };
        };
    }));
    const files = await kept();
    stats.delay = 4000;
    await start();
    const second = await context.newPage();
    await second.goto(page.url());
    await expect(second.getByText("正在生成", { exact: false }).first()).toBeVisible();
    for (const tab of [page, second]) await expect(tab.locator('img[alt^="生成结果"]')).toHaveCount(shown + 1, { timeout: 15000 });
    assert.equal(await kept(), files + 1);
    assert.deepEqual(paths(), ["generations/async"]);
    await second.close();
    // Canvas nodes recover in the same way.
    await page.goto(CANVAS + "/canvas");
    await button(page, "新建画布").first().click();
    await page.waitForURL(/\/canvas\/.+/);
    await page.setViewportSize({ width: 1360, height: 1400 });
    await page.locator('[data-canvas-action="create:image"]').click();
    const node = page.locator("[data-node-id]").first();
    const draw = async () => {
        const count = stats.paid.length;
        const prompt = page.locator('div[role="textbox"][contenteditable="true"]').first();
        await prompt.click();
        await page.keyboard.type("a red kite");
        await button(page, "生成").last().click();
        await expect.poll(() => stats.paid.length).toBe(count + 3);
    };
    stats.delay = 5000;
    await draw();
    const tasks = stats.tasks.size;
    await page.waitForTimeout(1500);
    await page.reload();
    await node.waitFor();
    await expect(node.locator("img").first()).toBeVisible({ timeout: 15000 });
    assert.equal(stats.tasks.size, tasks);
    assert.equal(stats.paid.length, 3);
    // Also if the picture has arrived, but the canvas was not saved again yet.
    stats.delay = 0;
    await page.locator('[data-canvas-action="create:image"]').click();
    await draw();
    await expect(page.locator("[data-node-id] img[src^=blob]")).toHaveCount(2, { timeout: 12000 });
    await page.reload();
    await expect(page.locator("[data-node-id] img[src^=blob]")).toHaveCount(2);
    await expect(page.locator("[data-node-id]").getByText("生成中")).toHaveCount(0);
    assert.equal(stats.paid.length, 6);
    if (report) await snap(page, "canvas-recovered");
    // Stopping cancels what has not started, and the canvas is free again either way.
    for (const queued of [true, false]) {
        await page.locator('[data-canvas-action="create:image"]').click();
        stats.queued = queued;
        stats.delay = 60000;
        const { cancelled } = stats;
        const count = stats.paid.length;
        await page.locator('div[role="textbox"][contenteditable="true"]').first().click();
        await page.keyboard.type("a blue kite");
        await button(page, "生成").last().click();
        await expect.poll(() => stats.paid.length).toBe(count + 3);
        await page.waitForTimeout(500);
        await button(page, "停止生成").last().click();
        await page.getByRole("button", { name: "停止", exact: true }).click();
        await expect.poll(() => stats.cancelled).toBe(cancelled + 3);
        await expect(button(page, "停止生成")).toHaveCount(0);
        await expect(page.getByText("无法连接本地程序", { exact: false })).toHaveCount(0);
    }
    stats.queued = false;
    // Banana has no tasks: after a reload the page says that it cannot know.
    await connect(page);
    await submitKey(page, keys[2]);
    await imported(page);
    stats.delay = 3000;
    await start();
    assert.equal(stats.paid.at(-1).path, "/v1/images/generations");
    assert.equal(stats.paid.at(-1).body.model, "gemini-3.1-flash-image");
    await page.reload();
    await ready();
    await expect(page.getByText("无法确认这张图片的结果", { exact: false })).toBeVisible();
    assert.equal(stats.paid.length, 13);
    assert((await stored(page)).privateOk);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("Pictures survive reloads, lost networks and reopened canvases without a second request; failed tasks, older gateways, cut submissions and Banana are handled");
    await context.close();
}
async function directCheck() {
    const { context, stats } = await setup();
    const page = await context.newPage();
    await page.clock.install();
    const results = page.locator('img[alt^="生成结果"]');
    const start = async () => {
        await page.locator('[contenteditable="true"]').first().fill("A small red kite");
        await button(page, "生成").click();
    };
    const paths = () => stats.paid.splice(0).map(call => call.path.replace("/v1/images/", ""));
    // Without the forwarding a finished task picture could not be fetched, so no task is started.
    stats.unforwarded = true;
    await connect(page);
    await submitKey(page);
    await imported(page);
    stats.png = await drawn(page);
    await start();
    await expect(results).toHaveCount(1);
    assert.deepEqual(paths(), ["generations"]);
    // Canvas nodes only show stored pictures, and open a link on a double click.
    stats.link = true;
    await page.goto(CANVAS + "/canvas");
    await button(page, "新建画布").first().click();
    await page.waitForURL(/\/canvas\/.+/);
    await page.setViewportSize({ width: 1360, height: 1400 });
    await page.locator('[data-canvas-action="create:image"]').click();
    await page.locator('div[role="textbox"][contenteditable="true"]').first().click();
    await page.keyboard.type("a red kite");
    await button(page, "生成").last().click();
    const node = page.locator('[data-node-id] [title="双击查看图片"]').first();
    await expect(node).toBeVisible();
    await page.reload();
    await expect(node).toBeVisible();
    assert.equal(await page.getByText(/未完成|无法/).count(), 0);
    assert.deepEqual(paths(), Array(3).fill("generations"));
    assert(stats.errors.splice(0).every(text => text.includes(FILES)));
    // A gateway that draws but cannot store is given a minute, and is not asked again on this page.
    Object.assign(stats, { unforwarded: false, link: false, unsaved: true });
    await page.goto(CANVAS + "/create");
    await start();
    await expect.poll(() => stats.asked).toBeGreaterThan(1);
    await page.clock.fastForward(50000);
    const { asked } = stats;
    await expect.poll(() => stats.asked, { timeout: 12000 }).toBeGreaterThan(asked + 1);
    assert.deepEqual(paths(), ["generations/async"]);
    await page.clock.fastForward(15000);
    await expect(results).toHaveCount(1, { timeout: 12000 });
    await start();
    await expect(results).toHaveCount(2);
    assert.deepEqual(paths(), ["generations", "generations"]);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    await expect(results.first()).toHaveAttribute("src", /^blob:/);
    pass("Without forwarding, or if the gateway cannot store pictures, they are drawn directly; links are kept as they were");
    await context.close();
}
async function failureCheck() {
    const { context, stats } = await setup();
    const page = await context.newPage();
    await connect(page);
    await submitKey(page);
    await imported(page);
    const old = await stored(page);
    await connect(page);
    const warning = page.locator("form [role=alert]");
    const failures = [[401, "401"], [403, "403"], [429, "429"], [503, "服务返回异常"], ["offline", "无法连接"], ...(webkit ? [] : [[302, "无法连接"]]), [200, "没有可用"], ["hang", "超时"]];
    stats.modelData = noise;
    await page.evaluate(() => {
        const original = AbortSignal.timeout.bind(AbortSignal);
        AbortSignal.timeout = ms => original(ms === 20_000 ? 250 : ms);
    });
    for (const [status, hint] of failures) {
        stats.status = status;
        const calls = stats.models;
        await submitKey(page, keys[1]);
        await expect(warning).toContainText(hint);
        await expect(button(page, "重试导入")).toBeVisible();
        assert.equal(stats.models, calls + 1);
        assert.deepEqual(await stored(page), old);
        inspect(await page.locator("body").innerText(), "api-error");
    }
    pass("401/403/429/503, network error, redirect denied, no compatible models, simulated 20s timeout and safe errors");
    stats.status = 200;
    stats.modelData = [{ id: "gpt-image-1.5" }];
    await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
            if (window.failAt && name.startsWith("infinite-canvas-v1:" + window.failAt)) throw new DOMException("Full", "QuotaExceededError");
            return write.call(this, name, value);
        };
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
            if (window.failAt === "idb" && this.name === "channels") throw new DOMException("Full", "QuotaExceededError");
            return put.apply(this, args);
        };
    });
    for (const failure of ["yuren-key:", "idb", "ai_config_store"]) {
        await page.evaluate(mode => { window.failAt = mode; }, failure);
        const calls = stats.models;
        await submitKey(page, keys[1]);
        await expect.poll(() => stats.models).toBe(calls + 1);
        await expect(warning).toContainText("无法保存");
        await expect(button(page, "重试导入")).toBeEnabled();
        assert.deepEqual(await stored(page), old);
    }
    // An endpoint update must roll back even if the metadata write succeeded
    // before the preferences write failed.
    await button(page, "模型端点").first().click();
    const selector = page.getByRole("combobox", { name: known[0] + " 请求端点" });
    for (const failure of ["ai_config_store", "idb"]) {
        await page.evaluate(mode => { window.failAt = mode; }, failure);
        await selector.click();
        await page.getByRole("option", { name: "Gemini /v1beta" }).click();
        await expect(page.locator("li [role=alert]")).toContainText("无法保存");
        await expect(selector).toHaveText("OpenAI /v1");
    }
    await page.evaluate(() => { window.failAt = null; });
    await submitKey(page, keys[1]);
    await imported(page);
    const updated = await stored(page);
    assert.equal(updated.count, 2);
    assert(updated.privateOk && updated.valid && updated.chosen.endsWith("::gpt-image-1.5"));
    assert.equal(stats.paid.length, 0);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("localStorage secret and preference failures, IndexedDB failure, rollback and successful retry");
    await context.close();
}

async function messageCheck() {
    const fixture = await setup();
    const { context, stats } = fixture;
    if (mainDist) {
        const main = await prepare(fixture);
        stats.status = 403;
        let popup = await handoff(main);
        await expect(at(main, "canvas-status")).toContainText("未完成");
        await expect(popup.getByRole("alert")).toContainText("403");
        const denied = await stored(popup);
        assert.equal(denied.count, 0);
        assert(denied.detached);
        await popup.close();
        stats.status = "hang";
        popup = await handoff(main);
        await expect.poll(() => stats.models).toBe(2);
        await at(main, "import-canvas").click();
        await expect(popup.getByRole("alert")).toContainText("连接已结束");
        assert((await stored(popup)).detached);
        await popup.close();
        stats.status = 200;
        popup = await handoff(main);
        await imported(popup);
        assert.equal(stats.creates, 1);
        assert.equal(stats.models, 3);
        assert.equal(stats.paid.length, 0);
        await popup.close();
        pass("Failure and cancellation allow retry with the same key; only one dashboard key created");
    }
    const calls = stats.models;
    const opener = await context.newPage();
    await opener.goto(SITE + "/dashboard");
    await opener.evaluate(canvas => {
        window.challenges = [];
        window.results = [];
        addEventListener("message", e => {
            if (e.origin !== canvas || e.source !== window.current) return;
            if (e.data?.type === "yuren.canvas.ready") window.challenges.push(e.data);
            if (e.data?.type === "yuren.canvas.result") window.results.push(e.data);
        });
    }, CANVAS);
    const openChallenge = async (number) => {
        const ready = opener.waitForEvent("popup");
        await opener.evaluate(canvas => { window.current = window.open(canvas + "/connect", "_blank"); }, CANVAS);
        const child = await ready;
        await opener.waitForFunction(n => window.challenges.length === n, number);
        return child;
    };
    const send = async (n, patch = {}, duplicate = false) => opener.evaluate(({ n, canvas, key, patch, duplicate }) => {
        const envelope = { ...window.challenges[n], type: "yuren.canvas.import", key, platform: "openai", groupName: "Studio", ...patch };
        window.current.postMessage(envelope, canvas);
        if (duplicate) window.current.postMessage(envelope, canvas);
    }, { n, canvas: CANVAS, key: keys[0], patch, duplicate });
    const child = await openChallenge(1);
    const challenge = await opener.evaluate(() => window.challenges[0]);
    assert(!await child.evaluate(() => performance.getEntriesByType("resource").some(r => /\/(layout|project|mermaid)-/.test(r.name))));
    pass("Import page opens before editor, project and diagram scripts");
    const ttl = await child.evaluate(exp => exp - Date.now(), challenge.expiresAt);
    assert(ttl > 115000 && ttl <= 120000);
    assert.equal(challenge.version, 1);
    assert.match(challenge.nonce, /^[0-9a-f-]{36}$/);
    await child.evaluate(({ challenge, key, site }) => {
        const data = { ...challenge, type: "yuren.canvas.import", key, platform: "openai", groupName: "Untrusted" };
        for (const [source, origin] of [[window, site], [window.opener, "https://yurenapi.cn.example.org"], [null, site]]) {
            dispatchEvent(new MessageEvent("message", { source, origin, data }));
        }
    }, { challenge, key: keys[1], site: SITE });
    for (const bad of [{ version: 2 }, { expiresAt: Date.now() - 10 }, { nonce: randomUUID() }, { platform: "unknown" }, { baseUrl: "https://example.org" }, { groupName: null }, { key: "" }]) await send(0, bad);
    await child.getByRole("status").filter({ hasText: "正在等待" }).waitFor();
    assert.equal(stats.models, calls);
    await send(0, {}, true);
    await imported(child);
    await opener.waitForFunction(() => window.results.length === 1);
    assert.equal(stats.models, calls + 1);
    const handoffState = await stored(child);
    assert(handoffState.detached);
    assert.deepEqual(handoffState.models, [[...known, ...grok]], "A platform hint must not narrow a key's authorized catalog");
    await child.close();
    const next = await openChallenge(2);
    const challenge2 = await opener.evaluate(() => window.challenges[1]);
    assert.notEqual(challenge.nonce, challenge2.nonce);
    await send(0);
    await next.getByRole("status").filter({ hasText: "正在等待" }).waitFor();
    await next.evaluate(exp => { Date.now = () => exp + 1; }, challenge2.expiresAt);
    await send(1);
    await expect(next.getByRole("alert")).toContainText("连接已结束");
    assert((await stored(next)).detached);
    assert.equal(stats.models, calls + 1);
    assert.equal(stats.paid.length, 0);
    assert.deepEqual(leaks, []);
    assert.deepEqual(stats.errors, []);
    pass("Verified 120s challenge, wrong source and origin, malformed messages, duplicates, previous nonce and expiry");
    await context.close();
}

async function canvasCheck() {
    const { context, stats } = await setup();
    const page = await context.newPage();
    if (process.env.CANVAS_LIVE !== "1") {
        await page.goto(CANVAS + "/connect?baseUrl=https%3A%2F%2Fexample.org&apiKey=DISABLED#api_key=DISABLED");
        await page.locator("#yuren-key").waitFor();
        assert.equal(page.url(), CANVAS + "/connect");
        assert.equal(stats.models, 0);
        assert.equal((await stored(page)).count, 0);
    }
    await connect(page);
    await submitKey(page);
    await imported(page);
    await page.goto(CANVAS + "/create?run=1&prompt=Do%20not%20submit");
    await page.locator('[contenteditable="true"]').first().waitFor();
    await page.waitForURL(CANVAS + "/create?session=*");
    assert.equal(stats.paid.length, 0);
    await page.goto(CANVAS + "/canvas");
    await button(page, "新建画布").first().click();
    await page.waitForURL(CANVAS + "/canvas/*");
    const nodes = page.locator("[data-node-id]");
    const action = name => page.locator('[data-canvas-action="' + name + '"]');
    await action("create:text").click();
    await expect(nodes).toHaveCount(1);
    await action("create:image").click();
    await expect(nodes).toHaveCount(2);
    await action("builtin:undo").click();
    await expect(nodes).toHaveCount(1);
    await action("builtin:redo").click();
    await expect(nodes).toHaveCount(2);
    const ids = await nodes.evaluateAll(items => items.map(x => x.dataset.nodeId).sort());
    await page.getByText("已保存", { exact: true }).first().waitFor();
    await snap(page, "canvas-project");
    await page.reload();
    await expect(nodes).toHaveCount(2);
    assert.deepEqual(await nodes.evaluateAll(items => items.map(x => x.dataset.nodeId).sort()), ids);
    const url = page.url();
    await connect(page);
    await button(page, "移除密钥").click();
    await button(page, "确认移除").click();
    await expect(button(page, "确认移除")).toHaveCount(0);
    await page.goto(url);
    await expect(nodes).toHaveCount(2);
    assert.equal((await stored(page)).count, 0);
    assert.equal(stats.paid.length, 0);
    assert.deepEqual(stats.errors, []);
    assert.deepEqual(leaks, []);
    pass("URL autostart blocked, real canvas project, text/image nodes, undo/redo, reload and retention after credential removal");
    await context.close();
}

async function run(mobile) {
    const fixture = await setup({ mobile, lang: mobile ? "en" : "zh" });
    const { context, stats } = fixture;
    stats.modelData = models.filter(row => row.owned_by !== (mobile ? "openai" : "xai"));
    let page;
    if (mainDist) {
        const main = await prepare(fixture, mobile);
        await snap(main, mobile ? "dashboard-mobile-en" : "dashboard-zh");
        page = await handoff(main);
        await page.waitForURL(CANVAS + "/create**");
        await expect(at(main, "canvas-status")).toContainText(mobile ? "saved" : "已保存");
    } else {
        page = await context.newPage();
        await connect(page);
        await submitKey(page, keys[Number(mobile)]);
        await imported(page);
    }
    const state = await stored(page);
    assert(state.privateOk && state.fits && state.detached && state.valid);
    assert.equal(state.channels, 1);
    assert.equal(state.count, 1);
    assert.deepEqual(state.models, [mobile ? grok : known]);
    assert.equal(stats.paid.length, 0);
    assert.equal(stats.models, 1);
    await snap(page, mobile ? "canvas-mobile" : "canvas-desktop");
    pass((mobile ? "Mobile Grok" : "Desktop OpenAI") + " import, model filtering, storage and no paid calls");
    await page.reload();
    await page.locator('[contenteditable="true"]').first().waitFor();
    assert.equal((await stored(page)).chosen, state.chosen);
    // Opening any page except the import page checks for new models once.
    await expect.poll(() => stats.models).toBe(2);
    await testImageCalls(page, stats, mobile);
    assert.equal(leaks.length, 0);
    assert.deepEqual(stats.errors, []);
    await context.close();
}
try {
    await mixedKeyCheck();
    await run(false);
    await run(true);
    await manualCheck();
    await modelTableCheck();
    await rememberCheck();
    await keysCheck();
    await namesCheck();
    await leaveCheck();
    await disconnectCheck();
    await directCheck();
    await failureCheck();
    await messageCheck();
    await canvasCheck();
    assert.deepEqual(leaks, []);
    if (report) writeFileSync(join(report, "browser-check.json"), JSON.stringify({ checks, leaks, simulated: true, liveCanvas: live, verifiedAssets: assets.size, dashboardFixture: Boolean(mainDist) }, null, 2));
} catch (error) {
    let message = error.message;
    for (const secret of keys) message = message.replaceAll(secret, "[redacted]");
    console.error(message.slice(0, 1200), error.stack?.split("\n").filter(line => line.includes("browser-check.mjs")).slice(-4));
    for (const context of opened) for (const page of context.pages()) {
        const summary = await page.locator("body").innerText({ timeout: 1500 }).catch(() => "");
        inspect(summary, "visible-error");
        if (!leaks.length) console.error(new URL(page.url()).pathname, summary.slice(-280));
    }
    process.exitCode = 1;
} finally {
    for (const context of opened) await context.close().catch(() => {});
    await browser.close();
}
