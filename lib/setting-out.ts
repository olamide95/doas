/**
 * Setting-Out Certificate — issued once Monitoring has set out a billboard
 * site on the ground.
 *
 * One certificate is one Firestore doc at issuedDocuments/{code} (kind
 * "settingOutCertificate"), the same collection as letters, receipts and the
 * practising licence, so the public /verify/{code} page confirms it with a
 * single-document read. The QR code on the certificate opens that page and
 * the barcode carries the same code.
 *
 * Two ways in:
 *   • Quick certificates — staff pick a practitioner and one or more of their
 *     sites (or type a new site) on the Setting-out certificates screen.
 *     Written by /api/setting-out. The site file keeps a summary in
 *     practitionerSites/{id}.settingOutCertificate.
 *   • The third-party workflow — the Director's "issue setting-out
 *     certificate" action (lib/issued-documents.ts).
 * Both store the same `settingOut` block, so both print on the same template.
 *
 * No Firebase imports: shared by the API route, the dashboard and the public pages.
 */

import type { IssuedDocument } from "@/lib/issued-documents"

export const SETTING_OUT_KIND = "settingOutCertificate" as const
export const SETTING_OUT_TITLE = "Setting-Out Certificate"
export const SETTING_OUT_AUTHORITY = "Federal Capital Territory Administration"
export const SETTING_OUT_DEPARTMENT = "Department of Outdoor Advertisement and Signage"
export const SETTING_OUT_STATEMENT = "DOAS certifies that it inspected and set out the billboard site identified below on the stated date."
export const SETTING_OUT_SIGNATORY = "Azaki Sunday Kachiwoyi, PhD"
export const SETTING_OUT_SIGNATORY_TITLE = "Overseeing Director, DOAS"
/** Months the company has to develop the site after setting-out (term 3). */
export const DEVELOPMENT_MONTHS = 3

export const SETTING_OUT_TERMS: { title: string; text: string }[] = [
  {
    title: "Approved Dimensions.",
    text: "The company must erect the billboard to the approved width and height stated above. DOAS will revoke this certificate if either dimension differs from the approved size.",
  },
  {
    title: "Site and Billboard Type.",
    text: "The company must erect only the billboard type stated above and use the location and GPS coordinates established during setting-out.",
  },
  {
    title: "Development Deadline.",
    text: "The company must develop the site within three months from the date of setting-out stated above.",
  },
  {
    title: "Final Approval.",
    text: "This certificate does not constitute final approval. The company must obtain final approval from DOAS after erecting the billboard.",
  },
]

/** Billboard types offered in the quick grid (same list as the site file). Free text is also accepted. */
export const BILLBOARD_TYPES = [
  "Unipole",
  "Portrait",
  "LED Digital Screen",
  "Eye catcher",
  "Gantry",
  "Bridge Panel",
  "Rooftop",
  "Backlit",
  "Wall Drape",
  "48-Sheet",
  "96-Sheet",
  "Large Format",
  "Boxed Portrait",
  "Flat pole",
  "Lamp post",
] as const

/** FCT bounding box with a small margin — catches swapped or mistyped coordinates. */
export const FCT_BOUNDS = { latMin: 8.3, latMax: 9.5, lngMin: 6.7, lngMax: 7.7 }

/** Everything printed on the certificate besides the fixed text. */
export interface SettingOutFields {
  companyName: string
  siteLocation: string
  /** Kept as typed (decimal degrees) so the printed value matches what the officer recorded. */
  latitude: string
  longitude: string
  billboardType: string
  /** Metres, as typed. */
  widthM: string
  heightM: string
  /** YYYY-MM-DD */
  settingOutDate: string
}

/** One row of the quick grid. */
export interface SettingOutRowInput extends SettingOutFields {
  practitionerId: string
  /** Existing site — empty when the row creates a new site. */
  siteId: string
}

export type SettingOutErrors = Partial<Record<keyof SettingOutRowInput, string>>

/** Stored on the site file for lists and badges. */
export interface SettingOutSummary {
  code: string
  status: "valid" | "revoked"
  settingOutDate: string
  issuedAt: string
  issuedBy: string
  revokedReason?: string
}

export type SettingOutDocument = IssuedDocument & {
  kind: typeof SETTING_OUT_KIND
  settingOut?: SettingOutFields
  siteId?: string
  siteReferenceCode?: string
  doasPractitionerId?: string
  source?: "quick" | "workflow"
  revokedReason?: string
  updatedAt?: string
  updatedBy?: string
}

/* ------------------------------------------------------------------ *
 * Cleaning & validation — used by the grid and again by the API
 * ------------------------------------------------------------------ */

const squash = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim()

/** "9.0765 " → "9.0765"; "9,0765" → "9.0765". */
export function normaliseCoordinate(value: unknown) {
  return squash(value).replace(",", ".").replace(/[^\d.\-]/g, "")
}

/** "12.00" → "12"; "4,5" → "4.5". */
export function normaliseMetres(value: unknown) {
  const v = squash(value).replace(",", ".").replace(/[^\d.]/g, "")
  if (!v) return ""
  const n = Number(v)
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : v
}

export function cleanRow(input: Partial<SettingOutRowInput>): SettingOutRowInput {
  return {
    practitionerId: squash(input.practitionerId),
    siteId: squash(input.siteId),
    companyName: squash(input.companyName).toUpperCase(),
    siteLocation: squash(input.siteLocation),
    latitude: normaliseCoordinate(input.latitude),
    longitude: normaliseCoordinate(input.longitude),
    billboardType: squash(input.billboardType),
    widthM: normaliseMetres(input.widthM),
    heightM: normaliseMetres(input.heightM),
    settingOutDate: squash(input.settingOutDate),
  }
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function dateParts(value: string) {
  const m = DATE_PATTERN.exec(value ?? "")
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null
  return { year, month, day }
}

export function todayIso(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
}

/** Expects a row already passed through cleanRow. */
export function validateRow(r: SettingOutRowInput): SettingOutErrors {
  const e: SettingOutErrors = {}
  if (!r.practitionerId) e.practitionerId = "Pick the practitioner"
  if (r.companyName.length < 2) e.companyName = "Company name is required"
  else if (r.companyName.length > 90) e.companyName = "90 characters at most"
  if (r.siteLocation.length < 5) e.siteLocation = "Describe the site location"
  else if (r.siteLocation.length > 160) e.siteLocation = "160 characters at most"

  const lat = Number(r.latitude)
  const lng = Number(r.longitude)
  if (!r.latitude || !Number.isFinite(lat)) e.latitude = "Decimal degrees, e.g. 9.0765"
  else if (lat < FCT_BOUNDS.latMin || lat > FCT_BOUNDS.latMax) e.latitude = "Outside the FCT — check for swapped values"
  if (!r.longitude || !Number.isFinite(lng)) e.longitude = "Decimal degrees, e.g. 7.3986"
  else if (lng < FCT_BOUNDS.lngMin || lng > FCT_BOUNDS.lngMax) e.longitude = "Outside the FCT — check for swapped values"

  if (!r.billboardType) e.billboardType = "Pick the billboard type"
  else if (r.billboardType.length > 40) e.billboardType = "40 characters at most"

  const w = Number(r.widthM)
  const h = Number(r.heightM)
  if (!r.widthM || !Number.isFinite(w) || w <= 0 || w > 200) e.widthM = "Width in metres (0–200)"
  if (!r.heightM || !Number.isFinite(h) || h <= 0 || h > 100) e.heightM = "Height in metres (0–100)"

  const parts = dateParts(r.settingOutDate)
  if (!parts) e.settingOutDate = "Pick the date of setting-out"
  else if (parts.year < 2000) e.settingOutDate = "Check the year"
  else {
    const limit = new Date()
    limit.setDate(limit.getDate() + 1)
    if (r.settingOutDate > todayIso(limit)) e.settingOutDate = "Can't be in the future"
  }
  return e
}

/* ------------------------------------------------------------------ *
 * Display
 * ------------------------------------------------------------------ */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

/** "2026-12-03" → "3 December 2026". No Date maths, so no timezone drift. */
export function formatSettingOutDate(value?: string | null) {
  const parts = dateParts(String(value ?? "").slice(0, 10))
  if (!parts) return String(value ?? "")
  return `${parts.day} ${MONTHS[parts.month - 1]} ${parts.year}`
}

/** The date the site must be developed by (term 3). */
export function developmentDeadline(settingOutDate: string) {
  const parts = dateParts(settingOutDate)
  if (!parts) return ""
  const d = new Date(Date.UTC(parts.year, parts.month - 1 + DEVELOPMENT_MONTHS, parts.day))
  // 30 Nov + 3 months must not roll into March.
  if (d.getUTCDate() !== parts.day) d.setUTCDate(0)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
}

export function isSettingOut(doc: Pick<IssuedDocument, "kind"> | null | undefined): doc is SettingOutDocument {
  return !!doc && doc.kind === SETTING_OUT_KIND
}

/**
 * The fields to print. New certificates carry a `settingOut` block; older
 * workflow certificates only have facts, so they are read back from those.
 */
export function settingOutFieldsOf(doc: SettingOutDocument): SettingOutFields {
  if (doc.settingOut) return doc.settingOut
  const fact = (label: string) => doc.facts?.find((f) => f.label.toLowerCase() === label.toLowerCase())?.value ?? ""
  const coords = fact("Coordinates set out").match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/)
  const dims = fact("Dimensions").match(/(\d+(?:\.\d+)?)\s*m?\s*[×x]\s*(\d+(?:\.\d+)?)/i)
  const setOn = fact("Set out on")
  const iso = (() => {
    const d = new Date(setOn)
    return setOn && !Number.isNaN(d.getTime()) ? todayIso(d) : ""
  })()
  return {
    companyName: doc.holderName,
    siteLocation: [doc.siteAddress, doc.areaCouncil].filter(Boolean).join(", "),
    latitude: coords?.[1] ?? "",
    longitude: coords?.[2] ?? "",
    billboardType: fact("Structure"),
    // Workflow facts read "height × width".
    widthM: dims?.[2] ?? "",
    heightM: dims?.[1] ?? "",
    settingOutDate: iso || doc.issuedAt?.slice(0, 10) || "",
  }
}

/** The address printed inside the QR code (NEXT_PUBLIC_SITE_URL wins so printed copies scan to the live site). */
export function settingOutVerifyUrl(code: string) {
  const path = `/verify/${encodeURIComponent(code)}`
  const configured = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().replace(/\/+$/, "")
  if (configured) return `${configured}${path}`
  if (typeof window !== "undefined") return `${window.location.origin}${path}`
  return path
}

export function batchPath(codes: string[]) {
  return `/documents/batch?codes=${codes.map(encodeURIComponent).join(",")}`
}

/* ------------------------------------------------------------------ *
 * Records
 * ------------------------------------------------------------------ */

/** Facts shown on the verify page and anywhere a generic document list is drawn. */
export function settingOutFacts(f: SettingOutFields) {
  return [
    { label: "Name of company", value: f.companyName },
    { label: "Site location", value: f.siteLocation },
    { label: "GPS coordinates", value: `${f.latitude}, ${f.longitude}` },
    { label: "Billboard type", value: f.billboardType },
    { label: "Billboard size", value: `${f.widthM} m × ${f.heightM} m (W × H)` },
    { label: "Date of setting-out", value: formatSettingOutDate(f.settingOutDate) },
    { label: "Develop by", value: formatSettingOutDate(developmentDeadline(f.settingOutDate)) },
  ]
}

export function settingOutParagraphs() {
  return [SETTING_OUT_STATEMENT, ...SETTING_OUT_TERMS.map((t, i) => `${i + 1}. ${t.title} ${t.text}`)]
}

export function buildSettingOutDocument(args: {
  code: string
  fields: SettingOutFields
  practitionerId: string
  doasPractitionerId?: string
  practitionerUid?: string
  holderAddress?: string
  siteId: string
  siteReferenceCode: string
  actor: string
  now: string
}): SettingOutDocument {
  const { code, fields, now } = args
  return {
    code,
    kind: SETTING_OUT_KIND,
    title: SETTING_OUT_TITLE,
    reference: args.siteReferenceCode || code,
    submissionId: "",
    submissionRef: "",
    route: "third",
    ...(args.practitionerUid ? { practitionerUid: args.practitionerUid } : {}),
    practitionerId: args.practitionerId,
    ...(args.doasPractitionerId ? { doasPractitionerId: args.doasPractitionerId } : {}),
    holderName: fields.companyName,
    holderAddress: args.holderAddress ?? "",
    siteAddress: fields.siteLocation,
    areaCouncil: "",
    subject: SETTING_OUT_TITLE.toUpperCase(),
    salutation: "",
    paragraphs: settingOutParagraphs(),
    facts: settingOutFacts(fields),
    signatory: SETTING_OUT_SIGNATORY,
    signatoryTitle: SETTING_OUT_SIGNATORY_TITLE,
    issuedAt: `${fields.settingOutDate}T12:00:00.000Z`,
    issuedBy: args.actor,
    status: "valid",
    settingOut: fields,
    siteId: args.siteId,
    siteReferenceCode: args.siteReferenceCode,
    source: "quick",
    updatedAt: now,
    updatedBy: args.actor,
  }
}

export function summaryOf(doc: SettingOutDocument): SettingOutSummary {
  return {
    code: doc.code,
    status: doc.status,
    settingOutDate: doc.settingOut?.settingOutDate ?? doc.issuedAt.slice(0, 10),
    issuedAt: doc.issuedAt,
    issuedBy: doc.issuedBy,
    ...(doc.revokedReason ? { revokedReason: doc.revokedReason } : {}),
  }
}

export function certificateFileName(f: Pick<SettingOutFields, "companyName" | "siteLocation">, code: string) {
  const safe = `${f.companyName} ${code.slice(-6)}`.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
  return `DOAS-Setting-Out-${safe || "certificate"}.png`
}
