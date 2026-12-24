// Quick changes (Wave 7): changes outside a wave, by the user's Claude or by hand.
export { createQuickChanges, manualEditKey, NOTHING_CHANGED, EDIT_INTERRUPTED_NOTE, COMPILING_STAGE, STAGE_TEXT } from "./service";
export type { QuickChangeDeps, QuickChangeService } from "./service";
export { registerQuickIpc, registerAppQuick, windowsEditSender } from "./ipc";
export { quickChangeBrief, manualEditBrief, quoteExactly } from "./brief";
export { showModelsBrief } from "./modelsBrief";
export { cleanModelEdit, modelEditBrief } from "./editBrief";
export { baseSlug, kebabWords, uniqueSlug } from "./slug";
export { manualEditErrors, parseCompileLog, projectRelative } from "./errors";
export { mergeMessageFor, parseQuickMerge, parseQuickWhy, quickWhy } from "./labels";
export { withLineEndings, isStageable, EditRefusedError } from "./files";
