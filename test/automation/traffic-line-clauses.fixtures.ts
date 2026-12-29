// 模拟交通子产品条款结构、保存响应与延迟生效的回读数据。
export function childClauseSchema(variant: "flightRoundTrip" | "trainRoundTrip") {
  const mode = variant === "flightRoundTrip" ? "机票（已含机建、燃油税）" : "火车票(G/C高铁/D动车)";
  const traffic = [
    { clauseItemId: 38725, selected: "T", clauseComponentDtos: [{ componentCode: "go", value: `去程从出发地到丽江${mode}` }] },
    { clauseItemId: 38739, selected: "T", clauseComponentDtos: [{ componentCode: "back", value: `返程从丽江到到达地${mode}` }] },
  ];
  if (variant === "trainRoundTrip") traffic.push({
    clauseItemId: 10071,
    selected: "T",
    clauseComponentDtos: [{ componentCode: "child", value: "儿童是否含火车票，以订单年龄为准" }],
  });
  return {
    clauseTypeDtos: [{
      clauseTypeId: 86,
      clauseTypeName: "交通",
      clauseItemDtos: traffic,
    }, {
      clauseTypeId: 316,
      clauseTypeName: "接送",
      clauseItemDtos: [{
        clauseItemId: 33006,
        selected: "F",
        clauseComponentDtos: [{ componentCode: "live-transfer", value: "目的地接送" }],
      }],
    }],
  };
}

export function clauseApiMock(options: {
  lateRequiredOnce?: boolean;
  persistentLateRequired?: boolean;
  pendingOnEveryProbe?: boolean;
  preloaded?: boolean;
  omitFirstAutoResponse?: boolean;
  omitEveryAutoResponse?: boolean;
}) {
  let autoCalls = 0;
  const saves = new Map<number, number>();
  const saved = new Map<number, Array<Record<string, unknown>>>();
  if (options.preloaded) {
    saved.set(1, [
      { clauseItemId: 38725 }, { clauseItemId: 38739 }, { clauseItemId: 33006 },
    ]);
    saved.set(4, [{ clauseItemId: 1153 }]);
  }
  const page = {
    evaluate: async (_fn: unknown, arg: any) => {
      const endpoint = String(arg.endpoint);
      const body = arg.body as Record<string, any>;
      const ok = (extra: Record<string, unknown> = {}) => ({
        status: 200,
        payload: { ResponseStatus: { Ack: "Success", Errors: [] }, ...extra },
        durationMs: 1,
        ctx: {},
      });
      if (endpoint.endsWith("/20698/getProductClause")) {
        return ok({ formalDtos: formalIds().map((clauseItemId) => ({ clauseItemId })) });
      }
      if (endpoint.endsWith("/20698/autoSaveRequiredTextClause")) {
        autoCalls += 1;
        if (options.omitEveryAutoResponse) return ok();
        if (options.omitFirstAutoResponse && autoCalls === 1) return ok();
        const pending = options.pendingOnEveryProbe
          || (options.lateRequiredOnce && autoCalls === 3)
          || (options.persistentLateRequired && autoCalls >= 3);
        return ok({ manualSaveClauseTipDtos: pending ? [{ tabNum: 4, clauseItemIds: [1153] }] : [] });
      }
      if (endpoint.endsWith("/15638/listProductClauses")) {
        const tab = Number(body.tabEnum);
        return ok({ centralDataDto: central(tab) });
      }
      if (endpoint.endsWith("/20046/getClausePackage")) {
        const tab = Number(body.firstClassClauseTypeIds?.[0]);
        return ok(schemaForTab(tab));
      }
      if (endpoint.endsWith("/20046/saveClausePackage")) {
        const tab = Number(body.firstClassClauseTypeIds?.[0]);
        saved.set(tab, structuredClone(body.clausePackageItemDtos ?? []));
        saves.set(tab, (saves.get(tab) ?? 0) + 1);
        return ok({ clausePackageId: 9000 + tab });
      }
      if (endpoint.endsWith("/20698/createProductDraft") || endpoint.endsWith("/15638/saveProductClauses.json")) {
        return ok();
      }
      throw new Error(`unexpected endpoint ${endpoint}`);
    },
  } as any;
  const central = (tab: number) => ({
    clausePackageId: 9000 + tab,
    additionalInfoDto: { firstClassTypeIds: [tab] },
    filterConditionDto: {
      productId: 77990001,
      pICategoryId: 1003,
      resourceConfigDto: {
        isIncludeSystemFlight: "T",
        hasOutWardTraffic: "T",
        hasReturnTraffic: "T",
      },
    },
  });
  const schemaForTab = (tab: number) => {
    const selected = new Set((saved.get(tab) ?? []).map((item) => Number(item.clauseItemId)));
    if (tab === 1) {
      const schema = childClauseSchema("flightRoundTrip");
      schema.clauseTypeDtos[1]!.clauseItemDtos[0]!.selected = selected.has(33006) ? "T" : "F";
      return schema;
    }
    if (tab === 4) return {
      clauseTypeDtos: [{
        clauseTypeId: 21,
        containers: [{ clauseItemDtos: [{
          clauseItemId: 1153,
          selected: selected.has(1153) ? "T" : "F",
          clauseComponentDtos: [{ componentCode: "tourlimit9", value: "1" }],
        }] }],
      }],
    };
    return { clauseTypeDtos: [] };
  };
  const formalIds = () => [...new Set([
    38725,
    38739,
    ...[...saved.values()].flat().map((item) => Number(item.clauseItemId)),
  ])];
  return {
    page,
    autoSaveCalls: () => autoCalls,
    savedIds: (tab: number) => (saved.get(tab) ?? []).map((item) => Number(item.clauseItemId)),
    saveCalls: (tab: number) => saves.get(tab) ?? 0,
  };
}
