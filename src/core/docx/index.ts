// DOCX pipeline public API (worker-side; pure TS, no DOM).
//
// Typical worker flow:
//   const doc = await openDocx(bytes);                   // throws DocxError for .doc / encrypted / too large files
//   postMessage(toViewerModel(doc.extraction));          // text + paragraphs/runs/tables/stories for the UI
//   ...model + entity resolution produce Mentions over doc.extraction.text...
//   const out = await rewriteDocx(bytes, replacements);  // re-opens (stateless) or pass `doc` if still in memory
//   const problems = await validateDocxPackage(out.bytes);
//
// See research/docx.md for the design, measured costs and limits.

export type {
  DocxBlock,
  DocxDocument,
  DocxExtraction,
  DocxMetadata,
  DocxParagraph,
  DocxRunFmt,
  DocxStats,
  DocxStory,
  DocxViewerModel,
  OpenOptions,
  PartKind,
  Segment,
  SegmentKind,
  StoryKind,
  ValueEntry,
  ValueLoc,
  XmlLoc,
} from "./extract";
export {
  DocxError,
  decodeUriLoose,
  extractDocx,
  F_BOLD,
  F_CAPS,
  F_DEL,
  F_HIDDEN,
  F_INS,
  F_ITALIC,
  F_LINK,
  F_SMALLCAPS,
  F_STRIKE,
  F_SUB,
  F_SUPER,
  F_UNDERLINE,
  openDocx,
  paragraphAt,
  segmentAt,
  toViewerModel,
} from "./extract";
export type { Replacement, RewriteOptions, RewriteResult } from "./rewrite";
export { rewriteDocx } from "./rewrite";
export { checkWellFormed, validateDocxPackage } from "./validate";
