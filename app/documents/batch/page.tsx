"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { doc, getDoc } from "firebase/firestore"
import { Loader2, Printer, ShieldAlert } from "lucide-react"
import { COL, db } from "@/lib/firebase"
import { isSettingOut, type SettingOutDocument } from "@/lib/setting-out"
import { SETTING_OUT_PRINT_CSS, SO_LOGO, SettingOutSheet } from "@/components/documents/setting-out-certificate"
import { useInlineLogo } from "@/components/documents/licence-certificate"

/** Prints several setting-out certificates in one go: /documents/batch?codes=A,B,C (one A4 page each). */
function BatchView() {
  const params = useSearchParams()
  const codes = React.useMemo(
    () =>
      Array.from(
        new Set(
          (params?.get("codes") ?? "")
            .split(",")
            .map((c) => decodeURIComponent(c).trim().toUpperCase())
            .filter(Boolean),
        ),
      ).slice(0, 60),
    [params],
  )
  const logo = useInlineLogo(SO_LOGO)
  const [state, setState] = React.useState<{ loading: boolean; docs: SettingOutDocument[]; missing: string[] }>({ loading: true, docs: [], missing: [] })

  React.useEffect(() => {
    let cancelled = false
    setState({ loading: true, docs: [], missing: [] })
    Promise.all(codes.map((c) => getDoc(doc(db, COL.issuedDocuments, c)).catch(() => null))).then((snaps) => {
      if (cancelled) return
      const docs: SettingOutDocument[] = []
      const missing: string[] = []
      snaps.forEach((snap, i) => {
        const d = snap?.exists() ? snap.data() : null
        if (d && isSettingOut(d as SettingOutDocument)) docs.push(d as SettingOutDocument)
        else missing.push(codes[i])
      })
      setState({ loading: false, docs, missing })
    })
    return () => {
      cancelled = true
    }
  }, [codes])

  if (state.loading)
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-100">
        <Loader2 className="h-6 w-6 animate-spin text-neutral-500" />
      </div>
    )

  return (
    <div className="so-page min-h-screen bg-neutral-100 px-3 py-6 sm:py-8">
      <style dangerouslySetInnerHTML={{ __html: SETTING_OUT_PRINT_CSS }} />
      <div className="so-screen-only mx-auto mb-4 flex max-w-[820px] flex-wrap items-center justify-between gap-3">
        <p className="text-[13.5px] font-semibold text-neutral-800">
          {state.docs.length} setting-out certificate{state.docs.length === 1 ? "" : "s"}
        </p>
        <button
          type="button"
          onClick={() => window.print()}
          disabled={!state.docs.length}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-3 py-2 text-[13px] font-semibold text-white hover:bg-emerald-900 disabled:opacity-50"
        >
          <Printer className="h-4 w-4" /> Print all / save PDF
        </button>
      </div>
      {state.missing.length ? (
        <p className="so-screen-only mx-auto mb-3 flex max-w-[820px] items-center gap-1.5 text-[12.5px] text-red-700">
          <ShieldAlert className="h-4 w-4" /> Not found: {state.missing.join(", ")}
        </p>
      ) : null}
      <div className="space-y-6 print:space-y-0">
        {state.docs.map((d) => (
          <SettingOutSheet key={d.code} document={d} logo={logo} />
        ))}
      </div>
      <p className="so-screen-only mx-auto mt-3 max-w-[820px] text-center text-[12px] text-neutral-500">
        One certificate per A4 portrait page. In the print dialog choose A4, Portrait, margins None, and turn on background graphics.
      </p>
    </div>
  )
}

export default function SettingOutBatchPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-neutral-100">
          <Loader2 className="h-6 w-6 animate-spin text-neutral-500" />
        </div>
      }
    >
      <BatchView />
    </React.Suspense>
  )
}
