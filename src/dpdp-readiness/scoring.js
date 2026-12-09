// DPDP Readiness Check (v3): show/hide rules and scoring. A port of the
// reference demo's flow script (plan, points, toggle, score). Shared by the
// quiz (browser) and the Cloudflare function so both always agree.
//   profile: { P1: "india", P2: ["public","staff"], P3: "no", P4: "maybe" }
//   answers: { Q1: 0, Q6: [0,2], ... }  single = option index, multi = array of option indexes
import D from "./questions.json" with { type: "json" };

export { D };

export const Q = Object.fromEntries(D.questions.map((q) => [q.id, q]));
export const P = Object.fromEntries(D.profile.map((p) => [p.id, p]));
export const AREA = Object.fromEntries(D.areas.map((a) => [a.id, a.name]));
const ORDER = D.questions.map((q) => q.id);

// Which scored questions to show, which are information only, and which notes apply.
export function plan(profile) {
  const p = profile || {};
  const P2 = p.P2 || [];
  const out = { end: false, questions: [], scored: [], info: [], notes: [] };
  if (p.P1 === "none") {
    out.end = true;
    out.notes.push("none");
    return out;
  }

  const hasStaff = P2.includes("staff");
  const staffOnly = P2.length === 1 && hasStaff;
  const foreign = p.P1 === "foreign";
  let set;
  if (foreign) {
    set = new Set(D.rules.partial);
    out.notes.push("partial");
    if (hasStaff) {
      D.rules.employeeSet.forEach((id) => set.add(id));
      out.notes.push("partialStaff");
    }
  } else {
    set = new Set(D.rules.full);
    if (staffOnly) {
      D.rules.employeesOnlyHides.forEach((id) => set.delete(id));
      out.notes.push("employees");
    }
    if (p.P3 === "no") set.delete("Q11");
    if (p.P3 === "exempt" && set.has("Q11")) out.notes.push("exemption");
  }

  // Q13: not for the partial check without staff (Section 17(1)(d) exempts that work from Section 10).
  const q13Allowed = !(foreign && !hasStaff);
  if (q13Allowed && p.P4 === "named") set.add("Q13");
  if (q13Allowed && (p.P4 === "maybe" || p.P4 === "unsure")) {
    set.add("Q13");
    out.info.push("Q13");
    out.notes.push("sdfInfo");
  }

  out.questions = ORDER.filter((id) => set.has(id));
  out.scored = out.questions.filter((id) => !out.info.includes(id));
  return out;
}

// Points (0 to 1) for one question. Unanswered = 0.
export function points(q, a) {
  if (a === undefined || a === null) return 0;
  if (q.type === "multi") {
    const picks = Array.isArray(a) ? a : [];
    if (picks.some((i) => q.options[i] && q.options[i].none)) return 0;
    const real = q.options.filter((o) => !o.none).length;
    return picks.filter((i) => q.options[i] && !q.options[i].none).length / real;
  }
  return q.options[a] ? q.options[a].s : 0;
}

// Tick-all helper: picking "None of these" clears the rest; picking anything else clears "None".
export function toggle(q, picks, i) {
  let s = new Set(picks || []);
  if (s.has(i)) s.delete(i);
  else if (q.options[i].none) s = new Set([i]);
  else {
    q.options.forEach((o, j) => {
      if (o.none) s.delete(j);
    });
    s.add(i);
  }
  return [...s].sort((a, b) => a - b);
}

const pct = (got, max) => (max > 0 ? Math.round((got / max) * 100) : null);

export function score(profile, answers) {
  const pl = plan(profile);
  const a = answers || {};
  if (pl.end) return { plan: pl, end: true };

  const per = {};
  pl.questions.forEach((id) => {
    per[id] = points(Q[id], a[id]);
  });

  const sum = (ids) => ids.reduce((t, id) => t + per[id] * Q[id].weight, 0);
  const max = (ids) => ids.reduce((t, id) => t + Q[id].weight, 0);
  const highIds = D.cards.find((c) => c.id === "high").questions;
  const high = pl.scored.filter((id) => highIds.includes(id));
  const core = pl.scored.filter((id) => !highIds.includes(id));

  const overall = pct(sum(pl.scored), max(pl.scored));
  const band = D.bands.find((b) => overall >= b.min);
  const rf = D.scoring.redFlag;
  const redFlags = rf.questions.filter(
    (id) => pl.scored.includes(id) && per[id] < rf.below
  );
  const gaps = pl.scored
    .filter((id) => per[id] < 1)
    .map((id) => ({
      id,
      points: per[id],
      weight: Q[id].weight,
      loss: (1 - per[id]) * Q[id].weight,
    }))
    .sort((x, y) => y.loss - x.loss || ORDER.indexOf(x.id) - ORDER.indexOf(y.id));
  const infoGaps = pl.info.map((id) => ({
    id,
    missing: Q[id].options
      .filter((o, i) => !o.none && !(a[id] || []).includes(i))
      .map((o) => o.t),
  }));

  return {
    plan: pl,
    end: false,
    per,
    maxPoints: max(pl.scored),
    points: Math.round(sum(pl.scored) * 100) / 100,
    overall,
    band,
    cards: { overall, high: pct(sum(high), max(high)), core: pct(sum(core), max(core)) },
    redFlags,
    gaps,
    topGaps: gaps.slice(0, 5),
    infoGaps,
  };
}

// The steps the user walks through: 4 profile questions, then the questions that apply.
export function steps(profile) {
  if (profile.P1 === "none") return ["P1"];
  return ["P1", "P2", "P3", "P4", ...plan(profile).questions];
}

export function isAnswered(id, profile, answers) {
  const v = id[0] === "P" ? profile[id] : answers[id];
  return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null;
}

export function answerText(id, answers) {
  const q = Q[id];
  const a = answers[id];
  if (q.type === "multi")
    return (a || []).length ? a.map((i) => q.options[i].t).join("; ") : "Nothing ticked";
  return a !== undefined ? q.options[a].t : "Not answered";
}

// First sentence of a fix, for the "What to do first" list.
export function firstStep(fix) {
  return fix.split(". ")[0].replace(/\.$/, "") + ".";
}

/** Server-side check that every answer refers to a real option. */
export function isValidSubmission(profile, answers) {
  if (!profile || typeof profile !== "object" || !answers || typeof answers !== "object")
    return false;
  const hasOption = (id, v) => P[id].options.some((o) => o.id === v);
  if (!hasOption("P1", profile.P1) || profile.P1 === "none") return false;
  if (
    !Array.isArray(profile.P2) ||
    profile.P2.length === 0 ||
    !profile.P2.every((v) => hasOption("P2", v)) ||
    !hasOption("P3", profile.P3) ||
    !hasOption("P4", profile.P4)
  )
    return false;
  return plan(profile).questions.every((id) => {
    const q = Q[id];
    const a = answers[id];
    const valid = (i) => Number.isInteger(i) && i >= 0 && i < q.options.length;
    return q.type === "multi"
      ? Array.isArray(a) && a.length > 0 && a.every(valid)
      : valid(a);
  });
}
