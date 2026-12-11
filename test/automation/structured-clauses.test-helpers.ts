import {
  DEFAULT_SELECTED_CLAUSE_IDS,
  OPTIONAL_NOTICE_CLAUSE_IDS,
} from "../../src/main/automation/ctrip/clauses-api.js";

export function noPageClauseClient(
  tamperReadback = false,
  childBookable = true,
  optional: { omit?: number[]; tamperMinutes?: boolean; unselected?: number[]; overseasTemplate?: boolean; visaInfos?: string[]; visaInfosOn?: "list" | "package"; visaClause?: boolean } = {},
) {
  const saved = new Map<number, any[]>();
  const savedUnbookingRules = new Map<number, any[]>();
  const order: number[] = [];
  const client = {
    nativeOnly: true,
    evaluate: async () => { throw new Error("页面已关闭"); },
    vbkSessionFetch: async ({ endpoint, body }: any) => {
      let data: any = {};
      const tab = body.tabEnum ?? body.testTab;
      if (endpoint.endsWith("listProductClauses")) {
        const visaInfos = optional.visaInfos && optional.visaInfosOn !== "package" ? { visaInfos: optional.visaInfos } : {};
        data.centralDataDto = { testTab: tab, additionalInfoDto: { firstClassTypeIds: [tab], ...visaInfos }, filterConditionDto: { pICategoryId: 1003 } };
        const holidayRule = savedUnbookingRules.get(tab)?.find((rule) => rule.isHoliday === "T");
        const standardRules = (savedUnbookingRules.get(tab) ?? []).filter((rule) => rule.isHoliday !== "T");
        data.unBookingContentDto = {
          holidayRuleDto: holidayRule ?? {},
          regionUnbookingRules: [{ region: "CN", unBookingRuleDtos: standardRules }],
        };
      } else if (endpoint.endsWith("getClausePackage")) {
        const persisted = saved.get(tab);
        if (optional.visaInfos && optional.visaInfosOn === "package") data.additionalInfoDto = { visaInfos: optional.visaInfos };
        const overseasIds: Record<number, number | null> = { 3014: 3025, 1120: 1121, 478: null, 642: null };
        const ids = DEFAULT_SELECTED_CLAUSE_IDS[tab as keyof typeof DEFAULT_SELECTED_CLAUSE_IDS]
          .map((id): number | null => optional.overseasTemplate && id in overseasIds ? overseasIds[id]! : id)
          .filter((id): id is number => id !== null)
          .concat((optional.overseasTemplate || optional.visaClause) && tab === 2 ? [613] : []);
        const optionalItems = tab !== 4 ? [] : OPTIONAL_NOTICE_CLAUSE_IDS
          .filter((id) => !optional.omit?.includes(id))
          .map((id) => {
            const item = persisted?.find((candidate) => candidate.clauseItemId === id);
            const saved491 = item?.elementDtos.find((element: any) => element.componentCode === "tripnoticeinput1")?.value ?? "";
            return { clauseItemId: id, itemType: "F", isShow: "T", selected: item ? "T" : "F",
              clauseComponentDtos: id === 491
                ? [{ componentCode: "tripnoticeinput1", value: optional.tamperMinutes && item ? "90" : saved491 }]
                : [] };
          });
        data.clauseTypeDtos = [{ clauseTypeId: tab, clauseItemDtos: [...optionalItems, ...ids.filter(id => childBookable || ![10091, 10087].includes(id)).map(id => {
          const item = persisted?.find(item => item.clauseItemId === id);
          const component = id === 13 ? "landticketremarks" : id === 10087 ? "landticket2" : id === 1079 ? "otherfeewithout1" : id === 613 ? "outboundvisacontent" : undefined;
          const value = item?.elementDtos.find((element: any) => element.componentCode === component)?.value ?? "";
          const selected = !optional.unselected?.includes(id) || item ? "T" : "F";
          return { clauseItemId: id, itemType: "F", isShow: "T", selected, clauseComponentDtos: component
            ? [{ componentCode: component, value: tamperReadback && persisted && id === 13 ? "错误景点" : value }] : [] };
        })], containers: [] }];
      } else if (endpoint.endsWith("saveClausePackage")) {
        order.push(tab);
        saved.set(tab, body.clausePackageItemDtos);
        data.clausePackageId = 1000 + tab;
      } else if (endpoint.endsWith("saveProductClauses.json")) {
        savedUnbookingRules.set(tab, body.unBookingRuleDtos.map((rule: any) => ({
          ...rule,
          lossValue: Number(rule.lossValue) / 100,
          travelAgencyLossValue: Number(rule.travelAgencyLossValue) / 100,
        })));
      }
      return { status: 200, payload: { ResponseStatus: { Ack: "Success" }, ...data }, durationMs: 1, ctx: {} as any };
    },
  };
  return { client, order, saved, savedUnbookingRules };
}
