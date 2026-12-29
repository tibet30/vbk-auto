// 构造封面地点候选与可模拟搜索失败和图片查询的浏览器。
import type { PoiSuggestDetailResult, PoiSuggestCandidate } from "../../src/shared/contracts-types.js";
import type { CoverPlaceBrowser } from "../../src/main/infrastructure/cover-place-search.js";
import type { CtripLibraryImageInfo } from "../../src/main/infrastructure/ctrip-image-info.js";

export function candidate(overrides: Partial<PoiSuggestCandidate> & { poiName: string; poiId: number | null }): PoiSuggestCandidate {
  return {
    index: 0,
    poiName: overrides.poiName,
    poiId: overrides.poiId,
    selectable: true,
    textFields: overrides.textFields ?? [],
  };
}

export function detail(candidates: PoiSuggestCandidate[]): PoiSuggestDetailResult {
  return {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: candidates.length,
    best: null,
    candidates,
  };
}

/** 简易 mock：按 keyword 关键词返回不同结果，便于验证去重 + 优先级。 */
export function buildBrowser(table: Record<string, PoiSuggestDetailResult | null>): {
  calls: string[];
  browser: CoverPlaceBrowser;
} {
  const calls: string[] = [];
  return {
    calls,
    browser: {
      async suggestPoiDetail(keyword: string): Promise<PoiSuggestDetailResult> {
        calls.push(keyword);
        const result = table[keyword];
        if (!result) throw new Error(`no mock for ${keyword}`);
        return result;
      },
    },
  };
}

/** 全部请求都抛错的 fake，同样用闭包 calls，避免 this 指向 browser 对象。 */
export function buildFailingBrowser(makeError: (keyword: string) => Error) {
  const calls: string[] = [];
  return {
    calls,
    browser: {
      async suggestPoiDetail(keyword: string): Promise<PoiSuggestDetailResult> {
        calls.push(keyword);
        throw makeError(keyword);
      },
    },
  };
}

/** 组合 suggestPoiDetail mock + imageInfo mock，便于验证 imageId → imageUrl 回填。 */
export function buildBrowserWithImages(args: {
  table: Record<string, PoiSuggestDetailResult>;
  infoTable?: Map<number, { thumbnailUrl?: string | null; previewUrl?: string | null; originalUrl?: string | null; poiId?: number | null; poiName?: string | null; score?: number | null; resolution?: string | null }>;
  failImageInfo?: Error;
}) {
  const { calls, browser } = buildBrowser(args.table);
  const imageCalls: number[][] = [];
  if (args.failImageInfo) {
    const err = args.failImageInfo;
    browser.fetchCtripImageInfo = async (imageIds: ReadonlyArray<number>) => {
      imageCalls.push([...imageIds]);
      throw err;
    };
  } else if (args.infoTable) {
    const table = args.infoTable;
    browser.fetchCtripImageInfo = async (imageIds) => {
      imageCalls.push([...imageIds]);
      const map = new Map<number, CtripLibraryImageInfo>();
      for (const id of imageIds) {
        const entry = table.get(id);
        if (!entry) continue;
        map.set(id, {
          imageId: id,
          poiId: entry.poiId ?? null,
          poiName: entry.poiName ?? null,
          thumbnailUrl: entry.thumbnailUrl ?? null,
          previewUrl: entry.previewUrl ?? null,
          originalUrl: entry.originalUrl ?? null,
          resolution: entry.resolution ?? null,
          score: entry.score ?? null,
          fileName: null,
          districtName: null,
          countryName: null,
          imageUrls: [],
        });
      }
      return map;
    };
  }
  return { calls, imageCalls, browser };
}
