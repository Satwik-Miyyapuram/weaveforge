/**
 * Groups the glyphs PDFium reads into text items the way pdf.js 4.10's
 * `getTextContent` did (Mozilla, Apache-2.0 `src/core/evaluator.js`), so the
 * text layer, and the highlights drawn from its spans, keep the shape they had
 * when pdf.js read the text: whole runs of a line in one font, a space item at
 * a gap too wide for a word space, and an end-of-line mark where the baseline
 * moves on.
 *
 * Positions are compared in text space as pdf.js did: a page distance divided
 * by the text matrix's scale, against the font size times a factor.
 */
import type { PageTextItem } from "@weaveforge/wasm";

/** One character PDFium read, in PDF user space. */
export interface PdfGlyph {
  /** The character; whitespace only moves the pen and is never put in an item. */
  ch: string;
  /** Font name and size (`Tf`): a change ends the item, as `Tf` did for pdf.js. */
  fontName: string;
  fontSize: number;
  /** The CSS family pdf.js fell back to for this font (`pdfFontFamily`). */
  fontFamily: string;
  /** Text-to-page matrix `[a, b, c, d]` (text matrix times CTM), without the font size. */
  matrix: readonly [number, number, number, number];
  /** Baseline origin of the glyph and the point its advance reaches. */
  x: number;
  y: number;
  endX: number;
  endY: number;
}

const TRACKING_SPACE_FACTOR = 0.102;
const NOT_A_SPACE_FACTOR = 0.03;
const NEGATIVE_SPACE_FACTOR = -0.2;
const SPACE_IN_FLOW_MIN_FACTOR = 0.102;
const SPACE_IN_FLOW_MAX_FACTOR = 0.6;
const VERTICAL_SHIFT_RATIO = 0.25;

/** pdf.js turns these compatibility characters (ligatures, odd spaces) into plain text. */
const COMPATIBILITY = /[\u00a0\u00b5\u037e\u0eb3\u2000-\u200a\u202f\u2126\ufb00-\ufb06]/u;

export function buildTextItems(glyphs: Iterable<PdfGlyph>): PageTextItem[] {
  const items: PageTextItem[] = [];
  // pdf.js's `textContentItem`. Its scale, height, thresholds and width outlive
  // a flush: the next glyph is still compared against them.
  let initialized = false;
  let str: string[] = [];
  let transform: number[] = [];
  let width = 0;
  let height = 0;
  let scale = 1;
  let fontName = "";
  let fontFamily = "";
  let fontSize = 0;
  let hasEOL = false;
  let prevHas = false;
  let prevA = 0;
  let prevB = 0;
  let prevC = 0;
  let prevD = 0;
  let prevX = 0;
  let prevY = 0;
  let prevFontName = "";
  let prevFontSize = Number.NaN;
  // PDFium reads a ligature as its letters, all at the ligature's origin;
  // pdf.js read one glyph. Letters after the first join the run as they are.
  let hasLastOrigin = false;
  let lastOriginX = 0;
  let lastOriginY = 0;
  // The last two characters seen, older first; " " for whitespace.
  let lastChar0 = " ";
  let lastChar1 = " ";
  const resetLastChars = () => {
    lastChar0 = " ";
    lastChar1 = " ";
  };
  const shouldAddWhitespace = () => lastChar0 !== " " && lastChar1 === " ";
  const saveLastChar = (ch: string) => {
    const add = shouldAddWhitespace();
    lastChar0 = lastChar1;
    lastChar1 = ch;
    return add;
  };
  const trm = (g: PdfGlyph, x: number, y: number) => {
    const [a, b, c, d] = g.matrix;
    return [g.fontSize * a, g.fontSize * b, g.fontSize * c, g.fontSize * d, x, y];
  };
  const prevTrm = () => [prevA, prevB, prevC, prevD, prevX, prevY];
  const flush = () => {
    if (!str.length) return;
    items.push({
      str: str.join(""),
      ...(hasEOL ? { hasEOL: true } : {}),
      ...(fontName ? { fontName } : {}),
      fontFamily,
      transform,
      width: Math.abs(width * scale),
      height,
    });
    initialized = false;
    str = [];
    hasEOL = false;
  };
  const pushWhitespace = (advance: number, at: number[]) => {
    items.push({ str: " ", ...(fontName ? { fontName } : {}), fontFamily, transform: at, width: Math.abs(advance * scale), height: 0 });
  };
  const appendEOL = (g: PdfGlyph) => {
    resetLastChars();
    if (initialized) {
      hasEOL = true;
      flush();
    } else {
      items.push({ str: "", hasEOL: true, ...(fontName ? { fontName } : {}), fontFamily, transform: trm(g, g.x, g.y), width: 0, height: 0 });
    }
  };
  /** Ends, spaces or extends the item for the gap between the pen and `g`. */
  const compareWithLastPosition = (g: PdfGlyph) => {
    if (!prevHas) return;
    const dx = g.x - prevX;
    const dy = g.y - prevY;
    if (dx === 0 && dy === 0) return;
    const fs = g.fontSize;
    const a = fs * g.matrix[0];
    const b = fs * g.matrix[1];
    const c = fs * g.matrix[2];
    const d = fs * g.matrix[3];
    const turn = Math.hypot(a, b) || 1;
    const advanceX = (a * dx + b * dy) / turn / scale;
    const advanceY = (c * dx + d * dy) / turn / scale;
    const orientation = Math.sign(width);
    if (advanceX < orientation * NEGATIVE_SPACE_FACTOR * fontSize) {
      if (Math.abs(advanceY) > 0.5 * height) {
        appendEOL(g);
        return;
      }
      resetLastChars();
      flush();
      return;
    }
    if (Math.abs(advanceY) > height) {
      appendEOL(g);
      return;
    }
    if (advanceX <= orientation * NOT_A_SPACE_FACTOR * fontSize) resetLastChars();
    if (advanceX <= orientation * TRACKING_SPACE_FACTOR * fontSize) {
      if (shouldAddWhitespace()) {
        resetLastChars();
        flush();
        pushWhitespace(advanceX, prevTrm());
      } else {
        width += advanceX;
      }
    } else if (orientation * SPACE_IN_FLOW_MIN_FACTOR * fontSize <= advanceX && advanceX <= orientation * SPACE_IN_FLOW_MAX_FACTOR * fontSize) {
      if (initialized) {
        resetLastChars();
        str.push(" ");
      }
      if (!str.length) {
        resetLastChars();
        pushWhitespace(advanceX, prevTrm());
      } else {
        width += advanceX;
      }
    } else {
      flush();
      resetLastChars();
      pushWhitespace(advanceX, prevTrm());
    }
    if (Math.abs(advanceY) > height * VERTICAL_SHIFT_RATIO) flush();
  };
  for (const g of glyphs) {
    if (g.fontName !== prevFontName || g.fontSize !== prevFontSize) {
      flush();
      prevFontName = g.fontName;
      prevFontSize = g.fontSize;
    }
    if (/\s/u.test(g.ch)) {
      saveLastChar(" ");
      continue;
    }
    if (initialized && hasLastOrigin && g.x === lastOriginX && g.y === lastOriginY) {
      saveLastChar(g.ch);
      str.push(g.ch);
      continue;
    }
    hasLastOrigin = true;
    lastOriginX = g.x;
    lastOriginY = g.y;
    compareWithLastPosition(g);
    const ma = g.matrix[0];
    const mb = g.matrix[1];
    const mc = g.matrix[2];
    const md = g.matrix[3];
    const fs = g.fontSize;
    if (!initialized) {
      initialized = true;
      transform = [fs * ma, fs * mb, fs * mc, fs * md, g.x, g.y];
      width = 0;
      height = Math.hypot(transform[2]!, transform[3]!);
      scale = Math.hypot(ma, mb) || 1;
      fontName = g.fontName;
      fontFamily = g.fontFamily;
      fontSize = fs;
    }
    const turn = Math.hypot(ma, mb) || 1;
    width += ((g.endX - g.x) * ma + (g.endY - g.y) * mb) / turn / scale;
    prevHas = true;
    prevA = fs * ma;
    prevB = fs * mb;
    prevC = fs * mc;
    prevD = fs * md;
    prevX = g.endX;
    prevY = g.endY;
    const ch = COMPATIBILITY.test(g.ch) ? g.ch.normalize("NFKC") : g.ch;
    if (saveLastChar(ch)) str.push(" ");
    str.push(ch);
  }
  flush();
  return items;
}

/** Font flags (PDF 32000 table 121). */
const FIXED_PITCH = 1;
const SERIF = 2;

/** pdf.js's list of serif families, matched against a font name's first part. */
const SERIF_FONTS = new Set([
  "Adobe Jenson", "Adobe Text", "Albertus", "Aldus", "Alexandria", "Algerian", "American Typewriter", "Antiqua", "Apex",
  "Arno", "Aster", "Aurora", "Baskerville", "Bell", "Bembo", "Bembo Schoolbook", "Benguiat", "Berkeley Old Style",
  "Bernhard Modern", "Berthold City", "Bodoni", "Bauer Bodoni", "Book Antiqua", "Bookman", "Bordeaux Roman",
  "Californian FB", "Calisto", "Calvert", "Capitals", "Cambria", "Cartier", "Caslon", "Catull", "Centaur",
  "Century Old Style", "Century Schoolbook", "Chaparral", "Charis SIL", "Cheltenham", "Cholla Slab", "Clarendon",
  "Clearface", "Cochin", "Colonna", "Computer Modern", "Concrete Roman", "Constantia", "Cooper Black", "Corona",
  "Ecotype", "Egyptienne", "Elephant", "Excelsior", "Fairfield", "FF Scala", "Folkard", "Footlight", "FreeSerif",
  "Friz Quadrata", "Garamond", "Gentium", "Georgia", "Gloucester", "Goudy Old Style", "Goudy Schoolbook",
  "Goudy Pro Font", "Granjon", "Guardian Egyptian", "Heather", "Hercules", "High Tower Text", "Hiroshige",
  "Hoefler Text", "Humana Serif", "Imprint", "Ionic No. 5", "Janson", "Joanna", "Korinna", "Lexicon",
  "LiberationSerif", "Liberation Serif", "Linux Libertine", "Literaturnaya", "Lucida", "Lucida Bright", "Melior",
  "Memphis", "Miller", "Minion", "Modern", "Mona Lisa", "Mrs Eaves", "MS Serif", "Museo Slab", "New York",
  "Nimbus Roman", "NPS Rawlinson Roadway", "NuptialScript", "Palatino", "Perpetua", "Plantin", "Plantin Schoolbook",
  "Playbill", "Poor Richard", "Rawlinson Roadway", "Renault", "Requiem", "Rockwell", "Roman", "Rotis Serif", "Sabon",
  "Scala", "Seagull", "Sistina", "Souvenir", "STIX", "Stone Informal", "Stone Serif", "Sylfaen", "Times", "Trajan",
  "Trinité", "Trump Mediaeval", "Utopia", "Vale Type", "Bitstream Vera", "Vera Serif", "Versailles", "Wanted", "Weiss",
  "Wide Latin", "Windsor", "XITS",
]);

/** The generic CSS family pdf.js gave a font's text spans: monospace, serif or sans-serif. */
export function pdfFontFamily(name: string, flags: number): string {
  if (flags & FIXED_PITCH) return "monospace";
  if (flags & SERIF) return "serif";
  const parts = name.replaceAll(/[,_]/g, "-").split("-", 1)[0]!.split("+");
  return parts.some((part) => SERIF_FONTS.has(part)) ? "serif" : "sans-serif";
}
