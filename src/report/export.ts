/**
 * DepositProof Evidence Pack Exporter (src/report/export.ts)
 *
 * Converts a ComparisonReport (with optional renter review edits) into:
 * - Clean JSON evidence bundle (with mandatory non-legal disclaimer + privacy audit)
 * - Self-contained, print-ready HTML/PDF evidence report with side-by-side frames,
 *   timestamps, cleaning vs damage separation, and adversarial skeptic audit trail.
 *
 * Security: All dynamic strings are strictly HTML-escaped; image refs are restricted
 * to safe `data:image/jpeg;base64,...` or `data:image/png;base64,...` strings.
 */

import {
  EVIDENCE_DISCLAIMER,
  type ComparisonReport,
  type FinalFinding,
  type FindingLabel,
  type RenterReviewStatus,
} from "../pipeline/types.ts";

export interface RenterReviewOverride {
  status: RenterReviewStatus;
  note?: string;
  labelOverride?: FindingLabel;
}

export interface ExportOptions {
  roomName?: string;
  propertyNote?: string;
  moveInDate?: string;
  moveOutDate?: string;
  renterOverrides?: Record<string, RenterReviewOverride>;
  includeDismissed?: boolean;
}

const LABEL_META: Record<
  FindingLabel,
  { title: string; badgeBg: string; badgeText: string; border: string; explanation: string }
> = {
  new: {
    title: "Possible New Damage",
    badgeBg: "#fee2e2",
    badgeText: "#991b1b",
    border: "#fca5a5",
    explanation: "Permanent physical mark visible at move-out that was not seen at move-in.",
  },
  cleaning: {
    title: "Cleaning Item (Not Permanent Damage)",
    badgeBg: "#fef3c7",
    badgeText: "#92400e",
    border: "#fcd34d",
    explanation: "Removable surface dirt, grease, limescale, dust, or spill rather than structural damage.",
  },
  already_there: {
    title: "Already Present at Move-In",
    badgeBg: "#dbeafe",
    badgeText: "#1e40af",
    border: "#93c5fd",
    explanation: "Visible in both move-in and move-out footage — pre-existing condition.",
  },
  cant_tell: {
    title: "Can't Tell (Insufficient Visual Evidence)",
    badgeBg: "#f3f4f6",
    badgeText: "#374151",
    border: "#d1d5db",
    explanation: "Footage was blurry, poorly lit, or showed non-overlapping areas — abstained to avoid guessing.",
  },
  no_change: {
    title: "No Visible Physical Change",
    badgeBg: "#dcfce7",
    badgeText: "#166534",
    border: "#86efac",
    explanation: "Matched surface looks physically consistent between move-in and move-out.",
  },
};

export function escapeHtml(input: string): string {
  return String(input)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeImageDataUrl(ref: string | undefined): string | null {
  if (!ref) return null;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(ref)) {
    return ref;
  }
  return null;
}

export function applyRenterReviews(
  report: ComparisonReport,
  overrides: Record<string, RenterReviewOverride> = {},
): ComparisonReport {
  const updatedFindings: FinalFinding[] = report.findings.map((finding) => {
    const ov = overrides[finding.findingId];
    if (!ov) return { ...finding, renterReview: { ...finding.renterReview } };
    return {
      ...finding,
      label: ov.labelOverride ?? finding.label,
      renterReview: {
        status: ov.status,
        note: ov.note !== undefined ? ov.note : finding.renterReview.note,
      },
    };
  });

  return {
    ...report,
    disclaimer: report.disclaimer?.trim() ? report.disclaimer : EVIDENCE_DISCLAIMER,
    findings: updatedFindings,
  };
}

export function exportReportJson(report: ComparisonReport, options: ExportOptions = {}): string {
  const reviewed = applyRenterReviews(report, options.renterOverrides);
  const findings = options.includeDismissed
    ? reviewed.findings
    : reviewed.findings.filter((f) => f.renterReview.status !== "dismissed");

  const payload = {
    schemaVersion: reviewed.schemaVersion,
    exportedAt: new Date().toISOString(),
    disclaimer: EVIDENCE_DISCLAIMER,
    metadata: {
      roomName: options.roomName ?? "Unspecified Room",
      propertyNote: options.propertyNote ?? "",
      moveInDate: options.moveInDate ?? "",
      moveOutDate: options.moveOutDate ?? "",
    },
    model: reviewed.model,
    privacyAudit: reviewed.privacyAudit,
    localPrecheck: reviewed.localPrecheck,
    overallLabel: reviewed.overallLabel,
    findings,
  };

  return JSON.stringify(payload, null, 2);
}

function renderFindingCard(finding: FinalFinding): string {
  const meta = LABEL_META[finding.label];
  const inImg = sanitizeImageDataUrl(finding.moveInImageRef);
  const outImg = sanitizeImageDataUrl(finding.moveOutImageRef);
  const downgradeBadge = finding.wasDowngradedBySkeptic
    ? `<span class="chip chip-skeptic">Skeptic check revised from ${escapeHtml(finding.initialLabel)} &rarr; ${escapeHtml(finding.label)}</span>`
    : "";

  const imagesHtml =
    inImg || outImg
      ? `<div class="frame-grid">
          <figure>
            ${inImg ? `<img src="${inImg}" alt="Move-in frame at ${finding.moveInTimestampSec}s" />` : `<div class="frame-placeholder">No move-in still attached</div>`}
            <figcaption>Move-In &middot; t=${escapeHtml(String(finding.moveInTimestampSec))}s</figcaption>
          </figure>
          <figure>
            ${outImg ? `<img src="${outImg}" alt="Move-out frame at ${finding.moveOutTimestampSec}s" />` : `<div class="frame-placeholder">No move-out still attached</div>`}
            <figcaption>Move-Out &middot; t=${escapeHtml(String(finding.moveOutTimestampSec))}s</figcaption>
          </figure>
        </div>`
      : `<p class="timestamps">Matched timestamps: Move-In <strong>t=${escapeHtml(String(finding.moveInTimestampSec))}s</strong> vs Move-Out <strong>t=${escapeHtml(String(finding.moveOutTimestampSec))}s</strong></p>`;

  const renterNoteHtml = finding.renterReview.note.trim()
    ? `<p class="renter-note"><strong>Renter note:</strong> ${escapeHtml(finding.renterReview.note.trim())}</p>`
    : "";

  return `<article class="card" style="border-left: 5px solid ${meta.border};">
    <div class="card-header">
      <div>
        <span class="badge" style="background:${meta.badgeBg};color:${meta.badgeText};">${escapeHtml(meta.title)}</span>
        ${downgradeBadge}
      </div>
      <span class="review-pill review-${escapeHtml(finding.renterReview.status)}">Renter status: ${escapeHtml(finding.renterReview.status)}</span>
    </div>
    <h3>${escapeHtml(finding.area)}</h3>
    <p class="summary">${escapeHtml(finding.summary)}</p>
    ${imagesHtml}
    <dl class="evidence-dl">
      <dt>Move-in visual observation</dt>
      <dd>${escapeHtml(finding.moveInEvidence)}</dd>
      <dt>Move-out visual observation</dt>
      <dd>${escapeHtml(finding.moveOutEvidence)}</dd>
      <dt>Adversarial disprove check</dt>
      <dd>${escapeHtml(finding.skepticNote)}</dd>
    </dl>
    ${renterNoteHtml}
  </article>`;
}

export function exportReportHtml(report: ComparisonReport, options: ExportOptions = {}): string {
  const reviewed = applyRenterReviews(report, options.renterOverrides);
  const visibleFindings = options.includeDismissed
    ? reviewed.findings
    : reviewed.findings.filter((f) => f.renterReview.status !== "dismissed");

  const roomName = escapeHtml(options.roomName ?? "Rental Room");
  const propertyLine = options.propertyNote?.trim()
    ? `<p class="meta-line"><strong>Reference:</strong> ${escapeHtml(options.propertyNote.trim())}</p>`
    : "";
  const datesLine =
    options.moveInDate || options.moveOutDate
      ? `<p class="meta-line"><strong>Dates:</strong> Move-in ${escapeHtml(options.moveInDate || "unspecified")} &rarr; Move-out ${escapeHtml(options.moveOutDate || "unspecified")}</p>`
      : "";

  const counts: Record<FindingLabel, number> = {
    new: 0,
    cleaning: 0,
    already_there: 0,
    cant_tell: 0,
    no_change: 0,
  };
  for (const f of visibleFindings) {
    counts[f.label]++;
  }

  const privacyOk =
    reviewed.privacyAudit.metadataStripped &&
    reviewed.privacyAudit.audioStripped &&
    reviewed.privacyAudit.uploadsDeleted &&
    reviewed.privacyAudit.locationTagsAfter.length === 0;

  const custody = reviewed.privacyAudit.chainOfCustody;
  const custodyHtml = custody
    ? `<section class="custody-box">
      <strong>Original File Chain-of-Custody (keep your original unedited MP4s for UK TDS/DPS/MyDeposits adjudication):</strong>
      <div>Move-in SHA-256: <code>${escapeHtml(custody.moveInSha256.slice(0, 24))}&hellip;</code>${custody.moveInRecordedAt ? ` &middot; Recorded: ${escapeHtml(custody.moveInRecordedAt)}` : ""}</div>
      <div>Move-out SHA-256: <code>${escapeHtml(custody.moveOutSha256.slice(0, 24))}&hellip;</code>${custody.moveOutRecordedAt ? ` &middot; Recorded: ${escapeHtml(custody.moveOutRecordedAt)}` : ""}</div>
    </section>`
    : "";

  const cardsHtml =
    visibleFindings.length > 0
      ? visibleFindings.map(renderFindingCard).join("\n")
      : `<p class="empty">No active visual findings to display.</p>`;

  return `<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DepositProof Visual Evidence Pack — ${roomName}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #111827;
      background: #f9fafb;
      margin: 0;
      padding: 24px;
      line-height: 1.5;
    }
    .page {
      max-width: 900px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #e5e7eb;
      border-radius: 10px;
      padding: 28px 32px;
    }
    .disclaimer {
      background: #fffbeb;
      border: 1px solid #f59e0b;
      color: #78350f;
      border-radius: 8px;
      padding: 12px 16px;
      font-size: 13px;
      margin-bottom: 20px;
    }
    header { border-bottom: 1px solid #e5e7eb; padding-bottom: 16px; margin-bottom: 20px; }
    h1 { margin: 0 0 6px; font-size: 24px; }
    h2 { font-size: 17px; margin: 24px 0 12px; }
    h3 { font-size: 16px; margin: 10px 0 6px; }
    .meta-line { margin: 4px 0; font-size: 14px; color: #374151; }
    .stats {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 10px;
      margin: 16px 0;
    }
    .stat {
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      padding: 10px 12px;
      background: #f9fafb;
    }
    .stat strong { display: block; font-size: 20px; }
    .stat span { font-size: 12px; color: #4b5563; }
    .privacy-box {
      background: #f0fdf4;
      border: 1px solid #86efac;
      color: #166534;
      border-radius: 8px;
      padding: 10px 14px;
      font-size: 13px;
      margin-bottom: 20px;
    }
    .privacy-warn {
      background: #fef2f2;
      border-color: #fca5a5;
      color: #991b1b;
    }
    .custody-box {
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      color: #1e3a8a;
      border-radius: 8px;
      padding: 10px 14px;
      font-size: 12px;
      margin-bottom: 16px;
    }
    .custody-box code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
    }
    .card {
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      padding: 16px 18px;
      margin-bottom: 16px;
      background: #ffffff;
      break-inside: avoid;
    }
    .card-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: 999px;
    }
    .chip-skeptic {
      display: inline-block;
      font-size: 11px;
      background: #eef2ff;
      color: #3730a3;
      padding: 3px 8px;
      border-radius: 999px;
      margin-left: 6px;
    }
    .review-pill {
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 6px;
      background: #f3f4f6;
      color: #374151;
    }
    .review-confirmed { background: #dcfce7; color: #166534; }
    .review-disputed { background: #fee2e2; color: #991b1b; }
    .summary { margin: 6px 0 12px; font-size: 14px; }
    .frame-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin: 12px 0;
    }
    figure { margin: 0; border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; background: #111827; }
    figure img { width: 100%; height: auto; display: block; }
    figcaption { background: #f9fafb; color: #374151; font-size: 12px; padding: 6px 10px; }
    .frame-placeholder { color: #9ca3af; font-size: 12px; padding: 32px 12px; text-align: center; }
    .timestamps { font-size: 13px; color: #4b5563; margin: 8px 0; }
    .evidence-dl { margin: 10px 0 0; font-size: 13px; }
    .evidence-dl dt { font-weight: 600; color: #374151; margin-top: 8px; }
    .evidence-dl dd { margin: 2px 0 0; color: #1f2937; }
    .renter-note {
      margin: 12px 0 0;
      padding: 8px 12px;
      background: #f3f4f6;
      border-radius: 6px;
      font-size: 13px;
    }
    footer {
      margin-top: 24px;
      padding-top: 14px;
      border-top: 1px solid #e5e7eb;
      font-size: 12px;
      color: #6b7280;
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .page { border: none; padding: 0; max-width: none; }
    }
  </style>
</head>
<body>
  <main class="page">
    <div class="disclaimer"><strong>Important Notice:</strong> ${escapeHtml(EVIDENCE_DISCLAIMER)}</div>
    <header>
      <h1>DepositProof Visual Evidence Pack &mdash; ${roomName}</h1>
      ${propertyLine}
      ${datesLine}
      <p class="meta-line"><strong>Generated:</strong> ${escapeHtml(reviewed.generatedAt)} &middot; <strong>Model:</strong> ${escapeHtml(reviewed.model.modelId)} (${escapeHtml(reviewed.model.provider)}, ${escapeHtml(reviewed.model.mode)})</p>
    </header>

    <section class="privacy-box ${privacyOk ? "" : "privacy-warn"}">
      <strong>Privacy Verification:</strong>
      Metadata/GPS stripped: ${reviewed.privacyAudit.metadataStripped ? "YES" : "NO"}
      (${reviewed.privacyAudit.locationTagsBefore.length} sensitive tag(s) removed &rarr; ${reviewed.privacyAudit.locationTagsAfter.length} remaining)
      &middot; Audio stripped: ${reviewed.privacyAudit.audioStripped ? "YES" : "NO"}
      &middot; Temporary uploads deleted: ${reviewed.privacyAudit.uploadsDeleted ? "YES" : "NO"}
    </section>

    ${custodyHtml}

    <section class="stats" aria-label="Finding summary counts">
      <div class="stat"><strong>${counts.new}</strong><span>Possible New Damage</span></div>
      <div class="stat"><strong>${counts.cleaning}</strong><span>Cleaning Items</span></div>
      <div class="stat"><strong>${counts.already_there}</strong><span>Already There</span></div>
      <div class="stat"><strong>${counts.cant_tell}</strong><span>Can't Tell</span></div>
      <div class="stat"><strong>${counts.no_change}</strong><span>No Change</span></div>
    </section>

    <section>
      <h2>Timestamped Findings (${visibleFindings.length})</h2>
      ${cardsHtml}
    </section>

    <footer>
      <p>${escapeHtml(EVIDENCE_DISCLAIMER)}</p>
      <p>Local quality gate: ${escapeHtml(reviewed.localPrecheck.localGateOutcome)} (${escapeHtml(reviewed.localPrecheck.localGateReason)}) &middot; Best cross-video match score: ${escapeHtml(reviewed.localPrecheck.bestMatchScore.toFixed(3))}</p>
    </footer>
  </main>
</body>
</html>`;
}
