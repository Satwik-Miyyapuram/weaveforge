import type { DashboardCardType, DashboardLayoutItem, Member } from "@weaveforge/core";
import type { DashboardStats, SupervisionStats } from "../../application/parts";
import { renderDashboardCard } from "./card-renderers";

export function DashboardCardBody({
  type,
  stats,
  supervision,
  item,
  supervisees,
  onSuperviseeConfig,
  shellVisible,
  showSkeleton,
  contentReady,
}: {
  type: DashboardCardType;
  stats: DashboardStats;
  supervision: SupervisionStats | null;
  item: DashboardLayoutItem;
  supervisees: Member[];
  onSuperviseeConfig?: (memberId: string) => void;
  shellVisible?: boolean;
  showSkeleton?: boolean;
  contentReady?: boolean;
}) {
  // While stats load the grid shows one loader for every card (dashboard-grid).
  if (!shellVisible || showSkeleton || !contentReady) return null;
  return renderDashboardCard(type, {
    stats,
    supervision,
    item,
    supervisees,
    onSuperviseeConfig,
    contentReady: true,
  });
}
