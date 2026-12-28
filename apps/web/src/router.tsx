import { createBrowserRouter } from "react-router-dom";
import { YurenConnectPage } from "@infinite-canvas/workbench/components/layout/yuren-channels";
import { Toaster } from "@infinite-canvas/workbench/components/ui/sonner";

// Let the credential popup complete its handshake without downloading the editor.
export const router = createBrowserRouter([
    { path: "/connect", element: <><YurenConnectPage /><Toaster /></> },
    {
        path: "/connect/guide",
        lazy: () => import("@infinite-canvas/workbench/pages/connect-guide"),
        hydrateFallbackElement: <div role="status" className="grid h-dvh place-items-center text-muted-foreground">正在打开接入教程…</div>,
    },
    {
        lazy: () => import("./layout"),
        hydrateFallbackElement: <div role="status" className="grid h-dvh place-items-center text-sm text-muted-foreground">正在打开无限画布…</div>,
        errorElement: <main className="grid h-dvh place-items-center text-sm">
            <p>画布加载失败，请检查网络后<button className="ml-1 underline" onClick={() => location.reload()}>重新加载</button>。</p>
        </main>,
        children: [
            { path: "/", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/home")).default }) },
            { path: "/create", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/create")).default }) },
            { path: "/create/history", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/create/history")).default }) },
            { path: "/assets", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/assets")).default }) },
            { path: "/prompts", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/prompts")).default }) },
            { path: "/canvas", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/canvas")).default }) },
            { path: "/canvas/:id", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/canvas/project")).default }) },
            { path: "*", lazy: async () => ({ Component: (await import("@infinite-canvas/workbench/pages/not-found")).default }) },
        ],
    },
]);
