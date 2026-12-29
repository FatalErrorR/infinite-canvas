// Safari 会提前回收只交给 fetch 使用的合并信号，超时和取消都不再触发，请求会一直等待（Safari 27.2 仍有此问题）。
// 改由普通控制器转发：来源信号上的监听会让它保持有效。GestureEvent 只存在于 Safari 内核。
if ("GestureEvent" in window) AbortSignal.any = (signals) => {
    const controller = new AbortController();
    const sources = [...signals];
    const aborted = sources.find((signal) => signal.aborted);
    if (aborted) controller.abort(aborted.reason);
    else for (const signal of sources) signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true, signal: controller.signal });
    return controller.signal;
};

export {};
