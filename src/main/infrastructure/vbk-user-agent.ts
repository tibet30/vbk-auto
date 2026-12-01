// 生成内嵌 VBK 视图使用的标准 Chrome UA，去掉应用名与 Electron 标记。

export function standardChromeUserAgent(userAgent: string): string {
  return userAgent
    .replace(/(\(KHTML, like Gecko\))\s+\S+\/\S+(\s+Chrome\/)/, "$1$2")
    .replace(/\s+Electron\/\S+/, "");
}
