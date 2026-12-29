import "./random-uuid";
import "./abort-signal";
import { createBrowserNetwork } from "../services/network/browser";
import { createBrowserChannels } from "../services/channels/browser";
import { initializePlugins } from "../services/plugins/runtime";
import { createBrowserStorage } from "../services/storage/browser";
import { prepareBrowserStorage } from "../services/storage/browser-stores";
import { initializeStorage } from "../services/storage/runtime";
import { initializeChannels } from "../services/channels/runtime";
import { initializeNetwork } from "../services/network/runtime";
import { initializeWorkspaceConfig } from "../services/workspace-config/runtime";
import { createBrowserWorkspaceConfig } from "../services/workspace-config/browser";
import { loadWorkspaceConfig } from "../stores/use-workspace-config-store";
import { initializeStorageInspection } from "../services/storage-inspection/runtime";
import { createBrowserStorageInspection } from "../services/storage-inspection/browser";

export async function startBrowser() {
    await prepareBrowserStorage();
    const storage = createBrowserStorage();
    initializeStorage(storage);
    initializeStorageInspection(createBrowserStorageInspection());
    initializeWorkspaceConfig(createBrowserWorkspaceConfig());
    await loadWorkspaceConfig();
    initializeNetwork(createBrowserNetwork());
    // 模型脚本库在导入时读取存储，必须等存储初始化后再加载。
    initializeChannels(createBrowserChannels());
    const { loadChannelConfig } = await import("../stores/use-config-store");
    await loadChannelConfig();
    // Only statically bundled workbench features run on the credential origin.
    const blocked = async (): Promise<never> => { throw new Error("此站不支持第三方插件。"); };
    initializePlugins({
        list: async () => [],
        config: async () => ({ registry: "", skipThirdPartyPlugins: true }),
        index: blocked, configure: blocked, install: blocked, inspectPackage: blocked,
        installPackage: blocked, remove: blocked, enable: blocked, source: blocked, asset: blocked,
    });
    // The guide needs no models. The import page requests its own list.
    if (!/^\/connect(?:\/|$)/i.test(location.pathname)) void import("../services/channels/yuren").then(({ refreshImageModels }) => refreshImageModels());
}
