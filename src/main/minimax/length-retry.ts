// 不能关闭思考的模型（M3.1 Flash）会让思考占满输出预算、工具参数为空；截断时用更大预算重试一次。

export const RETRY_BUDGET_FACTOR = 3;

export async function createWithBudgetRetry<T extends { choices: Array<{ finish_reason?: string | null }> }>(
  budget: number,
  request: (budget: number) => Promise<T>,
): Promise<T> {
  const first = await request(budget);
  if (first.choices[0]?.finish_reason !== "length") return first;
  return request(budget * RETRY_BUDGET_FACTOR);
}
