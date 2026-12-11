// 归一 VBK POI 名：剥离平台偶发注入的 BOM / 零宽字符并去首尾空白，供写入前权威回填与回读比较共用。

const INVISIBLE_CODE_POINTS = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);

export function canonicalPoiName(value: unknown): string {
  let kept = "";
  for (const ch of String(value ?? "")) {
    if (!INVISIBLE_CODE_POINTS.has(ch.codePointAt(0) ?? -1)) kept += ch;
  }
  return kept.trim();
}
