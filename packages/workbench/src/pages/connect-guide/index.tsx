import { ArrowRight, ArrowUpRight, ChevronDown, ChevronRight, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { YUREN_ORIGIN } from "@infinite-canvas/model-runtime/yuren-images";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import startLight from "./start-light.webp";
import startDark from "./start-dark.webp";
import selectLight from "./select-light.webp";
import selectDark from "./select-dark.webp";
import sendLight from "./send-light.webp";
import sendDark from "./send-dark.webp";

const steps = [
    {
        title: "开始接入",
        description: <>登录 YurenAPI，在仪表盘的「即刻接入」中点击<strong>「开始接入」</strong>。若弹出教程，先选<strong>「Canvas 生图」</strong>，再点「去选分组」。</>,
        image: { light: startLight, dark: startDark },
        alt: "仪表盘的「开始接入」按钮位于即刻接入卡片底部",
    },
    {
        title: "生成密钥",
        description: <>在<strong>「Canvas 生图」</strong>选择服务分组，确认密钥名称，点击<strong>「生成 API Key」</strong>。</>,
        image: { light: selectLight, dark: selectDark },
        alt: "选择 Canvas 生图后可选择服务分组、修改密钥名称，右下角是「生成 API Key」按钮",
    },
    {
        title: "导入画布",
        description: <>点击<strong>「导入到 Canvas」</strong>。密钥验证通过后，新窗口会打开图片创作页并选好模型。</>,
        image: { light: sendLight, dark: sendDark },
        alt: "密钥生成后，「导入到 Canvas」在「复制 API Key」左侧",
    },
];

export function Component() {
    const theme = useThemeStore((state) => state.baseTheme);
    return <main className="h-dvh overflow-y-auto bg-background text-foreground">
        <title>YurenAPI 即刻接入教程 · 无限画布</title>
        <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-background px-4 py-3 sm:px-6">
            <Link to="/" className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold sm:text-base">
                <span aria-hidden className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />无限画布
            </Link>
            <Button size="sm" asChild>
                <a href={YUREN_ORIGIN + "/dashboard"} target="_blank" rel="noopener noreferrer">
                    打开 YurenAPI 仪表盘<ArrowUpRight aria-hidden />
                </a>
            </Button>
        </header>
        <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-8 sm:py-10">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 sm:mb-7">
                <div>
                    <h1 className="text-balance text-xl font-semibold tracking-tight sm:text-3xl">从 YurenAPI 导入生图密钥</h1>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">选择步骤查看操作示例。导入只获取可用模型，不消耗生图额度。</p>
                </div>
                <Button asChild variant="link" className="has-[>svg]:px-0">
                    <Link to="/connect">已有生图密钥？手动导入<ArrowRight aria-hidden /></Link>
                </Button>
            </div>
            <ol className="relative grid grid-cols-3 gap-1 md:grid-cols-2 md:grid-rows-3 md:gap-x-8 md:gap-y-2" aria-label="即刻接入步骤">
                {steps.map((step, index) => (
                    <li key={step.title} className="group contents">
                        <input type="radio" name="guide-step" id={"step-" + index} defaultChecked={index === 0} className="peer sr-only" />
                        <label htmlFor={"step-" + index} className="row-start-1 flex cursor-pointer items-center justify-center gap-1 rounded-xl border border-transparent py-2.5 text-xs transition-colors hover:bg-muted/60 peer-checked:border-border peer-checked:bg-card peer-focus-visible:ring-2 peer-focus-visible:ring-ring sm:gap-3 sm:text-base md:col-start-1 md:row-auto md:justify-start md:p-5">
                            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium text-muted-foreground group-has-checked:bg-primary group-has-checked:text-primary-foreground sm:size-7 sm:text-sm">{index + 1}</span>
                            <span>
                                <span className="font-semibold">{step.title}</span>
                                <span className="mt-2 hidden text-sm leading-6 text-muted-foreground md:block [&_strong]:font-medium [&_strong]:text-foreground">{step.description}</span>
                            </span>
                            <ChevronRight aria-hidden className="ml-auto hidden size-4 shrink-0 text-muted-foreground md:block" />
                        </label>
                        <div className="col-span-full row-start-2 hidden min-w-0 peer-checked:grid md:col-[2/3] md:row-[1/4]">
                            <p className="px-1 py-3 text-sm leading-6 text-muted-foreground md:hidden [&_strong]:font-medium [&_strong]:text-foreground">{step.description}</p>
                            <div className="grid place-items-center rounded-2xl border bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:16px_16px] p-4 sm:p-6">
                                <div className="grid aspect-[360/458] w-full max-w-[344px] place-items-center">
                                    <img src={step.image[theme]} alt={step.alt} className="w-full drop-shadow-md" />
                                </div>
                            </div>
                        </div>
                    </li>
                ))}
            </ol>
            <p className="mt-5 flex items-start gap-2 text-sm leading-6 text-muted-foreground">
                <ShieldCheck aria-hidden className="mt-1 size-4 shrink-0" />
                密钥以明文保存在当前浏览器中，退出 YurenAPI 后仍可使用。请只在个人设备上导入，可在「设置 → 生图渠道」移除本机密钥。
            </p>
            <section className="mt-8" aria-labelledby="connect-help">
                <h2 id="connect-help" className="mb-2 text-lg font-semibold">常见问题</h2>
                <div className="divide-y border-y text-sm">
                    <details className="group">
                        <summary className="flex cursor-pointer items-center justify-between gap-3 py-4 font-medium">怎样重新打开接入教程？<ChevronDown aria-hidden className="size-4 shrink-0 group-open:rotate-180" /></summary>
                        <p className="pb-4 leading-6 text-muted-foreground">在 YurenAPI 仪表盘点击「开始接入」，点击右上角的「接入教程」，切换到「Canvas 生图」。也可以在 Canvas 的「设置 → 生图渠道」打开本页。</p>
                    </details>
                    <details className="group">
                        <summary className="flex cursor-pointer items-center justify-between gap-3 py-4 font-medium">没有「Canvas 生图」或找不到模型？<ChevronDown aria-hidden className="size-4 shrink-0 group-open:rotate-180" /></summary>
                        <p className="pb-4 leading-6 text-muted-foreground">「Canvas 生图」只显示平台为你开放、名称含「生图」或「生圖」的服务分组。如果没有可选分组，请联系管理员。导入时，Canvas 会根据密钥实际可用的模型进行验证。</p>
                    </details>
                    <details className="group">
                        <summary className="flex cursor-pointer items-center justify-between gap-3 py-4 font-medium">怎样切换 Gemini 的生图端点？<ChevronDown aria-hidden className="size-4 shrink-0 group-open:rotate-180" /></summary>
                        <p className="pb-4 leading-6 text-muted-foreground">新导入的模型默认使用 OpenAI /v1。如果分组要求 Gemini 原生格式，打开「设置 → 生图渠道」，在对应密钥下展开「模型端点」，将需要的模型改为「Gemini /v1beta」。同一把密钥的其他模型和其他密钥的同名模型都不受影响。</p>
                    </details>
                    <details className="group">
                        <summary className="flex cursor-pointer items-center justify-between gap-3 py-4 font-medium">窗口被拦截或导入超时？<ChevronDown aria-hidden className="size-4 shrink-0 group-open:rotate-180" /></summary>
                        <p className="pb-4 leading-6 text-muted-foreground">可以用同一把密钥重试。回到 YurenAPI 点击「复制 API Key」，或从
                            <a href={YUREN_ORIGIN + "/keys"} target="_blank" rel="noopener noreferrer" className="mx-1 underline underline-offset-4 hover:text-foreground">API 密钥页面</a>复制已有密钥，再到
                            <Link to="/connect" className="mx-1 underline underline-offset-4 hover:text-foreground">Canvas 手动导入</Link>，粘贴后点击「导入并开始创作」。
                        </p>
                    </details>
                </div>
            </section>
        </div>
    </main>;
}
