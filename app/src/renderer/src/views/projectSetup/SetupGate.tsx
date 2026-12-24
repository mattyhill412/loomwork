// Shows the setup flow as a modal when the open project's setup hasn't started. Mounted once in the Shell.
import { useEffect, useState, type ReactElement } from "react";
import type { Project } from "@shared/ipc";
import { Modal } from "../../shell/Modal";
import { useProjects } from "../../state/projects";
import { SetupFlow } from "./SetupFlow";

/** Projects whose modal was closed this session (Escape, or Ask Claude): don't pop it up again until restart. */
const dismissed = new Set<string>();
/** Test hook. */
export function resetSetupGate(): void {
  dismissed.clear();
}

export function ProjectSetupGate(): ReactElement | null {
  const { current } = useProjects();
  const [open, setOpen] = useState<Project | null>(null);

  useEffect(() => {
    setOpen(null);
    if (!current || dismissed.has(current.id)) return;
    let live = true;
    window.greenlight.projectSetupGet(current.id).then(
      (s) => {
        if (live && s.status === "not-started") setOpen(current);
      },
      () => {}, // can't tell: don't interrupt
    );
    return () => {
      live = false;
    };
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  const close = (): void => {
    dismissed.add(open.id);
    setOpen(null);
  };
  return (
    <Modal labelledBy="setup-title" onClose={close}>
      <SetupFlow key={open.id} project={open} onDone={() => setOpen(null)} onAskedForHelp={close} />
    </Modal>
  );
}
