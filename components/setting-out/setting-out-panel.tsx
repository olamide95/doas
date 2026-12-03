"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { limit, where } from "firebase/firestore"
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  Copy,
  Crosshair,
  ExternalLink,
  Eye,
  FileStack,
  Loader2,
  MapPinned,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Stamp,
  Trash2,
  Wand2,
} from "lucide-react"
import { auth, COL } from "@/lib/firebase"
import { documentPath } from "@/lib/issued-documents"
import { PRACTITIONER_COL, type PractitionerProfile, type SiteFile } from "@/lib/practitioner-registry"
import {
  BILLBOARD_TYPES,
  batchPath,
  cleanRow,
  developmentDeadline,
  formatSettingOutDate,
  settingOutFieldsOf,
  todayIso,
  validateRow,
  type SettingOutDocument,
  type SettingOutErrors,
  type SettingOutRowInput,
  type SettingOutSummary,
} from "@/lib/setting-out"
import { useRealtimeCollection } from "@/hooks/use-firestore"
import { toast } from "@/components/ui/toast"
import { Sheet } from "@/components/dashboard/sheet"
import { ActionButton } from "@/components/dashboard/form-kit"
import { EmptyState, LoadFailed, Panel, RowsSkeleton, StatTile, StatusPill } from "@/components/dashboard/kit"
import { SettingOutCertificate, SO_LOGO } from "@/components/documents/setting-out-certificate"
import { useInlineLogo } from "@/components/documents/licence-certificate"
import { cn } from "@/lib/utils"

/**
 * Setting-out certificates desk.
 *
 * The register lists every setting-out certificate DOAS has issued. "Quick
 * setting-out certificate" opens a spreadsheet-style grid: pick a practitioner,
 * pick one of their sites (or "New site" and type its details), check the six
 * printed details, and generate certificates for many sites at once. Each one
 * gets a verification code, QR code and barcode, and prints on the A4 DOAS
 * template. A new site is added to the practitioner's file as Pending so the
 * full site record can be completed later from the registry.
 */

type Profile = PractitionerProfile & { id: string; practisingLicence?: { holderName?: string } }
type Site = SiteFile & { id: string; settingOutCertificate?: SettingOutSummary }
export type SettingOutActor = "director" | "csu" | "monitoring"

const NEW_SITE = "__new"

async function api(method: "POST" | "PATCH", body: Record<string, unknown>) {
  const token = await auth.currentUser?.getIdToken()
  if (!token) throw new Error("Your session has ended. Sign in again and retry.")
  const res = await fetch("/api/setting-out", {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(json.error ?? `Request failed (${res.status})`) as Error & { rows?: { index: number; error: string; fields?: SettingOutErrors }[] }
    err.rows = json.rows
    throw err
  }
  return json
}

function usePractitioners() {
  const profiles = useRealtimeCollection<Profile>(PRACTITIONER_COL.profiles, [limit(2000)], [])
  const sites = useRealtimeCollection<Site>(PRACTITIONER_COL.sites, [limit(5000)], [])
  const sorted = React.useMemo(() => [...profiles.data].sort((a, b) => (a.companyName ?? "").localeCompare(b.companyName ?? "")) as Profile[], [profiles.data])
  const byPractitioner = React.useMemo(() => {
    const map = new Map<string, Site[]>()
    ;(sites.data as Site[]).forEach((s) => {
      const list = map.get(s.practitionerId) ?? []
      list.push(s)
      map.set(s.practitionerId, list)
    })
    map.forEach((list) => list.sort((a, b) => (a.siteReferenceCode ?? "").localeCompare(b.siteReferenceCode ?? "")))
    return map
  }, [sites.data])
  return { profiles: sorted, byPractitioner, loading: profiles.loading || sites.loading, error: profiles.error || sites.error }
}

const certified = (s?: Site) => Boolean(s?.settingOutCertificate?.code && s.settingOutCertificate.status !== "revoked")

function siteLocationOf(s: Site) {
  return [s.landmarkAddress, s.district, s.areaCouncil].map((v) => String(v ?? "").trim()).filter(Boolean).join(", ")
}

/** "DOAS-PRC-2026-AB12C-S007" → "S007" — the practitioner prefix is already shown. */
function shortRef(code?: string) {
  const c = String(code ?? "")
  const i = c.lastIndexOf("-")
  return i >= 0 ? c.slice(i + 1) : c
}

function companyOf(p?: Profile) {
  return String(p?.practisingLicence?.holderName || p?.companyName || "").toUpperCase()
}

/* ------------------------------------------------------------------ *
 * Register
 * ------------------------------------------------------------------ */

export function SettingOutCertificatesPanel({ actor }: { actor: SettingOutActor }) {
  const canRevoke = actor !== "monitoring"
  const { data, loading, error } = useRealtimeCollection<SettingOutDocument>(COL.issuedDocuments, [where("kind", "==", "settingOutCertificate"), limit(1000)], [])
  const [quick, setQuick] = React.useState(false)
  const [search, setSearch] = React.useState("")
  const [filter, setFilter] = React.useState<"all" | "valid" | "revoked">("all")
  const [picked, setPicked] = React.useState<Set<string>>(new Set())
  const [busy, setBusy] = React.useState<string | null>(null)

  const rows = React.useMemo(
    () =>
      [...data].sort((a, b) =>
        String((b as { createdAt?: string }).createdAt ?? b.updatedAt ?? b.issuedAt).localeCompare(String((a as { createdAt?: string }).createdAt ?? a.updatedAt ?? a.issuedAt)),
      ),
    [data],
  )
  const term = search.trim().toLowerCase()
  const visible = rows.filter((d) => {
    if (filter !== "all" && d.status !== filter) return false
    if (!term) return true
    const f = settingOutFieldsOf(d)
    return [d.code, f.companyName, f.siteLocation, f.billboardType, d.siteReferenceCode, d.reference].filter(Boolean).some((v) => String(v).toLowerCase().includes(term))
  })

  const month = todayIso().slice(0, 7)
  const thisMonth = rows.filter((d) => settingOutFieldsOf(d).settingOutDate.startsWith(month)).length
  const revoked = rows.filter((d) => d.status === "revoked").length

  const toggle = (code: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })

  const setStatus = async (d: SettingOutDocument, status: "valid" | "revoked") => {
    let reason = ""
    if (status === "revoked") {
      reason = window.prompt(`Reason for revoking ${d.code}?`)?.trim() ?? ""
      if (reason.length < 5) {
        if (reason) toast.warning({ title: "Give a fuller reason", description: "At least 5 characters." })
        return
      }
    }
    setBusy(d.code)
    try {
      await api("PATCH", { code: d.code, status, reason })
      toast.success({ title: status === "revoked" ? "Certificate revoked" : "Certificate restored", description: d.code })
    } catch (err) {
      toast.error({ title: "Not changed", description: err instanceof Error ? err.message : "Try again." })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile index={0} label="Certificates issued" value={rows.length - revoked} tone="clear" icon={Stamp} note={`${rows.length} in total`} />
        <StatTile index={1} label="Set out this month" value={thisMonth} tone="move" icon={Crosshair} />
        <StatTile index={2} label="Revoked" value={revoked} tone={revoked ? "stop" : "clear"} icon={Ban} />
      </div>

      <Panel
        title="Setting-out certificates"
        description="Every certificate carries a QR code and barcode that open its verification page"
        actions={
          <>
            {picked.size ? (
              <a
                href={batchPath([...picked])}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-[13px] font-semibold text-foreground hover:bg-muted"
              >
                <Printer className="h-4 w-4" /> Print {picked.size} selected
              </a>
            ) : null}
            <ActionButton icon={Wand2} onClick={() => setQuick(true)}>
              Quick setting-out certificate
            </ActionButton>
          </>
        }
        bodyClassName="p-0"
      >
        <div className="flex flex-col gap-2 border-b border-border p-3 sm:flex-row sm:items-center sm:px-5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search company, location, billboard type, site reference or code"
              className="w-full rounded-lg border border-input bg-card py-2 pl-9 pr-3 text-[13px] outline-none focus:border-ring"
            />
          </div>
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} className="rounded-lg border border-input bg-card px-3 py-2 text-[13px]">
            <option value="all">All</option>
            <option value="valid">Valid</option>
            <option value="revoked">Revoked</option>
          </select>
        </div>
        <div className="p-3 sm:p-4">
          {error ? (
            <LoadFailed error={error} what="Setting-out certificates" />
          ) : loading ? (
            <RowsSkeleton rows={6} columns={6} />
          ) : !visible.length ? (
            <EmptyState
              icon={Stamp}
              title={rows.length ? "Nothing matches" : "No setting-out certificates yet"}
              description="Generate certificates for one or many practitioner sites in one go."
              action={
                <ActionButton icon={Wand2} onClick={() => setQuick(true)}>
                  Quick setting-out certificate
                </ActionButton>
              }
            />
          ) : (
            <div className="overflow-x-auto scroll-slim">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-border text-[11.5px] font-semibold text-muted-foreground">
                    <th className="w-8 px-2 py-2.5">
                      <input
                        type="checkbox"
                        aria-label="Select all shown"
                        checked={visible.length > 0 && visible.every((d) => picked.has(d.code))}
                        onChange={(e) => setPicked(e.target.checked ? new Set(visible.map((d) => d.code)) : new Set())}
                      />
                    </th>
                    <th className="px-3 py-2.5">Company</th>
                    <th className="hidden px-3 py-2.5 md:table-cell">Site location</th>
                    <th className="hidden px-3 py-2.5 lg:table-cell">Type · size</th>
                    <th className="px-3 py-2.5">Set out</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Certificate</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((d) => {
                    const f = settingOutFieldsOf(d)
                    return (
                      <tr key={d.code} className="border-b border-border/70 last:border-0 hover:bg-muted/50">
                        <td className="px-2 py-2.5">
                          <input type="checkbox" aria-label={`Select ${d.code}`} checked={picked.has(d.code)} onChange={() => toggle(d.code)} />
                        </td>
                        <td className="px-3 py-2.5">
                          <p className="text-[13px] font-medium text-foreground">{f.companyName}</p>
                          <p className="font-mono text-[11px] text-muted-foreground">
                            {d.siteReferenceCode ? `${d.siteReferenceCode} · ` : ""}
                            {d.code}
                          </p>
                        </td>
                        <td className="hidden max-w-[280px] px-3 py-2.5 text-[12.5px] text-muted-foreground md:table-cell">
                          <p className="truncate">{f.siteLocation}</p>
                          <p className="font-mono text-[11px]">
                            {f.latitude}, {f.longitude}
                          </p>
                        </td>
                        <td className="hidden px-3 py-2.5 text-[12.5px] lg:table-cell">
                          {f.billboardType}
                          <span className="block text-[11.5px] text-muted-foreground">
                            {f.widthM} m × {f.heightM} m
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-[12.5px]">{formatSettingOutDate(f.settingOutDate)}</td>
                        <td className="px-3 py-2.5">
                          <StatusPill status={d.status === "revoked" ? "Revoked" : "Valid"} tone={d.status === "revoked" ? "stop" : "clear"} />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center justify-end gap-1.5">
                            <a
                              href={documentPath(d.code)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12.5px] font-semibold text-accent hover:bg-muted"
                            >
                              Open <ExternalLink className="h-3 w-3" />
                            </a>
                            {canRevoke ? (
                              d.status === "revoked" ? (
                                <button
                                  type="button"
                                  disabled={busy === d.code}
                                  onClick={() => setStatus(d, "valid")}
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12.5px] font-semibold text-foreground hover:bg-muted disabled:opacity-50"
                                >
                                  <RotateCcw className="h-3 w-3" /> Restore
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy === d.code}
                                  onClick={() => setStatus(d, "revoked")}
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12.5px] font-semibold text-[hsl(var(--state-stop))] hover:bg-[hsl(var(--state-stop-soft))] disabled:opacity-50"
                                >
                                  <Ban className="h-3 w-3" /> Revoke
                                </button>
                              )
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>

      {quick ? <QuickCertificates onClose={() => setQuick(false)} /> : null}
    </div>
  )
}

/* ------------------------------------------------------------------ *
 * Combo — a typeahead dropdown that works inside the sheet and the grid
 * (rendered in a fixed-position portal so the table never clips it)
 * ------------------------------------------------------------------ */

interface ComboOption {
  value: string
  label: string
  hint?: string
  tone?: "new" | "done"
}

function Combo({
  value,
  options,
  onChange,
  placeholder,
  invalid,
  title,
  allowFree = false,
  className,
  cellId,
}: {
  value: string
  options: ComboOption[]
  onChange: (value: string) => void
  placeholder?: string
  invalid?: boolean
  title?: string
  /** Free text is kept as the value (billboard type). */
  allowFree?: boolean
  className?: string
  cellId?: string
}) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [open, setOpen] = React.useState(false)
  const [text, setText] = React.useState("")
  const [active, setActive] = React.useState(0)
  const [rect, setRect] = React.useState<DOMRect | null>(null)
  const selected = options.find((o) => o.value === value)
  const shown = selected?.label ?? (allowFree ? value : "")

  const query = text.trim().toLowerCase()
  const list = (query ? options.filter((o) => `${o.label} ${o.hint ?? ""}`.toLowerCase().includes(query)) : options).slice(0, 80)

  const place = () => setRect(inputRef.current?.getBoundingClientRect() ?? null)

  React.useEffect(() => {
    if (!open) return
    const onMove = () => place()
    window.addEventListener("scroll", onMove, true)
    window.addEventListener("resize", onMove)
    return () => {
      window.removeEventListener("scroll", onMove, true)
      window.removeEventListener("resize", onMove)
    }
  }, [open])

  const choose = (o?: ComboOption) => {
    if (o) onChange(o.value)
    else if (allowFree && text.trim()) onChange(text.trim())
    setOpen(false)
    setText("")
  }

  return (
    <>
      <div className={cn("relative", className)}>
        <input
          ref={inputRef}
          data-cell={cellId}
          value={open ? text : shown}
          placeholder={open ? shown || placeholder : placeholder}
          title={title ?? shown}
          onFocus={() => {
            place()
            setOpen(true)
            setText("")
            setActive(0)
          }}
          onChange={(e) => {
            setText(e.target.value)
            setActive(0)
            if (!open) setOpen(true)
          }}
          onBlur={() => setTimeout(() => {
            if (allowFree && text.trim()) onChange(text.trim())
            setOpen(false)
            setText("")
          }, 120)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setActive((i) => Math.min(list.length - 1, i + 1))
            } else if (e.key === "ArrowUp") {
              e.preventDefault()
              setActive((i) => Math.max(0, i - 1))
            } else if (e.key === "Enter") {
              e.preventDefault()
              choose(list[active])
            } else if (e.key === "Escape") {
              setOpen(false)
              setText("")
            }
          }}
          className={cn(
            "h-9 w-full rounded-md border bg-card pl-2.5 pr-7 text-[12.5px] outline-none transition-colors focus:border-ring focus:ring-2 focus:ring-ring/20",
            invalid ? "border-[hsl(var(--state-stop))] bg-[hsl(var(--state-stop-soft))]" : "border-input",
          )}
        />
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      </div>
      {open && rect && typeof document !== "undefined"
        ? createPortal(
            <ul
              role="listbox"
              style={{ position: "fixed", left: rect.left, top: rect.bottom + 4, minWidth: Math.max(rect.width, 260), maxWidth: 420, zIndex: 200 }}
              className="max-h-72 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl scroll-slim"
            >
              {list.length ? (
                list.map((o, i) => (
                  <li key={o.value}>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        choose(o)
                      }}
                      onMouseEnter={() => setActive(i)}
                      className={cn(
                        "flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left text-[12.5px]",
                        i === active ? "bg-muted" : "",
                        o.value === value ? "font-semibold" : "",
                        o.tone === "new" && "text-primary",
                      )}
                    >
                      <span className="flex items-center gap-1.5">
                        {o.tone === "new" ? <Plus className="h-3.5 w-3.5" /> : null}
                        {o.tone === "done" ? <CheckCircle2 className="h-3.5 w-3.5 text-[hsl(var(--state-clear))]" /> : null}
                        {o.label}
                      </span>
                      {o.hint ? <span className="text-[11px] font-normal text-muted-foreground">{o.hint}</span> : null}
                    </button>
                  </li>
                ))
              ) : (
                <li className="px-2.5 py-2 text-[12px] text-muted-foreground">{allowFree && text.trim() ? `Press Enter to use “${text.trim()}”` : "No matches"}</li>
              )}
            </ul>,
            document.body,
          )
        : null}
    </>
  )
}

/* ------------------------------------------------------------------ *
 * Quick certificates — the grid
 * ------------------------------------------------------------------ */

interface GridRow extends SettingOutRowInput {
  key: string
  reissue: boolean
}

type GridField = "companyName" | "siteLocation" | "latitude" | "longitude" | "billboardType" | "widthM" | "heightM" | "settingOutDate"
/** Column order for Excel paste and Enter-to-move. */
const PASTE_ORDER: GridField[] = ["companyName", "siteLocation", "latitude", "longitude", "billboardType", "widthM", "heightM", "settingOutDate"]

const DRAFT_KEY = "doas.settingOut.quickDraft"
let seq = 0
const newKey = () => `r${Date.now().toString(36)}${(seq += 1)}`

function blankRow(date = todayIso()): GridRow {
  return {
    key: newKey(),
    practitionerId: "",
    siteId: "",
    companyName: "",
    siteLocation: "",
    latitude: "",
    longitude: "",
    billboardType: "",
    widthM: "",
    heightM: "",
    settingOutDate: date,
    reissue: false,
  }
}

function fromSite(row: GridRow, site: Site): GridRow {
  return {
    ...row,
    siteId: site.id,
    siteLocation: siteLocationOf(site),
    latitude: site.latitude != null ? String(site.latitude) : "",
    longitude: site.longitude != null ? String(site.longitude) : "",
    billboardType: site.structureType || row.billboardType,
    widthM: site.widthM != null ? String(site.widthM) : "",
    heightM: site.heightM != null ? String(site.heightM) : "",
    reissue: false,
  }
}

/** Parses Excel/Sheets clipboard text into rows of cells. */
function parseClipboard(text: string) {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .filter((line, i, all) => line.length || i < all.length - 1)
    .map((line) => line.split("\t"))
    .filter((cells) => cells.some((c) => c.trim()))
}

/** dd/mm/yyyy (Nigerian) or yyyy-mm-dd → yyyy-mm-dd. */
function pasteDate(v: string) {
  const t = v.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t
  const m = t.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/)
  if (!m) return t
  const y = m[3].length === 2 ? `20${m[3]}` : m[3]
  return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`
}

function QuickCertificates({ onClose }: { onClose: () => void }) {
  const { profiles, byPractitioner, loading, error } = usePractitioners()
  const logo = useInlineLogo(SO_LOGO)
  const profileById = React.useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles])
  const siteById = React.useMemo(() => {
    const m = new Map<string, Site>()
    byPractitioner.forEach((list) => list.forEach((s) => m.set(s.id, s)))
    return m
  }, [byPractitioner])

  const [rows, setRows] = React.useState<GridRow[]>(() => {
    try {
      const saved = window.sessionStorage.getItem(DRAFT_KEY)
      const parsed = saved ? (JSON.parse(saved) as GridRow[]) : null
      if (parsed?.length) return parsed.map((r) => ({ ...blankRow(), ...r, key: newKey() }))
    } catch {
      // Storage unavailable — start fresh.
    }
    return [blankRow()]
  })
  const [activeKey, setActiveKey] = React.useState<string>(() => rows[0]?.key ?? "")
  const [serverErrors, setServerErrors] = React.useState<Record<string, { error: string; fields?: SettingOutErrors }>>({})
  const [touched, setTouched] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [done, setDone] = React.useState<{ code: string; companyName: string; siteReferenceCode: string; newSite: boolean; location: string }[] | null>(null)
  const [bulkPractitioner, setBulkPractitioner] = React.useState("")
  /** Sites ticked in the multi-select picker. */
  const [checkedSites, setCheckedSites] = React.useState<Set<string>>(new Set())
  const [bulkDate, setBulkDate] = React.useState(todayIso())
  const [showPreview, setShowPreview] = React.useState(true)

  React.useEffect(() => {
    try {
      const meaningful = rows.filter((r) => r.practitionerId || r.siteLocation)
      if (meaningful.length) window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(meaningful))
      else window.sessionStorage.removeItem(DRAFT_KEY)
    } catch {
      // ignore
    }
  }, [rows])

  const update = (key: string, patch: Partial<GridRow>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)))
    setServerErrors((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  const pickPractitioner = (row: GridRow, practitionerId: string) => {
    const p = profileById.get(practitionerId)
    update(row.key, {
      practitionerId,
      companyName: companyOf(p),
      siteId: "",
      siteLocation: "",
      latitude: "",
      longitude: "",
      widthM: "",
      heightM: "",
      reissue: false,
    })
  }

  const pickSite = (row: GridRow, siteId: string) => {
    if (siteId === NEW_SITE) {
      update(row.key, { siteId: NEW_SITE, siteLocation: "", latitude: "", longitude: "", widthM: "", heightM: "", reissue: false })
      return
    }
    const site = siteById.get(siteId)
    if (site) update(row.key, fromSite({ ...row }, site))
  }

  const addRow = (after?: GridRow) => {
    const base = blankRow(after?.settingOutDate || bulkDate)
    if (after?.practitionerId) Object.assign(base, { practitionerId: after.practitionerId, companyName: after.companyName })
    setRows((prev) => {
      if (!after) return [...prev, base]
      const i = prev.findIndex((r) => r.key === after.key)
      return [...prev.slice(0, i + 1), base, ...prev.slice(i + 1)]
    })
    setActiveKey(base.key)
    return base
  }

  const duplicate = (row: GridRow) => {
    const copy = { ...row, key: newKey(), siteId: row.siteId === NEW_SITE ? NEW_SITE : "", reissue: false }
    setRows((prev) => {
      const i = prev.findIndex((r) => r.key === row.key)
      return [...prev.slice(0, i + 1), copy, ...prev.slice(i + 1)]
    })
    setActiveKey(copy.key)
  }

  const remove = (row: GridRow) => {
    setRows((prev) => {
      const next = prev.filter((r) => r.key !== row.key)
      return next.length ? next : [blankRow(bulkDate)]
    })
  }

  const inGrid = React.useMemo(() => new Set(rows.map((r) => r.siteId).filter((id) => id && id !== NEW_SITE)), [rows])
  const pickerSites = bulkPractitioner ? byPractitioner.get(bulkPractitioner) ?? [] : []
  const selectable = pickerSites.filter((s) => !inGrid.has(s.id))

  /** Choosing a practitioner in the picker pre-ticks their sites that have no certificate yet. */
  const choosePickerPractitioner = (id: string) => {
    setBulkPractitioner(id)
    const sites = (byPractitioner.get(id) ?? []).filter((s) => !certified(s) && !inGrid.has(s.id))
    setCheckedSites(new Set(sites.map((s) => s.id)))
  }

  const togglePickerSite = (id: string) =>
    setCheckedSites((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  /** Adds the ticked sites as rows. Certified sites come in flagged for Reissue. */
  const addCheckedSites = () => {
    const p = profileById.get(bulkPractitioner)
    if (!p) {
      toast.warning({ title: "Pick a practitioner first" })
      return
    }
    const sites = pickerSites.filter((s) => checkedSites.has(s.id) && !inGrid.has(s.id))
    if (!sites.length) {
      toast.info({ title: "No sites ticked", description: "Tick the sites to add, or use “New site” in a row for a site not on file." })
      return
    }
    const added = sites.map((s) => fromSite({ ...blankRow(bulkDate), practitionerId: p.id, companyName: companyOf(p) }, s))
    setRows((prev) => {
      const kept = prev.filter((r) => r.practitionerId || r.siteLocation)
      return [...kept, ...added]
    })
    setActiveKey(added[0].key)
    setCheckedSites(new Set())
    toast.success({ title: `${added.length} site${added.length === 1 ? "" : "s"} added`, description: p.companyName })
  }

  const applyDateToAll = () => {
    if (!bulkDate) return
    setRows((prev) => prev.map((r) => ({ ...r, settingOutDate: bulkDate })))
  }

  /* ----- Excel-like keyboard and paste ----- */

  const focusCell = (rowIndex: number, field: GridField) => {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLInputElement>(`[data-cell="${rowIndex}:${field}"]`)
      el?.focus()
      el?.select?.()
    })
  }

  const onCellKey = (e: React.KeyboardEvent<HTMLInputElement>, rowIndex: number, field: GridField) => {
    if (e.key !== "Enter") return
    e.preventDefault()
    if (rowIndex === rows.length - 1) addRow(rows[rowIndex])
    focusCell(rowIndex + 1, field)
  }

  const onCellPaste = (e: React.ClipboardEvent<HTMLInputElement>, rowIndex: number, field: GridField) => {
    const text = e.clipboardData.getData("text/plain")
    if (!/[\t\n]/.test(text.trim())) return
    e.preventDefault()
    const grid = parseClipboard(text)
    const start = PASTE_ORDER.indexOf(field)
    setRows((prev) => {
      const next = [...prev]
      grid.forEach((cells, r) => {
        const target = rowIndex + r
        if (!next[target]) {
          const seed = next[target - 1]
          next[target] = { ...blankRow(seed?.settingOutDate || bulkDate), practitionerId: seed?.practitionerId ?? "", companyName: seed?.companyName ?? "", siteId: seed?.practitionerId ? NEW_SITE : "" }
        }
        const row = { ...next[target] }
        cells.forEach((value, c) => {
          const col = PASTE_ORDER[start + c]
          if (!col) return
          row[col] = col === "settingOutDate" ? pasteDate(value) : value.trim()
        })
        if (row.practitionerId && !row.siteId) row.siteId = NEW_SITE
        next[target] = row
      })
      return next
    })
    toast.success({ title: `Pasted ${grid.length} row${grid.length === 1 ? "" : "s"}`, description: "Check the practitioner and site on each new row." })
  }

  /* ----- Validation ----- */

  const checked = rows.map((r) => {
    const clean = cleanRow({ ...r, siteId: r.siteId === NEW_SITE ? "" : r.siteId })
    const errors: SettingOutErrors = validateRow(clean)
    if (!r.siteId) errors.siteId = "Pick a site or “New site”"
    const site = r.siteId && r.siteId !== NEW_SITE ? siteById.get(r.siteId) : undefined
    const needsReissue = certified(site) && !r.reissue
    const dupe = r.siteId && r.siteId !== NEW_SITE && rows.filter((x) => x.siteId === r.siteId).length > 1
    if (dupe) errors.siteId = "This site is in the grid twice"
    const server = serverErrors[r.key]
    return { row: r, clean, errors: { ...errors, ...(server?.fields ?? {}) }, site, needsReissue, server }
  })
  const blank = (r: GridRow) => !r.practitionerId && !r.siteLocation && !r.latitude && !r.longitude
  const candidates = checked.filter((c) => !blank(c.row))
  const ready = candidates.filter((c) => !Object.keys(c.errors).length && !c.needsReissue)
  const attention = candidates.length - ready.length

  const active = checked.find((c) => c.row.key === activeKey) ?? checked[0]

  const generate = async () => {
    setTouched(true)
    if (!candidates.length) {
      toast.warning({ title: "Add at least one site" })
      return
    }
    if (attention) {
      toast.warning({ title: `${attention} row${attention === 1 ? "" : "s"} need attention`, description: "Fix the cells marked in red, then generate." })
      const first = candidates.find((c) => Object.keys(c.errors).length || c.needsReissue)
      if (first) setActiveKey(first.row.key)
      return
    }
    setBusy(true)
    setServerErrors({})
    try {
      const payload = candidates.map((c) => ({ ...c.clean, reissue: c.row.reissue }))
      const json = (await api("POST", { rows: payload })) as { results: { index: number; code: string; siteReferenceCode: string; newSite: boolean; companyName: string }[] }
      setDone(
        json.results.map((r) => ({
          code: r.code,
          companyName: r.companyName,
          siteReferenceCode: r.siteReferenceCode,
          newSite: r.newSite,
          location: candidates[r.index]?.clean.siteLocation ?? "",
        })),
      )
      try {
        window.sessionStorage.removeItem(DRAFT_KEY)
      } catch {
        // ignore
      }
      toast.success({ title: `${json.results.length} certificate${json.results.length === 1 ? "" : "s"} generated` })
    } catch (err) {
      const e = err as Error & { rows?: { index: number; error: string; fields?: SettingOutErrors }[] }
      if (e.rows?.length) {
        const map: Record<string, { error: string; fields?: SettingOutErrors }> = {}
        e.rows.forEach((r) => {
          const c = candidates[r.index]
          if (c) map[c.row.key] = { error: r.error, fields: r.fields }
        })
        setServerErrors(map)
        const first = candidates[e.rows[0].index]
        if (first) setActiveKey(first.row.key)
      }
      toast.error({ title: "Not generated", description: e.message })
    } finally {
      setBusy(false)
    }
  }

  const startAgain = () => {
    setDone(null)
    setTouched(false)
    const fresh = blankRow(bulkDate)
    setRows([fresh])
    setActiveKey(fresh.key)
  }

  /* ----- Options ----- */

  const practitionerOptions: ComboOption[] = React.useMemo(
    () =>
      profiles.map((p) => {
        const sites = byPractitioner.get(p.id) ?? []
        return { value: p.id, label: p.companyName, hint: `${p.doasPractitionerId || "No DOAS ID"} · ${sites.length} site${sites.length === 1 ? "" : "s"}` }
      }),
    [profiles, byPractitioner],
  )
  const typeOptions: ComboOption[] = BILLBOARD_TYPES.map((t) => ({ value: t, label: t }))

  const siteOptions = (practitionerId: string): ComboOption[] => [
    { value: NEW_SITE, label: "New site", hint: "Not on file yet — type its details in the row", tone: "new" },
    ...(byPractitioner.get(practitionerId) ?? []).map((s) => ({
      value: s.id,
      label: `${shortRef(s.siteReferenceCode) || "Site"} · ${s.structureType || "—"}`,
      hint: `${siteLocationOf(s) || "No location on file"}${certified(s) ? ` · certified ${formatSettingOutDate(s.settingOutCertificate?.settingOutDate)}` : ""}`,
      tone: certified(s) ? ("done" as const) : undefined,
    })),
  ]

  const show = (c: (typeof checked)[number], f: keyof SettingOutRowInput) => (touched || c.server || c.row[f as keyof GridRow] ? c.errors[f] : undefined)

  const cellInput = (c: (typeof checked)[number], rowIndex: number, field: GridField, props: { placeholder?: string; mono?: boolean; type?: string; width?: string } = {}) => {
    const err = show(c, field)
    return (
      <input
        data-cell={`${rowIndex}:${field}`}
        type={props.type ?? "text"}
        inputMode={field === "latitude" || field === "longitude" || field === "widthM" || field === "heightM" ? "decimal" : undefined}
        value={c.row[field]}
        placeholder={props.placeholder}
        title={err ?? undefined}
        onFocus={() => setActiveKey(c.row.key)}
        onChange={(e) => update(c.row.key, { [field]: e.target.value } as Partial<GridRow>)}
        onKeyDown={(e) => onCellKey(e, rowIndex, field)}
        onPaste={(e) => onCellPaste(e, rowIndex, field)}
        className={cn(
          "h-9 w-full rounded-md border bg-card px-2.5 text-[12.5px] outline-none transition-colors focus:border-ring focus:ring-2 focus:ring-ring/20",
          props.mono && "font-mono",
          err ? "border-[hsl(var(--state-stop))] bg-[hsl(var(--state-stop-soft))]" : "border-input",
        )}
      />
    )
  }

  /* ----- Render ----- */

  if (done) {
    return (
      <Sheet open onClose={onClose} title="Certificates generated" caption={`${done.length} setting-out certificate${done.length === 1 ? "" : "s"}`} width="max-w-3xl">
        <div className="space-y-5">
          <div className="flex items-start gap-3 rounded-xl border border-[hsl(var(--state-clear))]/30 bg-[hsl(var(--state-clear-soft))] px-4 py-3.5">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[hsl(var(--state-clear))]" />
            <div className="text-[13px]">
              <p className="font-semibold text-foreground">All done.</p>
              <p className="text-muted-foreground">
                Each certificate has its own verification code, QR code and barcode.
                {done.some((d) => d.newSite) ? " New sites were added to the practitioners' files as Pending — complete them from the Practitioners registry." : ""}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={batchPath(done.map((d) => d.code))}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-[13px] font-semibold text-primary-foreground hover:opacity-90"
            >
              <Printer className="h-4 w-4" /> Print all {done.length}
            </a>
            <ActionButton tone="quiet" icon={Plus} onClick={startAgain}>
              Generate more
            </ActionButton>
          </div>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {done.map((d) => (
              <li key={d.code} className="flex flex-col gap-1.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-foreground">
                    {d.companyName}
                    {d.newSite ? <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-primary">New site</span> : null}
                  </p>
                  <p className="truncate text-[12px] text-muted-foreground">{d.location}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {d.siteReferenceCode ? `${d.siteReferenceCode} · ` : ""}
                    {d.code}
                  </p>
                </div>
                <a
                  href={documentPath(d.code)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold text-accent underline-offset-4 hover:underline"
                >
                  Open certificate <ExternalLink className="h-3 w-3" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Quick setting-out certificates"
      caption="Pick a practitioner and site — or add a new site — then generate certificates for every row at once"
      width="max-w-[1680px]"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[12.5px] text-muted-foreground">
            <span className="font-semibold text-foreground">{ready.length}</span> ready
            {attention ? (
              <>
                {" · "}
                <span className="font-semibold text-[hsl(var(--state-stop))]">{attention} need attention</span>
              </>
            ) : null}
            <span className="hidden sm:inline"> · Tip: paste rows straight from Excel into any cell; Enter moves down.</span>
          </p>
          <div className="flex gap-2">
            <ActionButton tone="quiet" onClick={onClose}>
              Close
            </ActionButton>
            <ActionButton icon={busy ? Loader2 : Stamp} disabled={busy || !candidates.length} onClick={generate}>
              {busy ? "Generating…" : `Generate ${candidates.length || ""} certificate${candidates.length === 1 ? "" : "s"}`}
            </ActionButton>
          </div>
        </div>
      }
    >
      {error ? (
        <LoadFailed error={error} what="Practitioners" />
      ) : loading ? (
        <RowsSkeleton rows={4} columns={8} />
      ) : (
        <div className="space-y-4">
          {/* Toolbar */}
          <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-3 lg:flex-row lg:items-end">
            <label className="flex-1">
              <span className="mb-1 block text-[11.5px] font-semibold text-muted-foreground">Add several sites of a practitioner</span>
              <Combo value={bulkPractitioner} options={practitionerOptions} onChange={choosePickerPractitioner} placeholder="Search practitioner…" />
            </label>
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end">
              <label>
                <span className="mb-1 block text-[11.5px] font-semibold text-muted-foreground">Date of setting-out</span>
                <input
                  type="date"
                  value={bulkDate}
                  max={todayIso()}
                  onChange={(e) => setBulkDate(e.target.value)}
                  className="h-9 rounded-md border border-input bg-card px-2.5 text-[12.5px] outline-none focus:border-ring"
                />
              </label>
              <ActionButton tone="quiet" onClick={applyDateToAll}>
                Apply to all rows
              </ActionButton>
            </div>
            <div className="flex gap-2">
              <ActionButton tone="quiet" icon={Plus} onClick={() => addRow(rows[rows.length - 1])}>
                Add row
              </ActionButton>
              <button
                type="button"
                onClick={() => setShowPreview((v) => !v)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-semibold",
                  showPreview ? "border-primary/40 bg-primary/10 text-primary" : "border-border text-foreground hover:bg-muted",
                )}
              >
                <Eye className="h-4 w-4" /> Preview
              </button>
            </div>
          </div>

          {/* Multi-select site picker */}
          {bulkPractitioner ? (
            <div className="rounded-xl border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
                <p className="text-[13px] font-semibold text-foreground">
                  {profileById.get(bulkPractitioner)?.companyName} · {pickerSites.length} site{pickerSites.length === 1 ? "" : "s"} on file
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCheckedSites(new Set(selectable.map((x) => x.id)))}
                    className="rounded-md px-2 py-1 text-[12.5px] font-semibold text-primary hover:bg-primary/10"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setCheckedSites(new Set(selectable.filter((x) => !certified(x)).map((x) => x.id)))}
                    className="rounded-md px-2 py-1 text-[12.5px] font-semibold text-primary hover:bg-primary/10"
                  >
                    Uncertified only
                  </button>
                  <button type="button" onClick={() => setCheckedSites(new Set())} className="rounded-md px-2 py-1 text-[12.5px] font-semibold text-muted-foreground hover:bg-muted">
                    Clear
                  </button>
                  <ActionButton icon={FileStack} disabled={!checkedSites.size} onClick={addCheckedSites}>
                    Add {checkedSites.size || ""} selected
                  </ActionButton>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkPractitioner("")
                      setCheckedSites(new Set())
                    }}
                    className="rounded-md px-2 py-1 text-[12.5px] font-semibold text-muted-foreground hover:bg-muted"
                  >
                    Done
                  </button>
                </div>
              </div>
              {pickerSites.length ? (
                <ul className="grid max-h-64 gap-1 overflow-y-auto p-2 scroll-slim sm:grid-cols-2 xl:grid-cols-3">
                  {pickerSites.map((site) => {
                    const added = inGrid.has(site.id)
                    const done = certified(site)
                    return (
                      <li key={site.id}>
                        <label
                          className={cn(
                            "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-[12.5px] transition-colors",
                            added ? "cursor-default border-dashed border-border opacity-60" : checkedSites.has(site.id) ? "border-primary/40 bg-primary/[0.06]" : "border-border hover:bg-muted/50",
                          )}
                        >
                          <input type="checkbox" className="mt-0.5" disabled={added} checked={added || checkedSites.has(site.id)} onChange={() => togglePickerSite(site.id)} />
                          <span className="min-w-0">
                            <span className="flex flex-wrap items-center gap-1.5 font-semibold text-foreground">
                              {shortRef(site.siteReferenceCode) || "Site"} · {site.structureType || "—"}
                              {added ? <span className="rounded bg-muted px-1.5 text-[10.5px] font-semibold text-muted-foreground">In grid</span> : null}
                              {done ? (
                                <span className="rounded bg-[hsl(var(--state-clear-soft))] px-1.5 text-[10.5px] font-semibold text-[hsl(var(--state-clear))]">
                                  Certified {formatSettingOutDate(site.settingOutCertificate?.settingOutDate)}
                                </span>
                              ) : null}
                            </span>
                            <span className="block truncate text-muted-foreground">{siteLocationOf(site) || "No location on file"}</span>
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground">No sites on file for this practitioner. Add a row and choose “New site”.</p>
              )}
              {[...checkedSites].some((id) => certified(siteById.get(id))) ? (
                <p className="border-t border-border px-3.5 py-2 text-[12px] text-[hsl(var(--state-wait))]">
                  Some ticked sites already have a certificate — tick “Reissue” on their rows to replace it.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className={cn("grid gap-4", showPreview && "min-[1880px]:grid-cols-[minmax(0,1fr)_360px]")}>
            {/* Grid */}
            <div className="overflow-x-auto rounded-xl border border-border scroll-slim">
              <table className="w-full min-w-[1240px] border-collapse text-left">
                <thead className="sticky top-0 z-10 bg-muted/80 backdrop-blur">
                  <tr className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="w-9 px-2 py-2.5 text-center">#</th>
                    <th className="w-[180px] px-1.5 py-2.5">Practitioner</th>
                    <th className="w-[150px] px-1.5 py-2.5">Site</th>
                    <th className="w-[170px] px-1.5 py-2.5">Name of company</th>
                    <th className="min-w-[200px] px-1.5 py-2.5">Site location</th>
                    <th className="w-[100px] px-1.5 py-2.5">Latitude</th>
                    <th className="w-[100px] px-1.5 py-2.5">Longitude</th>
                    <th className="w-[140px] px-1.5 py-2.5">Billboard type</th>
                    <th className="w-[72px] px-1.5 py-2.5">Width (m)</th>
                    <th className="w-[72px] px-1.5 py-2.5">Height (m)</th>
                    <th className="w-[138px] px-1.5 py-2.5">Set out on</th>
                    <th className="w-[72px] px-1.5 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {checked.map((c, i) => {
                    const r = c.row
                    const isActive = r.key === active?.row.key
                    const message = c.server?.error ?? (touched ? Object.values(c.errors)[0] : undefined)
                    return (
                      <React.Fragment key={r.key}>
                        <tr
                          onClick={() => setActiveKey(r.key)}
                          className={cn("border-t border-border align-top", isActive ? "bg-primary/[0.04]" : "hover:bg-muted/30")}
                        >
                          <td className={cn("px-2 py-2 text-center text-[12px] font-semibold", isActive ? "text-primary" : "text-muted-foreground")}>
                            {i + 1}
                          </td>
                          <td className="px-1.5 py-2" onFocus={() => setActiveKey(r.key)}>
                            <Combo
                              cellId={`${i}:practitioner`}
                              value={r.practitionerId}
                              options={practitionerOptions}
                              onChange={(v) => pickPractitioner(r, v)}
                              placeholder="Search…"
                              invalid={Boolean(show(c, "practitionerId"))}
                            />
                          </td>
                          <td className="px-1.5 py-2" onFocus={() => setActiveKey(r.key)}>
                            {r.practitionerId ? (
                              <Combo
                                cellId={`${i}:site`}
                                value={r.siteId}
                                options={siteOptions(r.practitionerId)}
                                onChange={(v) => pickSite(r, v)}
                                placeholder="Pick site…"
                                invalid={Boolean(touched || c.server ? c.errors.siteId : undefined)}
                              />
                            ) : (
                              <div className="flex h-9 items-center rounded-md border border-dashed border-border px-2.5 text-[12px] text-muted-foreground">Pick practitioner first</div>
                            )}
                          </td>
                          <td className="px-1.5 py-2">{cellInput(c, i, "companyName", { placeholder: "AS ON THE CERTIFICATE" })}</td>
                          <td className="px-1.5 py-2">{cellInput(c, i, "siteLocation", { placeholder: "Axis, landmark, district" })}</td>
                          <td className="px-1.5 py-2">{cellInput(c, i, "latitude", { placeholder: "9.0765", mono: true })}</td>
                          <td className="px-1.5 py-2">{cellInput(c, i, "longitude", { placeholder: "7.3986", mono: true })}</td>
                          <td className="px-1.5 py-2" onFocus={() => setActiveKey(r.key)}>
                            <Combo
                              cellId={`${i}:billboardType`}
                              value={r.billboardType}
                              options={typeOptions}
                              onChange={(v) => update(r.key, { billboardType: v })}
                              placeholder="Type…"
                              allowFree
                              invalid={Boolean(show(c, "billboardType"))}
                            />
                          </td>
                          <td className="px-1.5 py-2">{cellInput(c, i, "widthM", { placeholder: "12" })}</td>
                          <td className="px-1.5 py-2">{cellInput(c, i, "heightM", { placeholder: "4" })}</td>
                          <td className="px-1.5 py-2">{cellInput(c, i, "settingOutDate", { type: "date" })}</td>
                          <td className="px-1.5 py-2">
                            <div className="flex items-center justify-end gap-0.5">
                              <button type="button" title="Duplicate row" aria-label="Duplicate row" onClick={() => duplicate(r)} className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground">
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                              <button type="button" title="Remove row" aria-label="Remove row" onClick={() => remove(r)} className="rounded-md p-2 text-muted-foreground hover:bg-[hsl(var(--state-stop-soft))] hover:text-[hsl(var(--state-stop))]">
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                        {c.needsReissue || r.siteId === NEW_SITE || message ? (
                          <tr className={cn(isActive ? "bg-primary/[0.04]" : "")}>
                            <td />
                            <td colSpan={11} className="px-1.5 pb-2.5">
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px]">
                                {r.siteId === NEW_SITE ? (
                                  <span className="inline-flex items-center gap-1.5 text-primary">
                                    <MapPinned className="h-3.5 w-3.5" /> New site — it will be added to {profileById.get(r.practitionerId)?.companyName ?? "the practitioner"}&rsquo;s file as Pending.
                                  </span>
                                ) : null}
                                {certified(c.site) ? (
                                  <label className="inline-flex items-center gap-1.5 text-[hsl(var(--state-wait))]">
                                    <AlertTriangle className="h-3.5 w-3.5" />
                                    Already certified ({c.site?.settingOutCertificate?.code}, {formatSettingOutDate(c.site?.settingOutCertificate?.settingOutDate)}).
                                    <input type="checkbox" className="ml-1" checked={r.reissue} onChange={(e) => update(r.key, { reissue: e.target.checked })} />
                                    <span className="font-semibold text-foreground">Reissue (revokes the old one)</span>
                                  </label>
                                ) : null}
                                {message && !(certified(c.site) && c.needsReissue && !c.server) ? (
                                  <span className="inline-flex items-center gap-1.5 font-medium text-[hsl(var(--state-stop))]">
                                    <AlertTriangle className="h-3.5 w-3.5" /> {message}
                                  </span>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </React.Fragment>
                    )
                  })}
                </tbody>
              </table>
              <button
                type="button"
                onClick={() => addRow(rows[rows.length - 1])}
                className="flex w-full items-center justify-center gap-1.5 border-t border-dashed border-border py-2.5 text-[12.5px] font-semibold text-muted-foreground hover:bg-muted/40 hover:text-foreground"
              >
                <Plus className="h-3.5 w-3.5" /> Add another site
              </button>
            </div>

            {/* Preview */}
            {showPreview && active ? (
              <aside className="space-y-2 min-[1880px]:sticky min-[1880px]:top-0 min-[1880px]:self-start">
                <p className="text-center text-[12px] font-semibold text-muted-foreground min-[1880px]:text-left">
                  Preview · row {checked.indexOf(active) + 1}
                  {active.clean.settingOutDate && developmentDeadline(active.clean.settingOutDate) ? (
                    <span className="font-normal"> · develop by {formatSettingOutDate(developmentDeadline(active.clean.settingOutDate))}</span>
                  ) : null}
                </p>
                <div className="mx-auto max-w-[360px] overflow-hidden rounded-lg border border-border bg-white shadow-sm">
                  <SettingOutCertificate preview logoSrc={logo} fields={active.clean} reference={active.site?.siteReferenceCode} />
                </div>
                <p className="text-center text-[11.5px] text-muted-foreground">The QR code, barcode and verification code are added when you generate.</p>
              </aside>
            ) : null}
          </div>
        </div>
      )}
    </Sheet>
  )
}
