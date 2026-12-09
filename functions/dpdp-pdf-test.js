// Test endpoint: builds the real DPDP readiness PDF (same modules as the main
// site, imported from ../src) for a fixed sample of answers and emails it to
// the address from the form. Checks that pdf-lib, @pdf-lib/fontkit, the
// fonts/logo in public/ and worker-mailer all work on Cloudflare.
import { WorkerMailer } from "worker-mailer";
import { env } from "cloudflare:workers";
import { score } from "../src/dpdp-readiness/scoring.js";
import { buildReportPdf } from "../src/dpdp-readiness/report-pdf.js";

const EMAIL_PATTERN = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

// A fixed "Gaps to close" result, so every test email gets the same report.
const SAMPLE_PROFILE = { P1: "india", P2: ["public"], P3: "yes", P4: "no" };
const SAMPLE_ANSWERS = {
  Q1: 1, Q2: 1, Q3: 0, Q4: 1, Q5: 1, Q6: [0, 1, 2], Q7: [2],
  Q8: 1, Q9: 1, Q10: 0, Q11: 1, Q12: 0,
};

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function toBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function loadAsset(context, path) {
  const res = await context.env.ASSETS.fetch(new URL(path, context.request.url));
  if (!res.ok) throw new Error(`${path} returned ${res.status}`);
  return res.arrayBuffer();
}

export async function onRequestPost(context) {
  const { request } = context;

  // Only this site's own form may trigger an email.
  const origin = request.headers.get("Origin");
  if (origin !== new URL(request.url).origin) {
    return json({ error: "Forbidden" }, 403);
  }

  let step = "read-form";
  try {
    const { name, email } = await request.json();
    if (typeof name !== "string" || !name.trim() || name.length > 120) {
      return json({ error: "Name is required" }, 400);
    }
    if (typeof email !== "string" || !EMAIL_PATTERN.test(email)) {
      return json({ error: "A valid email is required" }, 400);
    }

    step = "load-fonts-and-logo";
    const [regular, bold, logoBytes] = await Promise.all([
      loadAsset(context, "/fonts/noto-sans/NotoSans-Regular.ttf"),
      loadAsset(context, "/fonts/noto-sans/NotoSans-Bold.ttf"),
      loadAsset(context, "/img/logo.png"),
    ]);

    step = "build-pdf";
    const result = score(SAMPLE_PROFILE, SAMPLE_ANSWERS);
    const pdf = await buildReportPdf({
      result,
      answers: SAMPLE_ANSWERS,
      name: name.replace(/[\r\n]+/g, " ").trim(),
      companyName: "",
      date: new Date().toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      }),
      fontBytes: { regular, bold },
      logoBytes,
    });

    step = "send-email";
    const mailer = await WorkerMailer.connect({
      host: env.SMTP_HOST,
      port: parseInt(env.SMTP_PORT),
      secure: env.SMTP_SECURE === "true",
      credentials: { username: env.SMTP_USER, password: env.SMTP_PASS },
      authType: "login",
    });
    await mailer.send({
      from: { email: env.SMTP_FROM },
      to: { email },
      subject: `DPDP PDF test: ${result.overall}% (${result.band.label})`,
      html: `<p>This is a test of the DPDP readiness PDF on Cloudflare.</p>
<p>Sample result: <strong>${result.overall}%</strong>, ${result.band.label}. The PDF is attached.</p>`,
      attachments: [
        {
          filename: "DPDP-Readiness-Results.pdf",
          content: toBase64(pdf),
          mimeType: "application/pdf",
        },
      ],
    });

    return json({ success: true, pdfBytes: pdf.length, overall: result.overall }, 200);
  } catch (err) {
    console.error(`DPDP PDF test failed at ${step}:`, err);
    return json({ error: `Failed at ${step}`, detail: String(err?.message ?? err) }, 500);
  }
}
