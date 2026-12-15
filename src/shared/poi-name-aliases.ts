// 判断目录景点的完整名称及同一地点的常用译名。
const names = [
  ["威尼斯主岛", "威尼斯历史中心区"],
  ["伯尔尼钟楼", "伯尔尼钟塔", "伯尔尼时钟塔", "Zytglogge", "Zytglogge (Zeitglockenturm)"],
  ["戈尔内格拉特铁路", "戈尔内格拉特登山铁路", "戈尔内格拉特登山火车", "Gornergrat Bahn", "Gornergrat Railway"],
  ["龙疆湖", "伦格恩湖", "隆格恩湖", "龙根湖", "Lungerersee", "Lungernsee", "Lake Lungern"],
];

export function poiSearchAliases(value: string): string[] {
  const key = compact(value).toLowerCase();
  const group = names.find(row => row.some(item => compact(item).toLowerCase() === key));
  return group?.filter(item => compact(item).toLowerCase() !== key) ?? [];
}

export function isKnownPoiNameAlias(left: string, right: string): boolean {
  const groups = [
    /^(?:羊卓雍湖|羊卓雍措|羊卓雍错)$/u,
    /^(?:扎达土林|札达土林|札达土林国家地质公园)$/u,
    /^(?:冈仁波齐|远眺冈仁波齐|冈仁波齐山体冰川遗迹)$/u,
    /^(?:古格王朝|古格王朝遗址|古格王国遗址)$/u,
    /^(?:希夏邦马|希夏邦马峰)$/u,
    /^(?:珠峰绒布冰川遗迹|绒布冰川)$/u,
  ];
  const a = compact(left);
  const b = compact(right);
  return poiSearchAliases(a).some(item => compact(item).toLowerCase() === b.toLowerCase())
    || groups.some((group) => group.test(a) && group.test(b))
    || (a.length >= 3 && b.length >= 3 && /[措错]$/u.test(a) && /[措错]$/u.test(b)
      && a.replace(/措$/u, '错') === b.replace(/措$/u, '错'))
    || (a.length >= 3 && b.length >= 3 && a.replace(/淞/gu, '凇') === b.replace(/淞/gu, '凇'));
}

function compact(value: string): string {
  return value.replace(/[\s\p{Cf}]+/gu, "").trim();
}
