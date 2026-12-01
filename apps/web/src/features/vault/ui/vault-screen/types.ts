"use client";

import type { VaultScreenData } from "@/features/vault/application/parts";

export type VaultViewData = VaultScreenData & {
  ownerNames: Map<string, string>;
};
