"use client";

import { Modal, ModalActions } from "@/components/modal";
import { Button } from "@/components/button";

/**
 * What the share dialog says on a files workspace when it cannot share this. With the relay up,
 * single notes, papers and experiments do share, so it points there instead of saying sharing is missing.
 */
export function SharingLaterBody({ onClose, oneAtATime = false }: { onClose: () => void; oneAtATime?: boolean }) {
  return (
    <>
      {oneAtATime ? (
        <p>On files you share one note, paper or experiment at a time: open it and press Share. Sharing everything at once is not available yet.</p>
      ) : (
        <p>Sharing is not available yet on files. It is coming back as live collaboration on your files. Your notes stay in your workspace folder.</p>
      )}
      <ModalActions>
        <Button onClick={onClose}>Close</Button>
      </ModalActions>
    </>
  );
}

export function SharingLaterNotice({ title, onClose, oneAtATime }: { title: string; onClose: () => void; oneAtATime?: boolean }) {
  return (
    <Modal title={title} onClose={onClose}>
      <SharingLaterBody onClose={onClose} oneAtATime={oneAtATime} />
    </Modal>
  );
}
