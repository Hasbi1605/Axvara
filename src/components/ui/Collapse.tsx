"use client";

/**
 * Buka/tutup mulus (grid-template-rows 0fr -> 1fr + opacity, 220ms ease-out; buka dan tutup beranimasi bersamaan saat exclusive-open bertukar).
 * Isi TETAP terpasang selama animasi tutup; saat tertutup `inert` + `aria-hidden` + `visibility:hidden` (setelah transisi) sehingga tidak
 * bisa difokus dan tidak dibacakan. React 18 belum mengenal prop `inert`, jadi atributnya diatur lewat ref.
 */
const COLLAPSE_MOTION = "transition-[grid-template-rows,opacity,visibility] duration-[220ms] ease-out motion-reduce:transition-none";
export function Collapse({ open, id, children }: { open: boolean; id?: string; children: React.ReactNode }) {
  // Atribut `inert` diatur lewat ref: React 18 membuang prop tak dikenal ber-nilai kosong pada build produksi.
  const setInert = (el: HTMLDivElement | null) => {
    if (!el) return;
    if (open) el.removeAttribute("inert");
    else el.setAttribute("inert", "");
  };
  return (
    <div ref={setInert} id={id} data-collapse={open ? "open" : "closed"} aria-hidden={open ? undefined : true} className={`grid ${COLLAPSE_MOTION} ${open ? "grid-rows-[1fr] opacity-100" : "invisible grid-rows-[0fr] opacity-0"}`}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
