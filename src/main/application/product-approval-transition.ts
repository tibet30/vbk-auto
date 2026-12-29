// 仅为当前已批准方案的受控录入更新推进版本。
import { approvalForRun } from "../../shared/agent-approval.js";
import type { AgentSnapshot } from '../../shared/contracts-agent.js';
import { approvedPlanVersion } from './product-approval-projection.js';
import { canonicalJson, record } from '../../shared/product-storage-projection.js';
import { toPlatformShortLocationName } from '../../shared/location-short-name.js';

function selections(product: Record<string, unknown>) {
  const basic = record(product.basicInfo); const ops = record(product.operations);
  const traffic = record(ops.trafficLine);
  const platformHotelRules = ops.hotelMatchingMode === "rules";
  return {
    commercial: product.commercial,
    days: basic.days, nights: basic.nights,
    meetingCity: toPlatformShortLocationName(basic.meetingCity),
    destinationCity: toPlatformShortLocationName(basic.destinationCity),
    hotelTier: platformHotelRules ? undefined : ops.hotelTier,
    hotelSource: platformHotelRules ? undefined : ops.hotelSource,
    hotelMatchingMode: ops.hotelMatchingMode, hotelRules: ops.hotelRules,
    vehicle: ops.vehicleResource, transport: ops.transport,
    traffic: { enabled: traffic.enabled, variants: traffic.variants },
    itinerary: (Array.isArray(product.itinerary) ? product.itinerary : []).map(value => {
      const day = record(value);
      return { day: day.day, hotelCity: toPlatformShortLocationName(day.hotelCity),
        hotelRequirement: day.hotelRequirement, hotelCandidates: day.hotelCandidates,
        spots: (Array.isArray(day.spots) ? day.spots : []).map(value => {
          const spot = record(value); return { name: spot.name, kind: spot.kind, poiId: spot.poiId, poiName: spot.poiName };
        }) };
    }),
  };
}

/** Only a transaction from the matching approved baseline may advance authority. */
export function advanceAutomationApproval(snapshot: AgentSnapshot, before: Record<string, unknown>,
  after: Record<string, unknown>): boolean {
  if (!snapshot.run || snapshot.run.status !== 'running' || snapshot.uncertainWrite) return false;
  if (canonicalJson(selections(before)) !== canonicalJson(selections(after))) return false;
  const oldVersion = approvedPlanVersion({ product: before });
  const newVersion = approvedPlanVersion({ product: after });
  if (oldVersion === newVersion) return false;
  const approval = approvalForRun(snapshot);
  if (!approval || approval.productVersion !== oldVersion) return false;
  approval.productVersion = newVersion;
  return true;
}
