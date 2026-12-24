import type { ReactElement, ReactNode } from "react";
import { VIEW_ICONS } from "./icons";
import { PageHeader } from "./PageHeader";
import { VIEWS, type ViewId } from "./views";

export interface ViewPlaceholderProps {
  id: ViewId;
  children?: ReactNode;
}

/** The stand-in every view shows until its wave lands: title, what it will do, and when. */
export function ViewPlaceholder({ id, children }: ViewPlaceholderProps): ReactElement {
  const meta = VIEWS[id];
  return (
    <section className="view pad" aria-labelledby={`view-title-${id}`}>
      <PageHeader eyebrow={meta.label} title={meta.title} titleId={`view-title-${id}`} actions={<span className="soon-tag">Coming soon</span>} />
      <div className="empty">
        {VIEW_ICONS[id]}
        <p>{meta.summary}</p>
        <p className="placeholder-note">Coming in {meta.comingIn}.</p>
      </div>
      {children}
    </section>
  );
}
