// 规划阶段输出在长度上限处被截断时，按更大的输出预算重试一次。
import { logWarn } from "../../../shared/log-timestamp.js";

export const PLANNING_OUTPUT_CEILING = 8192;

interface Truncatable {
  choices: Array<{ finish_reason?: string | null }>;
}

export async function completeWithLengthRetry<T extends Truncatable>(
  budget: number,
  stage: string,
  run: (budget: number) => Promise<T>,
): Promise<T> {
  const first = await run(budget);
  if (first.choices[0]?.finish_reason !== "length" || budget >= PLANNING_OUTPUT_CEILING) return first;
  const widened = Math.min(PLANNING_OUTPUT_CEILING, budget * 2);
  logWarn("[planning] output hit length limit, retrying with larger budget", `${stage} ${budget} -> ${widened}`);
  return run(widened);
}
