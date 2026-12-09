// Builds the emailed DPDP readiness report as a PDF, mirroring the results
// page of the reference demo. Runs inside the Cloudflare function; fonts are
// passed in as bytes (Noto Sans, which has the ₹ sign the standard fonts lack).
import {
  PDFDocument,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { D, Q, AREA, answerText, firstStep } from "./scoring.js";

const PAGE = { width: 595.28, height: 841.89 }; // A4
const MARGIN = 50;
const CONTENT_WIDTH = PAGE.width - MARGIN * 2;
const FOOTER_SPACE = 50;

const hex = (h) =>
  rgb(
    parseInt(h.slice(1, 3), 16) / 255,
    parseInt(h.slice(3, 5), 16) / 255,
    parseInt(h.slice(5, 7), 16) / 255
  );

const COLORS = {
  brand: hex("#009DC9"),
  brandSoft: hex("#E6F6FA"),
  text: hex("#1A1A1A"),
  muted: hex("#5C5C5C"),
  border: hex("#E0E6E8"),
  track: hex("#EDF1F2"),
  na: hex("#B8C4C8"),
  warn: hex("#B45309"),
  warnSoft: hex("#FFF7ED"),
  white: hex("#FFFFFF"),
};

// Stage colours, keyed by each band's tone in the question bank.
const TONES = {
  good: { color: hex("#16A34A"), soft: hex("#EAF7EF") },
  ok: { color: hex("#D97706"), soft: hex("#FDF3E6") },
  bad: { color: hex("#DC2626"), soft: hex("#FDECEC") },
  none: { color: COLORS.na, soft: COLORS.white },
};
const toneOf = (v) => TONES[v === null ? "none" : D.bands.find((b) => v >= b.min).tone];

function wrap(text, font, size, maxWidth) {
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      // Break words longer than a whole line (long emails, URLs).
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > maxWidth) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > maxWidth) cut--;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

class Writer {
  constructor(doc, fonts, { spacing = 1, scale = 1 } = {}) {
    this.doc = doc;
    this.fonts = fonts;
    this.pages = [];
    // Layout for pages 2 onwards. spacing below 1 tightens line height and
    // gaps; scale below 1 shrinks the whole page proportionally. Both stay at
    // 1 unless that saves a nearly empty last page.
    this.spacing = spacing;
    this.pageScale = scale;
    this.k = 1;
    this.s = 1;
    this.transformOpen = false;
    this.newPage();
  }

  // Content box in this page's coordinates. When the page is scaled down by
  // s, content is laid out on a wider virtual page so that, once scaled, the
  // side margins are the same as an unscaled page.
  get left() {
    return MARGIN / this.s;
  }

  get width() {
    return CONTENT_WIDTH / this.s;
  }

  get right() {
    return this.left + this.width;
  }

  // Lowest y content may reach, in this page's (possibly scaled) coordinates.
  get bottom() {
    const top = PAGE.height - MARGIN;
    return (MARGIN + FOOTER_SPACE - top * (1 - this.s)) / this.s;
  }

  endPage() {
    if (this.transformOpen) {
      this.page.pushOperators(popGraphicsState());
      this.transformOpen = false;
    }
  }

  get lineHeight() {
    return 1.45 - (1 - this.k) * 0.5;
  }

  newPage() {
    this.endPage();
    this.page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.pages.push(this.page);
    this.y = PAGE.height - MARGIN;
    if (this.s < 1) {
      const top = PAGE.height - MARGIN;
      this.page.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(this.s, 0, 0, this.s, 0, top * (1 - this.s))
      );
      this.transformOpen = true;
    }
  }

  ensure(height) {
    if (this.noBreak) return;
    if (this.y - height < this.bottom) this.newPage();
  }

  // Page 1 holds everything before "Your top gaps". Measure it on a tall
  // scratch page and, only if it would not fit on one A4 page, shrink it.
  // Each try reflows at the wider virtual width, so the scale converges on
  // the largest size that fits while keeping the normal side margins.
  firstPage(draw) {
    const top = PAGE.height - MARGIN;
    const available = top - (MARGIN + FOOTER_SPACE);
    const page = this.page;
    const scratchHeight = 5000;
    this.noBreak = true;

    const measureAt = (scale) => {
      this.s = scale;
      this.page = this.doc.addPage([PAGE.width, scratchHeight]);
      this.y = scratchHeight - MARGIN;
      draw();
      this.doc.removePage(this.doc.getPageCount() - 1);
      return (scratchHeight - MARGIN - this.y) * scale;
    };

    let scale = 1;
    let height = measureAt(scale);
    for (let i = 0; i < 6 && height > available; i++) {
      scale *= (available / height) * 0.995;
      height = measureAt(scale);
    }

    this.s = scale;
    this.page = page;
    this.y = top;
    if (scale < 1) {
      this.page.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(scale, 0, 0, scale, 0, top * (1 - scale))
      );
    }
    draw();
    if (scale < 1) this.page.pushOperators(popGraphicsState());
    this.noBreak = false;
    this.k = this.spacing;
    this.s = this.pageScale;
    this.newPage();
  }

  font(bold) {
    return bold ? this.fonts.bold : this.fonts.regular;
  }

  text(str, { size = 10, bold = false, color = COLORS.text, x = this.left, width = this.width, lineHeight = this.lineHeight, after = 0 } = {}) {
    const font = this.font(bold);
    after *= this.k;
    for (const line of wrap(str, font, size, width)) {
      this.ensure(size * lineHeight);
      this.page.drawText(line, { x, y: this.y - size, size, font, color });
      this.y -= size * lineHeight;
    }
    this.y -= after;
  }

  measure(str, { size = 10, bold = false, width = this.width, lineHeight = this.lineHeight } = {}) {
    return wrap(str, this.font(bold), size, width).length * size * lineHeight;
  }

  // Draw lines at a fixed position without moving the cursor (for boxes).
  linesAt(str, { x, y, size = 10, bold = false, color = COLORS.text, width, lineHeight = 1.45 }) {
    const font = this.font(bold);
    let cy = y;
    for (const line of wrap(str, font, size, width)) {
      this.page.drawText(line, { x, y: cy - size, size, font, color });
      cy -= size * lineHeight;
    }
    return y - cy;
  }

  chip(str, x, y) {
    const size = 7.5;
    const label = str.toUpperCase();
    const w = this.fonts.bold.widthOfTextAtSize(label, size) + 12;
    this.page.drawRectangle({ x, y: y - 14, width: w, height: 14, color: COLORS.brandSoft });
    this.page.drawText(label, { x: x + 6, y: y - 10.5, size, font: this.fonts.bold, color: COLORS.brand });
    return 14;
  }

  heading(str, sub) {
    this.ensure(70);
    this.y -= 12 * this.k;
    this.text(str, { size: 15, bold: true, after: sub ? 3 : 8 });
    if (sub) this.text(sub, { size: 9.5, color: COLORS.muted, after: 10 });
  }

  rule() {
    this.page.drawLine({
      start: { x: this.left, y: this.y },
      end: { x: this.right, y: this.y },
      thickness: 0.75,
      color: COLORS.border,
    });
  }

  calloutHeight({ title, body }) {
    const pad = 12 * this.k;
    const innerWidth = this.width - 24 - 4;
    return (
      pad * 2 +
      (title ? this.measure(title, { size: 10.5, bold: true, width: innerWidth }) + 2 * this.k : 0) +
      this.measure(body, { size: 9.5, width: innerWidth })
    );
  }

  // A tinted box with an accent bar on the left.
  callout({ title, body, fill, accent, titleColor = COLORS.text }) {
    const pad = 12 * this.k;
    const innerX = this.left + 12 + 4;
    const innerWidth = this.width - 24 - 4;
    const height = this.calloutHeight({ title, body });
    this.ensure(height + 10);
    const top = this.y;
    this.page.drawRectangle({ x: this.left, y: top - height, width: this.width, height, color: fill });
    this.page.drawRectangle({ x: this.left, y: top - height, width: 4, height, color: accent });
    this.y -= pad;
    if (title) this.text(title, { size: 10.5, bold: true, color: titleColor, x: innerX, width: innerWidth, after: 2 });
    this.text(body, { size: 9.5, x: innerX, width: innerWidth });
    this.y = top - height - 12 * this.k;
  }
}

function drawHeader(w, { name, companyName, date, result, logo }) {
  const { page, fonts } = w;
  let headerHeight = 22;
  if (logo) {
    const height = 30;
    const width = (logo.width / logo.height) * height;
    page.drawImage(logo, { x: w.left, y: w.y - height, width, height });
    headerHeight = height + 10;
  } else {
    page.drawText("Improwised Technologies", { x: w.left, y: w.y - 11, size: 11, font: fonts.bold, color: COLORS.brand });
  }
  const right = D.title;
  page.drawText(right, {
    x: w.right - fonts.regular.widthOfTextAtSize(right, 9),
    y: w.y - headerHeight + 14,
    size: 9,
    font: fonts.regular,
    color: COLORS.muted,
  });
  w.y -= headerHeight;
  page.drawRectangle({ x: w.left, y: w.y, width: w.width, height: 2, color: COLORS.brand });
  w.y -= 28;

  w.text("DPDP Readiness Results", { size: 24, bold: true, lineHeight: 1.2, after: 6 });
  w.text(`Prepared for ${name}${companyName ? `, ${companyName}` : ""} · ${date}`, { size: 9.5, color: COLORS.muted, after: 8 });
  w.text(
    `Based on your answers, here's how ready your business is for the DPDP Act. You answered ${result.plan.questions.length} questions that apply to you.`,
    { size: 10.5, color: COLORS.muted, after: 14 }
  );
}

function drawPill(w, label, tone, x, y, size = 10) {
  const width = w.fonts.bold.widthOfTextAtSize(label, size) + 20;
  w.page.drawRectangle({ x, y: y - 19, width, height: 19, borderColor: tone.color, borderWidth: 1.2, color: tone.soft });
  w.page.drawText(label, { x: x + 10, y: y - 14, size, font: w.fonts.bold, color: tone.color });
  return width;
}

function drawBar(w, x, y, width, height, value, tone) {
  w.page.drawRectangle({ x, y: y - height, width, height, color: COLORS.track });
  if (value > 0) w.page.drawRectangle({ x, y: y - height, width: (width * value) / 100, height, color: tone.color });
}

// The overall score is the main card on the left; the two area scores are
// smaller cards stacked on the right.
function drawCards(w, result) {
  const gap = 10;
  const mainWidth = w.width * 0.56;
  const subWidth = w.width - mainWidth - gap;
  const pad = 14;
  const [main, ...subs] = D.cards;

  const subHeight = (c) => {
    const v = result.cards[c.id];
    const cap = v === null ? "Not part of your check" : c.caption;
    return pad + 14 + 6 + w.measure(c.name, { size: 9.5, bold: true, width: subWidth - pad * 2 }) + 30 + (v === null ? 0 : 10) + w.measure(cap, { size: 8, width: subWidth - pad * 2 }) + pad;
  };
  const subHeights = subs.map(subHeight);
  const height = Math.max(subHeights[0] + gap + subHeights[1], 190);
  subHeights[1] = height - gap - subHeights[0];
  w.ensure(height + 14);
  const top = w.y;

  // Main card
  {
    const v = result.cards[main.id];
    const tone = toneOf(v);
    const x = w.left;
    const inner = mainWidth - pad * 2;
    w.page.drawRectangle({ x, y: top - height, width: mainWidth, height, borderColor: tone.color, borderWidth: 1.6, color: COLORS.white });
    const bigSize = 46;
    const contentHeight =
      14 + 10 +
      w.measure(main.name, { size: 12, bold: true, width: inner }) + 4 +
      bigSize * 0.8 + 16 +
      (v === null ? 0 : 18) +
      w.measure(main.caption, { size: 9, width: inner });
    let y = top - Math.max(pad, (height - contentHeight) / 2);
    y -= w.chip(main.chip, x + pad, y) + 10;
    y -= w.linesAt(main.name, { x: x + pad, y, size: 12, bold: true, width: inner }) + 4;
    const big = v === null ? "n/a" : `${v}%`;
    w.page.drawText(big, { x: x + pad, y: y - bigSize * 0.8, size: bigSize, font: w.fonts.bold, color: tone.color });
    const bigWidth = w.fonts.bold.widthOfTextAtSize(big, bigSize);
    drawPill(w, result.band.label, TONES[result.band.tone], x + pad + bigWidth + 14, y - bigSize * 0.35);
    y -= bigSize * 0.8 + 16;
    if (v !== null) {
      drawBar(w, x + pad, y, inner, 7, v, tone);
      y -= 18;
    }
    w.linesAt(main.caption, { x: x + pad, y, size: 9, color: COLORS.muted, width: inner });
  }

  // Sub cards
  let y0 = top;
  subs.forEach((c, i) => {
    const v = result.cards[c.id];
    const tone = toneOf(v);
    const x = w.left + mainWidth + gap;
    const inner = subWidth - pad * 2;
    const h = subHeights[i];
    w.page.drawRectangle({ x, y: y0 - h, width: subWidth, height: h, borderColor: COLORS.border, borderWidth: 0.75, color: COLORS.white });
    let y = y0 - pad;
    y -= w.chip(c.chip, x + pad, y) + 6;
    y -= w.linesAt(c.name, { x: x + pad, y, size: 9.5, bold: true, width: inner });
    const big = v === null ? "n/a" : `${v}%`;
    w.page.drawText(big, { x: x + pad, y: y - 22, size: 22, font: w.fonts.bold, color: tone.color });
    y -= 30;
    if (v !== null) {
      drawBar(w, x + pad, y, inner, 4.5, v, tone);
      y -= 10;
    }
    w.linesAt(v === null ? "Not part of your check" : c.caption, { x: x + pad, y, size: 8, color: COLORS.muted, width: inner });
    y0 -= h + gap;
  });

  w.y = top - height - 16;
}

function drawLevel(w, result) {
  w.heading("Your DPDP readiness level");
  w.ensure(30);
  const { page, fonts } = w;
  const label = "Current stage:";
  page.drawText(label, { x: w.left, y: w.y - 11, size: 10.5, font: fonts.bold, color: COLORS.text });
  drawPill(w, result.band.label, TONES[result.band.tone], w.left + fonts.bold.widthOfTextAtSize(label, 10.5) + 8, w.y + 4);
  w.y -= 28;
  w.text(result.band.text, { size: 10.5, after: 10 });
  const items = result.topGaps.length
    ? result.topGaps.slice(0, 3).map((g) => [`${AREA[Q[g.id].area]}: `, firstStep(Q[g.id].fix)])
    : [
        ["", "Keep your data list, notices and contracts up to date."],
        ["", "Test your breach plan and backups once a year."],
      ];
  w.text(result.topGaps.length ? "What to do first" : "What to do next", { size: 11, bold: true, after: 4 });
  for (const [lead, body] of items) {
    w.ensure(16);
    w.page.drawCircle({ x: w.left + 4, y: w.y - 6.5, size: 2, color: COLORS.brand });
    w.text(`${lead}${body}`, { size: 10, x: w.left + 14, width: w.width - 14, after: 3 });
  }
  w.y -= 8;
}

function drawGap(w, gap, answers) {
  const q = Q[gap.id];
  const innerX = w.left + 14;
  const innerWidth = w.width - 14;
  const titleHeight = w.measure(q.q, { size: 11.5, bold: true, width: innerWidth });
  w.ensure(14 + 8 + titleHeight + 70);

  const top = w.y;
  const startPage = w.page;
  w.y -= 2 * w.k;
  w.chip(AREA[q.area], innerX, w.y);
  w.y -= 14 + 6 * w.k;
  w.text(q.q, { size: 11.5, bold: true, x: innerX, width: innerWidth, after: 6 });

  const labelled = (label, body, opts = {}) => {
    w.ensure(28);
    w.text(label, { size: 8.5, bold: true, color: COLORS.brand, x: innerX, width: innerWidth, after: 1 });
    w.text(body, { size: 10, x: innerX, width: innerWidth, after: 7, ...opts });
  };
  labelled("Your answer", `${answerText(gap.id, answers)} (${Math.round(gap.points * 100)}% of the points)`);
  labelled("What to fix", q.fix);
  labelled("Why it matters", `${q.why} Law: ${q.ref}.`, { size: 9, color: COLORS.muted });

  if (w.page === startPage) {
    startPage.drawRectangle({ x: w.left, y: w.y + 4, width: 3, height: top - w.y - 4, color: COLORS.brand });
  }
  w.y -= 4 * w.k;
  w.rule();
  w.y -= 14 * w.k;
}

function drawInfoGap(w, info) {
  w.ensure(110);
  w.y -= 6 * w.k;
  w.chip(`${AREA[Q[info.id].area]} · information only`, w.left, w.y);
  w.y -= 14 + 8 * w.k;
  w.text("If you're named a Significant Data Fiduciary", { size: 13, bold: true, after: 4 });
  w.text(D.notes.sdfInfo, { size: 9.5, color: COLORS.muted, after: 8 });
  if (info.missing.length) {
    w.text("You would still need:", { size: 10.5, bold: true, after: 3 });
    for (const m of info.missing) {
      w.ensure(16);
      w.page.drawCircle({ x: w.left + 4, y: w.y - 6.5, size: 2, color: COLORS.brand });
      w.text(m, { size: 10, x: w.left + 14, width: w.width - 14, after: 3 });
    }
  } else {
    w.text("You already have all four extra duties covered.", { size: 10 });
  }
  w.y -= 10 * w.k;
}

/**
 * @param {object} input
 * @param {ReturnType<import("./scoring.js").score>} input.result
 * @param {object} input.answers
 * @param {string} input.name
 * @param {string} input.companyName  may be empty
 * @param {string} input.date  e.g. "7 December 2026"
 * @param {{ regular: ArrayBuffer, bold: ArrayBuffer }} input.fontBytes
 */
// Progressively tighter layouts for pages 2 onwards, tried only when the
// normal layout would leave a nearly empty last page.
const TIGHTER_LAYOUTS = [
  { spacing: 0.85, scale: 1 },
  { spacing: 0.8, scale: 0.93 },
  { spacing: 0.75, scale: 0.86 },
];

export async function buildReportPdf(input) {
  const first = await renderReport(input, {});
  if (first.pageCount > 2 && first.lastPageUsed < 220) {
    for (const layout of TIGHTER_LAYOUTS) {
      const tighter = await renderReport(input, layout);
      if (tighter.pageCount < first.pageCount) return tighter.bytes;
    }
  }
  return first.bytes;
}

async function renderReport({ result, answers, name, companyName, date, fontBytes, logoBytes }, layout) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle("DPDP Readiness Results");
  doc.setAuthor("Improwised Technologies");
  doc.setSubject(D.title);

  const fonts = {
    regular: await doc.embedFont(fontBytes.regular, { subset: true }),
    bold: await doc.embedFont(fontBytes.bold, { subset: true }),
  };
  const logo = logoBytes ? await doc.embedPng(logoBytes) : null;
  const w = new Writer(doc, fonts, layout);

  w.firstPage(() => {
    drawHeader(w, { name, companyName, date, result, logo });

    if (result.redFlags.length) {
      w.callout({
        title: `${D.scoring.redFlag.title}: ${result.redFlags.map((id) => AREA[Q[id].area]).join(" and ")}`,
        body: D.scoring.redFlag.text,
        fill: COLORS.warnSoft,
        accent: COLORS.warn,
        titleColor: COLORS.warn,
      });
    }

    drawCards(w, result);
    drawLevel(w, result);

    for (const k of result.plan.notes.filter((n) => ["partial", "partialStaff", "employees", "exemption"].includes(n))) {
      w.callout({ title: "Note", body: D.notes[k], fill: COLORS.brandSoft, accent: COLORS.brand, titleColor: COLORS.brand });
    }
  });

  if (result.topGaps.length) {
    w.heading("Your top gaps", "Ordered by risk: the biggest point losses on the highest-penalty areas come first.");
    result.topGaps.forEach((g) => drawGap(w, g, answers));
  }

  result.infoGaps.forEach((g) => drawInfoGap(w, g));

  // Closing block stays together on one page.
  const help = {
    title: "Want help closing these gaps?",
    body: "Our team can walk you through your results and what to fix first. Reply to this email, or get in touch at https://www.improwised.com/contact/",
  };
  const deadline = `Deadline: ${D.banner}`;
  const disclaimer = `${D.disclaimer} Penalty figures are the maximums in the DPDP Act Schedule.`;
  w.ensure(
    4 * w.k +
      w.calloutHeight(help) + 12 * w.k +
      w.measure(deadline, { size: 8.5 }) + 6 * w.k +
      w.measure(disclaimer, { size: 8.5 })
  );
  w.y -= 4 * w.k;
  w.callout({ ...help, fill: COLORS.brandSoft, accent: COLORS.brand });
  w.text(deadline, { size: 8.5, color: COLORS.muted, after: 6 });
  w.text(disclaimer, { size: 8.5, color: COLORS.muted });

  const lastPageUsed = (PAGE.height - MARGIN - w.y) * w.s;
  w.endPage();

  // Footer on every page.
  const total = w.pages.length;
  w.pages.forEach((page, i) => {
    const left = `Improwised Technologies · ${D.title}`;
    const right = `Page ${i + 1} of ${total}`;
    page.drawLine({ start: { x: MARGIN, y: 40 }, end: { x: PAGE.width - MARGIN, y: 40 }, thickness: 0.5, color: COLORS.border });
    page.drawText(left, { x: MARGIN, y: 27, size: 8, font: fonts.regular, color: COLORS.muted });
    page.drawText(right, {
      x: PAGE.width - MARGIN - fonts.regular.widthOfTextAtSize(right, 8),
      y: 27,
      size: 8,
      font: fonts.regular,
      color: COLORS.muted,
    });
  });

  return { bytes: await doc.save(), pageCount: total, lastPageUsed };
}
