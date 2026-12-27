import { useCallback, useMemo } from "react";
import { isRuntimeOptionKey, type RuntimeOptions } from "@workbench/pages/create/create-runtime-config";
import { useConfigStore, useEffectiveConfig, type AiConfig } from "@workbench/stores/use-config-store";

/** 首页与创作页共用的生成参数：记住上次的选择，不改动偏好设置和画布的默认值。 */
export function useCreateConfig() {
    const defaults = useEffectiveConfig();
    const save = useConfigStore((state) => state.updateConfig);
    const config = useMemo(() => ({ ...defaults, ...defaults.createOptions }), [defaults]);
    const rememberOptions = useCallback((patch: RuntimeOptions) => save("createOptions", { ...useConfigStore.getState().config.createOptions, ...patch }), [save]);
    const updateConfig = useCallback(<K extends Exclude<keyof AiConfig, "channels">>(key: K, value: AiConfig[K]) => {
        if (isRuntimeOptionKey(key)) rememberOptions({ [key]: value });
        else save(key, value);
    }, [rememberOptions, save]);
    return { config, updateConfig, rememberOptions };
}
