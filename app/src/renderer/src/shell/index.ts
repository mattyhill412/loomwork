export { Shell, type ShellProps } from "./Shell";
export { Rail, type RailProps } from "./Rail";
export { TitleBar, type TitleBarProps } from "./TitleBar";
export { StatusBar, type StatusBarProps, type StatusBarData } from "./StatusBar";
export { ProjectSwitcher, type ProjectSwitcherProps } from "./ProjectSwitcher";
export { PageHeader, type PageHeaderProps } from "./PageHeader";
export { ViewPlaceholder, type ViewPlaceholderProps } from "./ViewPlaceholder";
export { Modal, type ModalProps } from "./Modal";
export { Welcome } from "./Welcome";
export { VIEW_IDS, VIEWS, isViewId, type ViewId, type ViewMeta } from "./views";
export { useViewState, useView, ViewContext, type ViewState } from "./useView";
export {
  useThemeState,
  useTheme,
  applyTheme,
  nextTheme,
  ThemeContext,
  THEME_CHOICES,
  THEME_LABELS,
  themeLabels,
  type ThemeChoice,
  type ThemeState,
} from "./theme";
export type { Tone } from "../lib/format";
