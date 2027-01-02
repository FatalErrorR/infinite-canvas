import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, BookOpen, ChevronDown, KeyRound, LoaderCircle, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { imageEndpoint, ImportError, importErrors, YUREN_ORIGIN } from "@infinite-canvas/model-runtime/yuren-images";
import { CANVAS_ORIGIN } from "@workbench/services/channels/browser";
import { receiveYurenKey } from "@workbench/services/channels/handoff";
import { importYurenKey, refreshYurenKey, removeYurenKey, renameYurenKey, setYurenEndpoint } from "@workbench/services/channels/yuren";
import { stageCreateDraft } from "@workbench/services/create/draft";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";

export function YurenGuideLink() {
    return <a href="/connect/guide" target="_blank" rel="noopener noreferrer"
        className="inline-flex min-h-9 items-center gap-1.5 rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring">
        <BookOpen aria-hidden className="size-4" />即刻接入教程<span className="sr-only">（新窗口打开）</span>
    </a>;
}

export function YurenChannels({ connect = false, signal }: { connect?: boolean; signal?: AbortSignal }) {
    const navigate = useNavigate();
    const channels = useConfigStore((state) => state.config.channels);
    const secure = location.origin === CANVAS_ORIGIN && window.isSecureContext;
    const [state, setState] = useState(connect && secure && window.opener ? "waiting" : "");
    const [error, setError] = useState("");
    const [opening, setOpening] = useState("");
    const [confirm, setConfirm] = useState("");
    const [editing, setEditing] = useState("");
    const [expanded, setExpanded] = useState("");
    const [endpointError, setEndpointError] = useState<{ channel: string; model: string; message: string }>();
    const input = useRef<HTMLInputElement>(null);
    const handoff = useRef<(() => void) | undefined>(undefined);
    const page = useRef<AbortController | null>(null);

    const success = ({ count, model }: { count: number; model: string }) => {
        if (input.current) input.current.value = "";
        setState("");
        useConfigStore.setState({ isConfigOpen: false, configModel: null, shouldPromptContinue: false });
        stageCreateDraft({ type: "image", files: [] });
        const message = "已导入 " + count + " 个生图模型，当前使用 " + model;
        if (connect) setOpening(message);
        void navigate("/create", { replace: connect });
        toast.success(message, workbenchMessageOptions.success);
    };

    useEffect(() => {
        const controller = new AbortController();
        page.current = controller;
        // React's development remount must not issue two challenges.
        if (connect && secure) queueMicrotask(() => {
            if (controller.signal.aborted) return;
            handoff.current = receiveYurenKey(() => setState("importing"), success, (reason) => {
                setState("");
                setError(reason.message);
            });
        });
        return () => {
            controller.abort();
            handoff.current?.();
        };
        // Each opening owns exactly one handoff.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    async function run(id: string, action: (signal: AbortSignal) => Promise<Awaited<ReturnType<typeof importYurenKey>> | void>, done = "", model?: string) {
        if (state || !page.current) return;
        const active = signal ? AbortSignal.any([signal, page.current.signal]) : page.current.signal;
        setError("");
        setEndpointError(undefined);
        setState(id);
        try {
            const result = await action(active);
            if (active.aborted) return;
            if (result) success(result);
            else {
                setConfirm("");
                setEditing("");
                toast.success(done, workbenchMessageOptions.success);
            }
        } catch (reason) {
            if (active.aborted) return;
            const message = reason instanceof ImportError ? reason.message : importErrors.storage;
            if (model) setEndpointError({ channel: expanded, model, message });
            else setError(message);
        } finally {
            if (!active.aborted) setState("");
        }
    }

    if (opening) return <div role="status" className="space-y-3">
        <p className="break-words font-medium">{opening}</p>
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />正在打开图片创作…</p>
    </div>;
    const busy = Boolean(state);
    return <section className="mx-auto w-full max-w-2xl space-y-6" aria-label="YurenAPI 生图渠道">
        <header className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
                <h2 className="flex items-center gap-2 text-lg font-semibold"><KeyRound className="size-5" />连接 YurenAPI</h2>
                {!busy && <YurenGuideLink />}
            </div>
            <p className="text-sm leading-6 text-muted-foreground">使用生图分组的 API Key 获取可用模型。导入不会生成图片或消耗生图额度。</p>
        </header>
        {!secure ? <p role="alert" className="text-sm">请通过 <a className="underline" href={CANVAS_ORIGIN + "/connect"}>Canvas 正式 HTTPS 站点</a> 连接。</p>
            : state === "waiting" || state === "importing" ? <div className="space-y-4">
                <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" />
                    {state === "waiting" ? "正在等待 YurenAPI 发送密钥…" : "正在验证密钥并获取生图模型…"}</p>
                <Button variant="outline" onClick={() => { handoff.current?.(); setState(""); }}>取消并手动输入</Button>
            </div> : <form className="space-y-3" autoComplete="off" onSubmit={(event) => {
                event.preventDefault();
                void run("manual", (active) => importYurenKey(input.current?.value ?? "", {}, active));
            }}>
                <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
                    <label htmlFor="yuren-key" className="font-medium">API Key</label>
                    <span className="text-xs text-muted-foreground">{YUREN_ORIGIN}</span>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                    <Input id="yuren-key" ref={input} type="password" required readOnly={busy} autoComplete="off" autoCapitalize="off" spellCheck={false}
                        onChange={() => setError("")} placeholder="粘贴 YurenAPI 生图密钥" aria-describedby="key-notice" className="h-10 min-w-0 flex-1" />
                    <Button type="submit" disabled={busy} className="h-10">
                        {state === "manual" ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                        {state === "manual" ? "正在获取模型…" : error && input.current?.value ? "重试导入" : "导入并开始创作"}
                    </Button>
                </div>
                {error && <p role="alert" className="text-sm leading-6 text-destructive">{error}</p>}
            </form>}
        <p id="key-notice" className="rounded-xl bg-muted/60 p-4 text-xs leading-5 text-muted-foreground">
            密钥以明文保存在此浏览器中，退出 YurenAPI 后仍可用。请勿在共享设备上导入。可在「设置 → 生图渠道」移除本机副本，或在
            <a href={YUREN_ORIGIN + "/keys"} target="_blank" rel="noopener noreferrer" className="mx-1 underline underline-offset-2">YurenAPI 密钥管理</a>撤销密钥。
        </p>
        {secure && channels.length > 0 && <div>
            <h3 className="mb-2 text-sm font-medium">此浏览器已保存的渠道</h3>
            <ul className="divide-y">
                {channels.map((channel) => {
                    const group = channel.groups[0];
                    const betaCount = group.models.filter((model) => imageEndpoint(group, model.name) === "v1beta").length;
                    const showEndpoints = expanded === channel.id && editing !== channel.id && confirm !== channel.id;
                    return <li key={channel.id} className="flex flex-wrap items-center gap-3 py-3">
                        {editing === channel.id ? <form className="flex min-w-0 flex-1 basis-full items-center gap-2" onSubmit={(event) => {
                            event.preventDefault();
                            const name = String(new FormData(event.currentTarget).get("name"));
                            void run(channel.id, () => renameYurenKey(channel.id, name), "名称已保存。");
                        }}>
                            <Input name="name" autoFocus autoComplete="off" defaultValue={group.name} maxLength={30} aria-label="渠道名称" placeholder="生图渠道" className="h-8 min-w-0 flex-1" />
                            <Button type="submit" size="sm" disabled={busy}>保存</Button>
                            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing("")}>取消</Button>
                        </form> : <div className="min-w-0 flex-1 basis-40">
                            <p className="break-words text-sm font-medium [overflow-wrap:anywhere]">{group.name}</p>
                            <p className="mt-1 text-xs text-muted-foreground">{group.hasApiKey
                                ? group.models.length + " 个生图模型 · " + (betaCount ? betaCount + " 个使用 /v1beta" : "OpenAI /v1")
                                : "缺少密钥，请移除此渠道并重新导入"}</p>
                        </div>}
                        {editing !== channel.id && <div className="flex flex-wrap items-center gap-1">
                            {confirm === channel.id ? <>
                                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm("")}>取消</Button>
                                <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void run(channel.id, () => removeYurenKey(channel.id), "此设备上的密钥和渠道已移除，作品已保留。")}>确认移除</Button>
                            </> : <>
                                <Button type="button" size="sm" variant="outline" disabled={busy || !group.hasApiKey} aria-expanded={showEndpoints}
                                    aria-controls={showEndpoints ? "endpoints-" + channel.id : undefined} onClick={() => setExpanded(showEndpoints ? "" : channel.id)}>
                                    模型端点<ChevronDown className={showEndpoints ? "size-4 rotate-180" : "size-4"} />
                                </Button>
                                <Button type="button" size="icon-sm" variant="ghost" aria-label="重命名" title="重命名" disabled={busy} onClick={() => setEditing(channel.id)}><Pencil className="size-4" /></Button>
                                <Button type="button" size="sm" variant="ghost" aria-label="更新模型" title="更新模型" className="max-[390px]:size-8 max-[390px]:p-0"
                                    disabled={busy || !group.hasApiKey} onClick={() => void run(channel.id, (active) => refreshYurenKey(channel, active))}>
                                    <RefreshCw className={state === channel.id ? "size-4 animate-spin" : "size-4"} /><span className="max-[390px]:hidden">更新模型</span>
                                </Button>
                                <Button type="button" size="icon-sm" variant="ghost" aria-label="移除密钥" title="移除密钥" disabled={busy} onClick={() => setConfirm(channel.id)}><Trash2 className="size-4" /></Button>
                            </>}
                        </div>}
                        {showEndpoints && <div id={"endpoints-" + channel.id} className="min-w-0 basis-full rounded-xl border bg-muted/20 px-3 py-2">
                            <p className="py-1 text-xs leading-5 text-muted-foreground">默认使用 OpenAI /v1。需要 Gemini 原生格式时，选择 /v1beta。设置自动保存，只对这把密钥下的所选模型生效。</p>
                            <div className="divide-y">
                                {group.models.map(({ name }) => <div key={name} className="flex flex-wrap items-center justify-between gap-2 py-2">
                                    <span className="min-w-0 flex-1 basis-32 text-sm [overflow-wrap:anywhere]">
                                        {name}
                                        {endpointError?.channel === channel.id && endpointError.model === name &&
                                            <span role="alert" className="mt-1 block text-xs leading-5 text-destructive">{endpointError.message}</span>}
                                    </span>
                                    <Select value={imageEndpoint(group, name)} disabled={busy} onValueChange={(endpoint) => {
                                        if (endpoint === "v1" || endpoint === "v1beta") {
                                            void run("endpoint", () => setYurenEndpoint(channel.id, name, endpoint), "模型端点已保存。", name);
                                        }
                                    }}>
                                        <SelectTrigger aria-label={name + " 请求端点"} className="w-full bg-background sm:w-40"><SelectValue /></SelectTrigger>
                                        <SelectContent align="end">
                                            <SelectItem value="v1">OpenAI /v1</SelectItem>
                                            <SelectItem value="v1beta">Gemini /v1beta</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>)}
                            </div>
                        </div>}
                    </li>;
                })}
            </ul>
        </div>}
    </section>;
}

export function YurenConnectPage() {
    return <main className="h-dvh overflow-y-auto bg-background px-4 py-8 text-foreground sm:py-20">
        <div className="mx-auto max-w-xl">
            <Link to="/" className="mb-6 inline-flex items-center gap-2 text-base font-semibold">
                <span className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />无限画布
            </Link>
            <div className="rounded-2xl border bg-card p-5 shadow-sm sm:p-8">
                <YurenChannels connect />
            </div>
            <Link to="/create" className="mt-5 inline-block text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">返回图片创作</Link>
        </div>
    </main>;
}
