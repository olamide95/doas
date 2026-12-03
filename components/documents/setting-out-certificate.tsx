"use client"

import * as React from "react"
import QRCode from "qrcode"
import { BadgeCheck, Download, Loader2, Printer, ShieldAlert } from "lucide-react"
import {
  SETTING_OUT_SIGNATORY,
  SETTING_OUT_SIGNATORY_TITLE,
  SETTING_OUT_STATEMENT,
  SETTING_OUT_TERMS,
  SETTING_OUT_TITLE,
  certificateFileName,
  formatSettingOutDate,
  settingOutFieldsOf,
  settingOutVerifyUrl,
  type SettingOutDocument,
  type SettingOutFields,
} from "@/lib/setting-out"
import { useInlineLogo } from "@/components/documents/licence-certificate"

/**
 * The Setting-Out Certificate, drawn as one A4-portrait SVG so it prints and
 * exports identically everywhere: in the quick-certificate preview, on the
 * /documents page, and in a batch print of many sites at once.
 *
 * It is the DOAS Word template exactly — title, statement, the six site
 * details on their lines, terms and conditions, the Overseeing Director's
 * signature — with only two additions: the DOAS logo at the top and a QR
 * code (opens /verify/{code}) at the foot.
 */

/** A4 portrait (210 × 297). */
export const SO_W = 1240
export const SO_H = 1754
export const SO_LOGO = "/doas-logo.png"

const FONT = "Arial, Helvetica, 'Liberation Sans', sans-serif"
const INK = "#000000"
const RULE = "#7f7f7f"

export interface SettingOutCertificateProps {
  fields: SettingOutFields
  /** Full address the QR code opens. Leave empty for a draft. */
  verifyUrl?: string
  code?: string
  /** Kept for callers; not printed (the template has no reference line). */
  reference?: string
  status?: "valid" | "revoked"
  /** Draft shown while staff are still typing: watermarked, no live QR. */
  preview?: boolean
  logoSrc?: string
  className?: string
  svgRef?: React.Ref<SVGSVGElement>
}

const useIsoLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

/** Squeezes a line of text to `max` only if it would otherwise overflow. */
function useFitWidth(max: number, deps: React.DependencyList) {
  const ref = React.useRef<SVGTextElement>(null)
  useIsoLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.removeAttribute("textLength")
    el.removeAttribute("lengthAdjust")
    let width = 0
    try {
      width = el.getComputedTextLength()
    } catch {
      width = 0
    }
    if (width > max) {
      el.setAttribute("textLength", String(max))
      el.setAttribute("lengthAdjust", "spacingAndGlyphs")
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return ref
}

/** Greedy word wrap by character budget. */
function wrap(text: string, maxChars: number, maxLines = 99) {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ""
  for (const w of words) {
    if (!line) line = w
    else if ((line + " " + w).length <= maxChars) line += " " + w
    else {
      lines.push(line)
      line = w
    }
  }
  if (line) lines.push(line)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    kept[maxLines - 1] = `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`
    return kept
  }
  return lines
}

function qrModules(text: string) {
  try {
    const qr = QRCode.create(text, { errorCorrectionLevel: "M" })
    const size = qr.modules.size
    const data = qr.modules.data
    let d = ""
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (data[r * size + c]) d += `M${c} ${r}h1v1h-1z`
      }
    }
    return { size, d }
  } catch {
    return null
  }
}

/* Page geometry — left/right margins as in the Word template */
const L = 132
const R = SO_W - 132
const TEXT_W = R - L

export function SettingOutCertificate({ fields, verifyUrl, code, status = "valid", preview = false, logoSrc = SO_LOGO, className, svgRef }: SettingOutCertificateProps) {
  const company = fields.companyName.trim()
  const locationLines = wrap(fields.siteLocation.trim(), 72, 2)
  const type = fields.billboardType.trim()
  const date = formatSettingOutDate(fields.settingOutDate)

  const qr = React.useMemo(() => (verifyUrl && !preview ? qrModules(verifyUrl) : null), [verifyUrl, preview])
  const companyRef = useFitWidth(TEXT_W - 8, [company])
  const loc0 = useFitWidth(TEXT_W - 8, [locationLines[0]])
  const loc1 = useFitWidth(TEXT_W - 8, [locationLines[1]])
  const typeRef = useFitWidth(TEXT_W - 8, [type])

  /** A field label followed by its value written on an underline, as on the template. */
  const LABEL = 21
  const VALUE = 22
  const statementLines = wrap(SETTING_OUT_STATEMENT, 86)

  // Vertical rhythm
  const titleY = 300
  const ruleY = 326
  const statementY = 384
  let y = statementY + (statementLines.length - 1) * 31 + 52

  const blocks: { key: string; label: string; top: number; lines: number }[] = []
  const add = (key: string, label: string, lines = 1) => {
    blocks.push({ key, label, top: y, lines })
    y += 42 + lines * 38 + 26
  }
  add("company", "Name of Company")
  add("location", "Site Location", Math.max(1, locationLines.length))
  add("gps", "Established GPS Coordinates")
  add("type", "Billboard Type")
  add("size", "Billboard Size")
  add("date", "Date of Setting-Out")

  const termsTop = y + 18
  const TERM = 20.5
  const LINE = 30
  let ty = termsTop + 46
  const termBlocks = SETTING_OUT_TERMS.map((t, i) => {
    const lines = wrap(`${t.title} ${t.text}`, 84)
    const top = ty
    ty += lines.length * LINE + 16
    return { title: t.title, lines, top, n: i + 1 }
  })

  const sigY = Math.max(ty + 120, 1500)
  const QR = { size: 170, x: R - 170, y: sigY - 150 }
  const revoked = status === "revoked"

  /** Value written over an underline. */
  const valueLine = (x1: number, x2: number, baseline: number) => <path d={`M${x1} ${baseline + 8} H ${x2}`} stroke={RULE} strokeWidth={1.4} />

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      xmlnsXlink="http://www.w3.org/1999/xlink"
      viewBox={`0 0 ${SO_W} ${SO_H}`}
      className={className}
      role="img"
      aria-label={`${SETTING_OUT_TITLE} — ${company}, ${fields.siteLocation}, set out ${date}`}
      style={{ display: "block", width: "100%", height: "auto", background: "#ffffff" }}
    >
      <rect width={SO_W} height={SO_H} fill="#ffffff" />

      {/* Logo */}
      <image href={logoSrc} x={SO_W / 2 - 90} y={60} width={180} height={180} preserveAspectRatio="xMidYMid meet" />

      {/* Title */}
      <text x={SO_W / 2} y={titleY} textAnchor="middle" fontFamily="Calibri, Carlito, Arial, Helvetica, sans-serif" fontWeight={700} fontSize={46} fill={INK}>
        {SETTING_OUT_TITLE.toUpperCase()}
      </text>
      <path d={`M${L - 20} ${ruleY} H ${R + 20}`} stroke={RULE} strokeWidth={1.4} />

      {/* Statement */}
      {statementLines.map((line, i) => (
        <text key={i} x={L} y={statementY + i * 31} fontFamily={FONT} fontSize={22} fill={INK}>
          {line}
        </text>
      ))}

      {/* Site details */}
      {blocks.map((b) => {
        const vy = b.top + 42 + 30
        return (
          <g key={b.key}>
            <text x={L} y={b.top + 26} fontFamily={FONT} fontWeight={700} fontSize={LABEL} fill={INK}>
              {b.label}
            </text>
            {b.key === "company" ? (
              <>
                <text ref={companyRef} x={L + 4} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {company}
                </text>
                {valueLine(L, R, vy)}
              </>
            ) : null}
            {b.key === "location" ? (
              <>
                <text ref={loc0} x={L + 4} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {locationLines[0] ?? ""}
                </text>
                {valueLine(L, R, vy)}
                {locationLines[1] ? (
                  <>
                    <text ref={loc1} x={L + 4} y={vy + 38} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                      {locationLines[1]}
                    </text>
                    {valueLine(L, R, vy + 38)}
                  </>
                ) : null}
              </>
            ) : null}
            {b.key === "gps" ? (
              <>
                <text x={L} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  Latitude
                </text>
                <text x={L + 120} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {fields.latitude}
                </text>
                {valueLine(L + 112, L + 430, vy)}
                <text x={L + 500} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  Longitude
                </text>
                <text x={L + 628} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {fields.longitude}
                </text>
                {valueLine(L + 620, R, vy)}
              </>
            ) : null}
            {b.key === "type" ? (
              <>
                <text ref={typeRef} x={L + 4} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {type}
                </text>
                {valueLine(L, R, vy)}
              </>
            ) : null}
            {b.key === "size" ? (
              <>
                <text x={L} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  Width
                </text>
                <text x={L + 160} y={vy} textAnchor="middle" fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {fields.widthM}
                </text>
                {valueLine(L + 72, L + 250, vy)}
                <text x={L + 262} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  m
                </text>
                <text x={L + 340} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  ×
                </text>
                <text x={L + 410} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  Height
                </text>
                <text x={L + 580} y={vy} textAnchor="middle" fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {fields.heightM}
                </text>
                {valueLine(L + 490, L + 670, vy)}
                <text x={L + 682} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  m
                </text>
              </>
            ) : null}
            {b.key === "date" ? (
              <>
                <text x={L + 4} y={vy} fontFamily={FONT} fontSize={VALUE} fill={INK}>
                  {date}
                </text>
                {valueLine(L, R, vy)}
              </>
            ) : null}
          </g>
        )
      })}

      {/* Terms and conditions */}
      <text x={L} y={termsTop + 6} fontFamily={FONT} fontWeight={700} fontSize={LABEL} fill={INK}>
        TERMS AND CONDITIONS
      </text>
      {termBlocks.map((b) => (
        <g key={b.n}>
          <text x={L + 6} y={b.top} fontFamily={FONT} fontWeight={700} fontSize={TERM} fill={INK}>
            {b.n}.
          </text>
          {b.lines.map((line, j) => {
            const x = L + 40
            if (j === 0 && line.startsWith(b.title)) {
              return (
                <text key={j} x={x} y={b.top} fontFamily={FONT} fontSize={TERM} fill={INK}>
                  <tspan fontWeight={700}>{b.title}</tspan>
                  <tspan>{line.slice(b.title.length)}</tspan>
                </text>
              )
            }
            return (
              <text key={j} x={x} y={b.top + j * LINE} fontFamily={FONT} fontSize={TERM} fill={INK}>
                {line}
              </text>
            )
          })}
        </g>
      ))}

      {/* Signature */}
      <path d={`M${L} ${sigY} H ${L + 330}`} stroke={INK} strokeWidth={1.4} />
      <text x={L} y={sigY + 32} fontFamily={FONT} fontWeight={700} fontSize={21} fill={INK}>
        {SETTING_OUT_SIGNATORY}
      </text>
      <text x={L} y={sigY + 62} fontFamily={FONT} fontSize={20} fill={INK}>
        {SETTING_OUT_SIGNATORY_TITLE}
      </text>

      {/* QR code */}
      {qr ? (
        <g transform={`translate(${QR.x} ${QR.y}) scale(${QR.size / qr.size})`} shapeRendering="crispEdges">
          <path d={qr.d} fill="#000000" />
        </g>
      ) : (
        <g>
          <rect x={QR.x} y={QR.y} width={QR.size} height={QR.size} fill="#f4f4f2" stroke="#c9c9c2" strokeDasharray="5 4" />
          <text x={QR.x + QR.size / 2} y={QR.y + QR.size / 2 + 4} textAnchor="middle" fontFamily={FONT} fontSize={13} fontWeight={700} fill="#88887f">
            QR CODE
          </text>
        </g>
      )}
      <text x={QR.x + QR.size / 2} y={QR.y + QR.size + 22} textAnchor="middle" fontFamily={FONT} fontSize={13} fill="#444444">
        Scan to verify
      </text>
      {code && !preview ? (
        <text x={QR.x + QR.size / 2} y={QR.y + QR.size + 40} textAnchor="middle" fontFamily="'Courier New', Courier, monospace" fontSize={11.5} fill="#444444">
          {code}
        </text>
      ) : null}

      {/* Overlays */}
      {preview ? (
        <text x={SO_W / 2} y={940} textAnchor="middle" fontFamily={FONT} fontWeight={700} fontSize={150} fill="#000000" fillOpacity={0.05} transform={`rotate(-30 ${SO_W / 2} 900)`} letterSpacing={12}>
          PREVIEW
        </text>
      ) : null}
      {revoked ? (
        <g transform={`rotate(-24 ${SO_W / 2} 880)`}>
          <rect x={290} y={790} width={660} height={170} rx={14} fill="#ffffff" fillOpacity={0.6} stroke="#c81e1e" strokeWidth={8} />
          <text x={SO_W / 2} y={914} textAnchor="middle" fontFamily={FONT} fontWeight={900} fontSize={120} fill="#c81e1e" fillOpacity={0.82} letterSpacing={8}>
            REVOKED
          </text>
        </g>
      ) : null}
    </svg>
  )
}

/* ------------------------------------------------------------------ *
 * Saving as an image
 * ------------------------------------------------------------------ */

export async function downloadSettingOutPng(svg: SVGSVGElement, fileName: string, scale = 2) {
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute("width", String(SO_W))
  clone.setAttribute("height", String(SO_H))
  clone.removeAttribute("class")
  clone.removeAttribute("style")
  const markup = new XMLSerializer().serializeToString(clone)
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error("The certificate could not be drawn. Use Print / save PDF instead."))
    img.src = source
  })
  const canvas = document.createElement("canvas")
  canvas.width = SO_W * scale
  canvas.height = SO_H * scale
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("This browser cannot export images. Use Print / save PDF instead.")
  ctx.fillStyle = "#ffffff"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
  if (!blob) throw new Error("The image could not be saved. Use Print / save PDF instead.")
  const href = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = href
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 4000)
}

/* ------------------------------------------------------------------ *
 * Full-page views — /documents/{code} and /documents/batch
 * ------------------------------------------------------------------ */

/** One A4 portrait page per certificate, edge to edge. */
export const SETTING_OUT_PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 0; }
  html, body { margin: 0 !important; padding: 0 !important; background: #ffffff !important; }
  .so-screen-only { display: none !important; }
  .so-page { min-height: 0 !important; padding: 0 !important; background: #ffffff !important; }
  .so-sheet { width: 210mm !important; max-width: none !important; height: 297mm !important; margin: 0 !important; box-shadow: none !important; border-radius: 0 !important; overflow: hidden !important; break-after: page; page-break-after: always; break-inside: avoid; }
  .so-sheet:last-child { break-after: auto; page-break-after: auto; }
  .so-sheet svg { width: 210mm !important; height: 297mm !important; }
}
`

export function SettingOutSheet({ document: d, logo, svgRef }: { document: SettingOutDocument; logo: string; svgRef?: React.Ref<SVGSVGElement> }) {
  return (
    <div className="so-sheet mx-auto w-full max-w-[820px] overflow-hidden bg-white shadow-lg">
      <SettingOutCertificate
        svgRef={svgRef}
        logoSrc={logo}
        fields={settingOutFieldsOf(d)}
        verifyUrl={settingOutVerifyUrl(d.code)}
        code={d.code}
        reference={d.siteReferenceCode || d.reference}
        status={d.status}
      />
    </div>
  )
}

export function SettingOutPage({ document: d }: { document: SettingOutDocument }) {
  const svgRef = React.useRef<SVGSVGElement>(null)
  const logo = useInlineLogo(SO_LOGO)
  const [saving, setSaving] = React.useState(false)
  const [problem, setProblem] = React.useState("")
  const revoked = d.status === "revoked"

  const save = async () => {
    if (!svgRef.current || saving) return
    setSaving(true)
    setProblem("")
    try {
      await downloadSettingOutPng(svgRef.current, certificateFileName(settingOutFieldsOf(d), d.code))
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The image could not be saved.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="so-page min-h-screen bg-neutral-100 px-3 py-6 sm:py-8">
      <style dangerouslySetInnerHTML={{ __html: SETTING_OUT_PRINT_CSS }} />
      <div className="so-screen-only mx-auto mb-4 flex max-w-[820px] flex-wrap items-center justify-between gap-3">
        <span className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${revoked ? "text-red-700" : "text-emerald-800"}`}>
          {revoked ? <ShieldAlert className="h-4 w-4" /> : <BadgeCheck className="h-4 w-4" />}
          {revoked ? "This certificate has been revoked" : "Genuine DOAS setting-out certificate"}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-800 bg-white px-3 py-2 text-[13px] font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Download image
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-3 py-2 text-[13px] font-semibold text-white hover:bg-emerald-900"
          >
            <Printer className="h-4 w-4" /> Print / save PDF
          </button>
        </div>
      </div>
      {problem ? <p className="so-screen-only mx-auto mb-3 max-w-[820px] text-[12.5px] text-red-700">{problem}</p> : null}
      <SettingOutSheet document={d} logo={logo} svgRef={svgRef} />
      <p className="so-screen-only mx-auto mt-3 max-w-[820px] text-center text-[12px] text-neutral-500">
        Prints on one A4 portrait page. In the print dialog choose A4, Portrait, margins None, and turn on background graphics.
      </p>
    </div>
  )
}
