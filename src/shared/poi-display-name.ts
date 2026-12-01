// 取 VBK suggestPoi 候选的中文展示名：境外景点的 localName 是当地语言，中文名在 poiName。

const HAN = /[㐀-鿿]/u;

type NamedPoi = { localName?: unknown; poiName?: unknown; name?: unknown } | null | undefined;

export function poiDisplayName(poi: NamedPoi): string {
  const names = [poi?.localName, poi?.poiName, poi?.name]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean);
  return names.find((value) => HAN.test(value)) ?? names[0] ?? "";
}
