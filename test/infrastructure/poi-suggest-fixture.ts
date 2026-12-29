// 模拟 POI 查询页面的浏览器执行环境并在请求后恢复全局状态。
type PoiResponse = { status: number; text: string };

export function fakeBrowser(response: PoiResponse | ((url: string) => PoiResponse)) {
  const calls: unknown[] = [];
  return {
    calls,
    browser: {
      async evaluate<T, A>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T> {
        calls.push(arg);
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "document", {
          configurable: true,
          value: { cookie: "GUID=test-cid" },
        });
        globalThis.fetch = async (url) => {
          const { text, status } = typeof response === "function" ? response(String(url)) : response;
          return new Response(text, { status });
        };
        try {
          return await fn(arg);
        } finally {
          globalThis.fetch = originalFetch;
          if (originalDocument === undefined) {
            Reflect.deleteProperty(globalThis, "document");
          } else {
            Object.defineProperty(globalThis, "document", originalDocument);
          }
        }
      },
    },
  };
}
