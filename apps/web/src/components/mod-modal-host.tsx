"use client";

import { useSyncExternalStore } from "react";
import { Modal } from "@/components/modal";
import { ModMount } from "@/lib/mods/host";
import { closeModModal, getModModal, subscribeModModal } from "@/lib/mods/mod-modal-store";

/** Renders the active mod-opened modal (`api.ui.openModal`) using the native Modal dialog. */
export function ModModalHost() {
  const modal = useSyncExternalStore(subscribeModModal, getModModal, () => null);
  if (!modal) return null;
  return (
    <Modal title={modal.title} onClose={closeModModal}>
      <ModMount key={modal.id} mount={modal.mount} ctx={{ close: closeModModal }} />
    </Modal>
  );
}
