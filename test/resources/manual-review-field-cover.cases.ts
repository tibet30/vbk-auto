// 验证图库与手动上传封面的字段约束及保存结果。
import test from "node:test";
import assert from "node:assert/strict";
import { applyManualReviewField } from "../../src/main/operations/manual-review-field.js";
import { productSchema } from "../../src/main/automation/schema/schema-definitions.js";
import { baseProduct } from "./manual-review-field-fixture.js";

test("productCover (ctripLibrary) 写入 presentation.cover 并保留其它字段", () => {
  const next = applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9001,
      imageUrl: "https://example.com/yungang/9001.jpg",
      thumbnailUrl: "https://example.com/yungang/9001-thumb.jpg",
      previewUrl: "https://example.com/yungang/9001-preview.jpg",
      score: 4.6,
      resolution: "1280*1917",
      poiId: 79413,
      poiName: "云冈石窟",
      selectedAt: "2026-01-01T00:00:00.000Z",
      poi: "云冈石窟",
      description: "横版云冈石窟外景",
      minQuality: 3,
    },
  });
  const presentation = next.presentation as Record<string, unknown>;
  assert.deepEqual(presentation.cover, {
    source: "ctripLibrary",
    imageId: 9001,
    imageUrl: "https://example.com/yungang/9001.jpg",
    thumbnailUrl: "https://example.com/yungang/9001-thumb.jpg",
    previewUrl: "https://example.com/yungang/9001-preview.jpg",
    score: 4.6,
    resolution: "1280*1917",
    poiId: 79413,
    poiName: "云冈石窟",
    selectedAt: "2026-01-01T00:00:00.000Z",
    poi: "云冈石窟",
    description: "横版云冈石窟外景",
    minQuality: 3,
  });
  // 保留 presentation 其它字段（recommendation / features 已在 baseProduct）
  assert.equal(presentation.recommendation, "云冈石窟外景横版是产品首图首选。");
  assert.deepEqual(presentation.features, ["一日游", "私家团"]);
  // 保留其它顶层字段
  assert.equal((next.basicInfo as Record<string, unknown>).subtitle, "太原经典私家团");
  assert.equal((next.itinerary as unknown[]).length, 2);
});

test("productCover (ctripLibrary) 仅保留合法可选字段，非法可选字段被剥离", () => {
  const next = applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9002,
      imageUrl: "https://example.com/yungang/9002.jpg",
      thumbnailUrl: "",
      previewUrl: "  ",
      score: Number.NaN,
      resolution: "",
      poiId: -1,
      poiName: "   ",
      selectedAt: "",
      poi: "云冈石窟",
      description: "横版云冈石窟外景",
      minQuality: 3,
    },
  });
  const cover = (next.presentation as Record<string, unknown>).cover as Record<string, unknown>;
  assert.equal(cover.imageId, 9002);
  assert.equal(cover.imageUrl, "https://example.com/yungang/9002.jpg");
  // 空串 / 非正数 / NaN / 全空白 都不得写入 product JSON。
  assert.equal("thumbnailUrl" in cover, false);
  assert.equal("previewUrl" in cover, false);
  assert.equal("score" in cover, false);
  assert.equal("resolution" in cover, false);
  assert.equal("poiId" in cover, false);
  assert.equal("poiName" in cover, false);
  assert.equal("selectedAt" in cover, false);
});

test("productCover (ctripLibrary) 拒绝缺 imageId / imageUrl", () => {
  // 缺 imageId
  assert.throws(() => Reflect.apply(applyManualReviewField, undefined, [baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageUrl: "https://example.com/yungang/no-id.jpg",
      poi: "云冈石窟",
      description: "横版",
      minQuality: 3,
    },
  }]), /imageId/);
  // imageId 不是正整数
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 0,
      imageUrl: "https://example.com/yungang/zero.jpg",
      poi: "云冈石窟",
      description: "横版",
      minQuality: 3,
    },
  }), /imageId/);
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 1.5,
      imageUrl: "https://example.com/yungang/fractional.jpg",
      poi: "云冈石窟",
      description: "横版",
      minQuality: 3,
    },
  }), /imageId/);
  // 缺 imageUrl
  assert.throws(() => Reflect.apply(applyManualReviewField, undefined, [baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9003,
      poi: "云冈石窟",
      description: "横版",
      minQuality: 3,
    },
  }]), /imageUrl/);
  // imageUrl 是空白字符串
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9004,
      imageUrl: "   ",
      poi: "云冈石窟",
      description: "横版",
      minQuality: 3,
    },
  }), /imageUrl/);
  // 拒绝语义必须是中文错误，避免运营看到英文堆栈。
  try {
    Reflect.apply(applyManualReviewField, undefined, [baseProduct, {
      field: "productCover",
      cover: {
        source: "ctripLibrary",
        imageUrl: "https://example.com/yungang/no-id.jpg",
        poi: "云冈石窟",
        description: "横版",
        minQuality: 3,
      },
    }]);
    assert.fail("缺 imageId 必须抛错");
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.match(error.message, /imageId/);
    assert.match(error.message, /正整数/);
  }
});

test("productCover (manualUpload) 写入完整 meta 并校验 mime / size", () => {
  const next = applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "manualUpload",
      fileId: "11111111-1111-1111-1111-111111111111",
      originalName: "demo.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 12345,
      poi: "云冈石窟",
      description: "横版云冈石窟外景",
      minQuality: 3,
      uploadedAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const cover = ((next.presentation as Record<string, unknown>).cover) as Record<string, unknown>;
  assert.equal(cover.source, "manualUpload");
  assert.equal(cover.fileId, "11111111-1111-1111-1111-111111111111");
  assert.equal(cover.sizeBytes, 12345);
});

test("productCover 拒绝非法 mime / size / 空 POI / 缺 fileId", () => {
  assert.throws(() => Reflect.apply(applyManualReviewField, undefined, [baseProduct, {
    field: "productCover",
    cover: {
      source: "manualUpload",
      fileId: "id",
      originalName: "demo.gif",
      mimeType: "image/gif",
      sizeBytes: 1024,
      poi: "x",
      description: "y",
      minQuality: 3,
      uploadedAt: "2026-01-01T00:00:00.000Z",
    },
  }]), /mime/);
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "manualUpload",
      fileId: "id",
      originalName: "demo.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 0,
      poi: "x",
      description: "y",
      minQuality: 3,
      uploadedAt: "2026-01-01T00:00:00.000Z",
    },
  }), /sizeBytes/);
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9005,
      imageUrl: "https://example.com/yungang/empty-poi.jpg",
      poi: "",
      description: "y",
      minQuality: 3,
    },
  }), /POI/);
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "manualUpload",
      fileId: "",
      originalName: "demo.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 1024,
      poi: "x",
      description: "y",
      minQuality: 3,
      uploadedAt: "2026-01-01T00:00:00.000Z",
    },
  }), /fileId/);
});

test("productCover (ctripLibrary) 不以 minQuality 阻断 POI 封面写入", () => {
  assert.doesNotThrow(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9006,
      imageUrl: "https://example.com/yungang/quality-high.jpg",
      poi: "x",
      description: "y",
      minQuality: 6,
    },
  }));
  assert.doesNotThrow(() => applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9007,
      imageUrl: "https://example.com/yungang/quality-low.jpg",
      poi: "x",
      description: "y",
      minQuality: -1,
    },
  }));
});

test("productCover 不会写半成品：旧 presentation.cover 不会因失败而被吞掉", () => {
  const productWithCover = applyManualReviewField(baseProduct, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9008,
      imageUrl: "https://example.com/yungang/9008.jpg",
      poi: "云冈石窟",
      description: "横版",
      minQuality: 3,
    },
  });
  // 之后的非法写入抛错，原 cover 应保留
  assert.throws(() => applyManualReviewField(productWithCover, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9009,
      imageUrl: "https://example.com/yungang/empty-poi.jpg",
      poi: "",
      description: "y",
      minQuality: 3,
    },
  }), /POI/);
  const cover = ((productWithCover.presentation as Record<string, unknown>).cover) as Record<string, unknown>;
  assert.equal(cover.poi, "云冈石窟");
  assert.equal(cover.imageId, 9008);
});

test("productCover 写入后 productSchema.safeParse 必须成功，且不伪造 recommendation / features", () => {
  // baseProduct 自带 presentation（其中 features 是数组，不符合 schema 对 features 的字符串契约），
  // 这里克隆 baseProduct 后删除 presentation，确保其它顶层字段满足 schema 的最小可解析形态。
  const productWithoutPresentation = structuredClone(baseProduct) as Record<string, unknown>;
  delete productWithoutPresentation.presentation;

  const next = applyManualReviewField(productWithoutPresentation, {
    field: "productCover",
    cover: {
      source: "ctripLibrary",
      imageId: 9010,
      imageUrl: "https://example.com/yungang/9010.jpg",
      poi: "云冈石窟",
      description: "横版云冈石窟外景",
      minQuality: 3,
    },
  });

  const parsed = productSchema.safeParse(next);
  assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));
  if (!parsed.success) return;

  const presentation = parsed.data.presentation as Record<string, unknown> | undefined;
  assert.ok(presentation, "presentation 应被自动创建");
  const cover = presentation.cover as Record<string, unknown>;
  assert.equal(cover.source, "ctripLibrary");
  assert.equal(cover.imageId, 9010);
  assert.equal(cover.imageUrl, "https://example.com/yungang/9010.jpg");
  assert.equal(cover.poi, "云冈石窟");
  assert.equal(cover.description, "横版云冈石窟外景");
  assert.equal(cover.minQuality, 3);

  // 关键约束：仅写入 cover 时，绝不能把 recommendation / features 凭空补成空字符串之类。
  assert.equal("recommendation" in presentation, false, "不应伪造 presentation.recommendation");
  assert.equal("features" in presentation, false, "不应伪造 presentation.features");
});
