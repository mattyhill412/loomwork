import type { ReactElement, ReactNode } from "react";

export interface PageHeaderProps {
  /** The page title, set in Space Grotesk. */
  title: ReactNode;
  /** Small terracotta label above the title, e.g. "Wave 31". Shown in capitals. */
  eyebrow?: ReactNode;
  /** One muted line under the title. */
  subtitle?: ReactNode;
  /** Buttons or chips on the right, bottom-aligned with the title. */
  actions?: ReactNode;
  /** id for the heading, so the view's section can use aria-labelledby. */
  titleId?: string;
  /** Heading level. Views inside the shell use 2 (the default); 1 is for full-page screens. */
  level?: 1 | 2;
  className?: string;
}

/** The shared view header: eyebrow, Space Grotesk title and optional actions on the right. */
export function PageHeader({ title, eyebrow, subtitle, actions, titleId, level = 2, className }: PageHeaderProps): ReactElement {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <header className={className ? `page-head ${className}` : "page-head"}>
      <div className="page-head-text">
        {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
        <Heading id={titleId} className="page-head-title">
          {title}
        </Heading>
        {subtitle ? <p className="page-head-sub">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-head-actions">{actions}</div> : null}
    </header>
  );
}
