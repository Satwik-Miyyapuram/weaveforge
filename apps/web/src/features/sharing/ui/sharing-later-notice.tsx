"use client";

import { Modal, ModalActions } from "@/components/modal";
import { Button } from "@/components/button";

/** What the share dialog says on a files workspace: sharing is not back yet; it returns as live collaboration. */
export function SharingLaterBody({ onClose }: { onClose: () => void }) {
  return (
    <>
      <p>Sharing is not available yet on files. It is coming back as live collaboration on your files. Your notes stay in your workspace folder.</p>
      <ModalActions>
        <Button onClick={onClose}>Close</Button>
      </ModalActions>
    </>
  );
}

export function SharingLaterNotice({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <SharingLaterBody onClose={onClose} />
    </Modal>
  );
}
