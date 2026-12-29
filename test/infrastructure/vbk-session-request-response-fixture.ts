// 构造六种 VBK 会话请求响应以验证候选数量和业务状态提取。
export const responseShapeCases: Array<{ name: string; build: () => unknown }> = [
  {
    name: "顶层 poiDtos",
    build: () => ({
      ResponseStatus: { Ack: "Success", Errors: [] },
      poiDtos: [
        { poiId: 1, poiName: "A" },
        { poiId: 2, poiName: "B" },
      ],
    }),
  },
  {
    name: "顶层 body",
    build: () => ({
      ResponseStatus: { Ack: "Success", Errors: [] },
      body: [
        { poiId: 3, poiName: "C" },
        { poiId: 4, poiName: "D" },
      ],
    }),
  },
  {
    name: "顶层 poiList",
    build: () => ({
      ResponseStatus: { Ack: "Success", Errors: [] },
      poiList: [
        { poiId: 5, poiName: "E" },
        { poiId: 6, poiName: "F" },
      ],
    }),
  },
  {
    name: "data.poiDtos",
    build: () => ({
      ResponseStatus: { Ack: "Success", Errors: [] },
      data: {
        poiDtos: [
          { poiId: 7, poiName: "G" },
          { poiId: 8, poiName: "H" },
        ],
      },
    }),
  },
  {
    name: "data.poiList",
    build: () => ({
      ResponseStatus: { Ack: "Success", Errors: [] },
      data: {
        poiList: [
          { poiId: 9, poiName: "I" },
          { poiId: 10, poiName: "J" },
        ],
      },
    }),
  },
  {
    name: "data.body",
    build: () => ({
      ResponseStatus: { Ack: "Success", Errors: [] },
      data: {
        body: [
          { poiId: 11, poiName: "K" },
          { poiId: 12, poiName: "L" },
        ],
      },
    }),
  },
];
