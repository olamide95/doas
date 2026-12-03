import { randomInt } from "crypto"
import { NextResponse } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { adminDb } from "@/lib/firebase-admin"
import { staffCaller, type StaffCaller } from "@/lib/server/auth"
import {
  BILLBOARD_TYPES,
  buildSettingOutDocument,
  cleanRow,
  formatSettingOutDate,
  summaryOf,
  validateRow,
  type SettingOutDocument,
  type SettingOutErrors,
  type SettingOutFields,
  type SettingOutRowInput,
} from "@/lib/setting-out"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Quick setting-out certificates.
 *
 *   POST  { rows: [{ practitionerId, siteId | "", companyName, siteLocation, latitude,
 *                    longitude, billboardType, widthM, heightM, settingOutDate, reissue? }] }
 *         Generates one certificate per row (up to 50 at a time). A row with no siteId
 *         creates a new site on the practitioner's file (status Pending, to be completed
 *         later in the site file). All rows are checked first; nothing is written unless
 *         every row is valid.
 *   PATCH { code, status: "revoked" | "valid", reason? }
 *         Revoke or restore a certificate.
 *
 * Each certificate is issuedDocuments/{code}; the site keeps a summary in
 * practitionerSites/{id}.settingOutCertificate.
 */

const ISSUERS = ["Director", "CSU", "Monitoring and Enforcement"]
const REVOKERS = ["Director", "CSU"]
const MAX_ROWS = 50
const ISSUED = "issuedDocuments"
const PROFILES = "practitionerProfiles"
const SITES = "practitionerSites"
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

type RowBody = Partial<SettingOutRowInput> & { reissue?: boolean }
type RowError = { index: number; error: string; fields?: SettingOutErrors }

const fail = (status: number, error: string, extra?: Record<string, unknown>) => NextResponse.json({ error, ...(extra ?? {}) }, { status })

const deskOf = (caller: StaffCaller) =>
  caller.department === "CSU" ? "csu" : caller.department === "Director" ? "director" : "monitoring_enforcement"
const actorOf = (caller: StaffCaller) => (caller.name ? `${caller.name} (${caller.department})` : caller.department)

function newCode() {
  let tail = ""
  for (let i = 0; i < 10; i += 1) tail += ALPHABET[randomInt(ALPHABET.length)]
  return `DOAS-SOC-${new Date().getFullYear()}-${tail}`
}

/** Next free site reference for a practitioner: DOAS-PRC-2026-AB12C-S007. */
function nextReference(prefixBase: string, used: Set<string>) {
  const prefix = `${prefixBase}-S`
  const nums = [...used].filter((c) => c.startsWith(prefix)).map((c) => Number(c.slice(prefix.length))).filter((n) => Number.isFinite(n))
  const next = (nums.length ? Math.max(...nums) : 0) + 1
  const code = `${prefix}${String(next).padStart(3, "0")}`
  used.add(code)
  return code
}

async function log(caller: StaffCaller, practitionerId: string, action: string, comment: string, now: string) {
  try {
    await adminDb().collection("activityLogs").add({ module: "setting-out", practitionerId, action, comment, userId: deskOf(caller), timestamp: now })
  } catch {
    // Best-effort audit trail.
  }
}

export async function POST(req: Request) {
  try {
    const caller = await staffCaller(req)
    if (!caller || !ISSUERS.includes(caller.department)) return fail(403, "Only the Director, CSU or Monitoring can generate setting-out certificates.")

    const body = await req.json().catch(() => ({}))
    const raw: RowBody[] = Array.isArray(body.rows) ? body.rows : []
    if (!raw.length) return fail(400, "Add at least one site.")
    if (raw.length > MAX_ROWS) return fail(400, `Generate at most ${MAX_ROWS} certificates at a time.`)

    const db = adminDb()
    const rows = raw.map((r) => ({ input: cleanRow(r), reissue: r.reissue === true }))
    const errors: RowError[] = []

    /* ---------- 1. Field checks ---------- */
    rows.forEach(({ input }, index) => {
      const fields = validateRow(input)
      if (Object.keys(fields).length) errors.push({ index, error: Object.values(fields)[0] ?? "Check this row", fields })
    })
    const seenSites = new Map<string, number>()
    rows.forEach(({ input }, index) => {
      if (!input.siteId) return
      if (seenSites.has(input.siteId)) errors.push({ index, error: `Same site as row ${(seenSites.get(input.siteId) ?? 0) + 1}`, fields: { siteId: "Picked twice" } })
      else seenSites.set(input.siteId, index)
    })
    if (errors.length) return fail(400, "Some rows need attention.", { rows: errors })

    /* ---------- 2. Practitioners and sites ---------- */
    const practitionerIds = [...new Set(rows.map((r) => r.input.practitionerId))]
    const profiles = new Map<string, FirebaseFirestore.DocumentData>()
    await Promise.all(
      practitionerIds.map(async (id) => {
        const snap = await db.collection(PROFILES).doc(id).get()
        if (snap.exists) profiles.set(id, snap.data() ?? {})
      }),
    )

    const sites = new Map<string, FirebaseFirestore.DocumentData>()
    await Promise.all(
      [...seenSites.keys()].map(async (id) => {
        const snap = await db.collection(SITES).doc(id).get()
        if (snap.exists) sites.set(id, snap.data() ?? {})
      }),
    )

    // Existing references per practitioner, for numbering new sites.
    const refs = new Map<string, Set<string>>()
    const needRefs = [...new Set(rows.filter((r) => !r.input.siteId).map((r) => r.input.practitionerId))]
    await Promise.all(
      needRefs.map(async (pid) => {
        const snap = await db.collection(SITES).where("practitionerId", "==", pid).select("siteReferenceCode").get()
        refs.set(pid, new Set(snap.docs.map((d) => String(d.get("siteReferenceCode") ?? "")).filter(Boolean)))
      }),
    )

    rows.forEach(({ input, reissue }, index) => {
      if (!profiles.has(input.practitionerId)) {
        errors.push({ index, error: "Practitioner file not found", fields: { practitionerId: "Not found" } })
        return
      }
      if (!input.siteId) return
      const site = sites.get(input.siteId)
      if (!site) {
        errors.push({ index, error: "Site not found", fields: { siteId: "Not found" } })
        return
      }
      if (site.practitionerId !== input.practitionerId) {
        errors.push({ index, error: "This site belongs to another practitioner", fields: { siteId: "Wrong practitioner" } })
        return
      }
      const current = site.settingOutCertificate as { code?: string; status?: string } | undefined
      if (current?.code && current.status !== "revoked" && !reissue) {
        errors.push({ index, error: `This site already has certificate ${current.code}. Tick “Reissue” to replace it.`, fields: { siteId: "Already certified" } })
      }
    })
    if (errors.length) return fail(400, "Some rows need attention.", { rows: errors })

    /* ---------- 3. Write ---------- */
    const now = new Date().toISOString()
    const actor = actorOf(caller)
    const batch = db.batch()
    const results: { index: number; code: string; siteId: string; siteReferenceCode: string; newSite: boolean; companyName: string }[] = []
    const usedCodes = new Set<string>()

    for (const [index, { input }] of rows.entries()) {
      const profile = profiles.get(input.practitionerId) ?? {}
      const doasId = String(profile.doasPractitionerId ?? "")
      let siteId = input.siteId
      let siteRef = ""
      const newSite = !siteId

      if (newSite) {
        const ref = db.collection(SITES).doc()
        siteId = ref.id
        siteRef = nextReference(doasId || `DOAS-SITE-${input.practitionerId.slice(0, 5).toUpperCase()}`, refs.get(input.practitionerId) ?? new Set())
        const w = Number(input.widthM)
        const h = Number(input.heightM)
        const area = Math.round(w * h * 100) / 100
        const structureType = (BILLBOARD_TYPES as readonly string[]).includes(input.billboardType) ? input.billboardType : ""
        batch.set(ref, {
          practitionerId: input.practitionerId,
          doasPractitionerId: doasId,
          practitionerName: String(profile.companyName ?? input.companyName),
          siteReferenceCode: siteRef,
          structureType,
          heightM: h,
          widthM: w,
          surfaceAreaM2: area,
          operationalFaces: "",
          faceCount: 0,
          totalDisplayAreaM2: null,
          lightingType: "",
          areaCouncil: "",
          district: "",
          landmarkAddress: input.siteLocation,
          latitude: Number(input.latitude),
          longitude: Number(input.longitude),
          documents: {},
          demandNoticeNumber: "",
          annualPermitFee: null,
          amountPaid: null,
          paymentChannel: "",
          paymentReference: "",
          paymentStatus: "",
          receipts: {},
          approvalDate: "",
          lastPaymentDate: "",
          commencementDate: "",
          expiryDate: "",
          assetStatus: "Pending",
          decommissionDate: "",
          revenueCleared: null,
          missingDocuments: ["Context montage", "Daytime photograph", "Structural blueprint", "Liability insurance certificate"],
          recordComplete: false,
          notes: `Created from a quick setting-out certificate${structureType ? "" : ` (billboard type: ${input.billboardType})`}. Complete the site file.`,
          quickSetup: true,
          createdAt: now,
          createdBy: deskOf(caller),
          updatedAt: now,
          updatedBy: deskOf(caller),
        })
      } else {
        siteRef = String(sites.get(siteId)?.siteReferenceCode ?? "")
      }

      let code = newCode()
      while (usedCodes.has(code)) code = newCode()
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!(await db.collection(ISSUED).doc(code).get()).exists) break
        code = newCode()
      }
      usedCodes.add(code)

      const fields: SettingOutFields = {
        companyName: input.companyName,
        siteLocation: input.siteLocation,
        latitude: input.latitude,
        longitude: input.longitude,
        billboardType: input.billboardType,
        widthM: input.widthM,
        heightM: input.heightM,
        settingOutDate: input.settingOutDate,
      }
      const certificate = buildSettingOutDocument({
        code,
        fields,
        practitionerId: input.practitionerId,
        doasPractitionerId: doasId || undefined,
        practitionerUid: String(profile.portalUid ?? "") || undefined,
        holderAddress: String(profile.hqAddress ?? ""),
        siteId,
        siteReferenceCode: siteRef,
        actor,
        now,
      })
      batch.create(db.collection(ISSUED).doc(code), { ...certificate, createdAt: now })

      // Replace an earlier certificate on the same site.
      const previous = !newSite ? (sites.get(siteId)?.settingOutCertificate as { code?: string; status?: string } | undefined) : undefined
      if (previous?.code && previous.status !== "revoked") {
        batch.update(db.collection(ISSUED).doc(previous.code), {
          status: "revoked",
          revokedReason: `Replaced by ${code}`,
          updatedAt: now,
          updatedBy: actor,
        })
      }
      batch.update(db.collection(SITES).doc(siteId), { settingOutCertificate: summaryOf(certificate), updatedAt: now, updatedBy: deskOf(caller) })
      results.push({ index, code, siteId, siteReferenceCode: siteRef, newSite, companyName: input.companyName })
    }

    await batch.commit()

    for (const r of results) {
      const input = rows[r.index].input
      await log(
        caller,
        input.practitionerId,
        `Setting-out certificate generated — ${r.companyName}${r.newSite ? " (new site)" : ""}`,
        `${r.siteReferenceCode || r.siteId} · ${input.siteLocation} · ${formatSettingOutDate(input.settingOutDate)} · ${r.code}`,
        now,
      )
    }
    return NextResponse.json({ results })
  } catch (err) {
    return fail(500, err instanceof Error ? err.message : "Unexpected error")
  }
}

export async function PATCH(req: Request) {
  try {
    const caller = await staffCaller(req)
    if (!caller || !REVOKERS.includes(caller.department)) return fail(403, "Only the Director or CSU can revoke or restore a setting-out certificate.")

    const body = await req.json().catch(() => ({}))
    const code = String(body.code ?? "").trim().toUpperCase()
    const status = String(body.status ?? "")
    if (!code) return fail(400, "Missing certificate code.")
    if (status !== "valid" && status !== "revoked") return fail(400, "Status must be valid or revoked.")
    const reason = String(body.reason ?? "").trim().slice(0, 300)
    if (status === "revoked" && reason.length < 5) return fail(400, "Give the reason for revoking this certificate.")

    const db = adminDb()
    const ref = db.collection(ISSUED).doc(code)
    const snap = await ref.get()
    if (!snap.exists) return fail(404, "Certificate not found.")
    const doc = snap.data() as SettingOutDocument
    if (doc.kind !== "settingOutCertificate") return fail(400, "That code is not a setting-out certificate.")
    if (doc.status === status) return NextResponse.json({ ok: true, unchanged: true })

    const now = new Date().toISOString()
    const actor = actorOf(caller)
    const batch = db.batch()
    batch.update(ref, { status, revokedReason: status === "revoked" ? reason : FieldValue.delete(), updatedAt: now, updatedBy: actor })
    if (doc.siteId) {
      const siteRef = db.collection(SITES).doc(doc.siteId)
      const site = await siteRef.get()
      const current = site.data()?.settingOutCertificate as { code?: string } | undefined
      if (site.exists && current?.code === code) {
        const next = { ...doc, status: status as "valid" | "revoked", ...(status === "revoked" ? { revokedReason: reason } : {}) }
        if (status === "valid") delete (next as { revokedReason?: string }).revokedReason
        batch.update(siteRef, { settingOutCertificate: summaryOf(next), updatedAt: now })
      }
    }
    await batch.commit()
    await log(caller, String(doc.practitionerId ?? ""), status === "revoked" ? "Setting-out certificate revoked" : "Setting-out certificate restored", `${code}${reason ? ` · ${reason}` : ""}`, now)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return fail(500, err instanceof Error ? err.message : "Unexpected error")
  }
}
