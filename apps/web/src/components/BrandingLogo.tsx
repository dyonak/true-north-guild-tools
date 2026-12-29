"use client";

import { useEffect, useRef, useState, useTransition, type PointerEvent as ReactPointerEvent } from "react";
import { useRouter } from "next/navigation";

type Result = { ok?: string; error?: string };
/** The part of the picture to keep, in the picture's own pixels. */
type Box = { x0: number; y0: number; x1: number; y1: number };
type Edge = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se" | "move";
type Picked = { img: HTMLImageElement; url: string; width: number; height: number; vector: boolean };

const HANDLES: Exclude<Edge, "move">[] = ["n", "s", "e", "w", "nw", "ne", "sw", "se"];
/** The smallest box the edges can be dragged to, in picture pixels. */
const MIN_SIDE = 8;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/**
 * Where the picture's content is: everything that isn't transparent or, for a
 * picture with no transparency, isn't the colour of its top left corner.
 * Null when the picture is all one colour.
 */
function contentBox(p: Picked): Box | null {
  // Look at a scaled-down copy: plenty to find the edges, and quick on large pictures.
  const scale = Math.min(1, 800 / Math.max(p.width, p.height));
  const w = Math.max(1, Math.round(p.width * scale));
  const h = Math.max(1, Math.round(p.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(p.img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let transparent = false;
  for (let i = 3; i < px.length; i += 4) {
    if (px[i]! < 250) {
      transparent = true;
      break;
    }
  }
  const [r0, g0, b0] = [px[0]!, px[1]!, px[2]!];
  const isContent = (i: number) =>
    transparent ? px[i + 3]! > 12 : Math.abs(px[i]! - r0) + Math.abs(px[i + 1]! - g0) + Math.abs(px[i + 2]! - b0) > 36;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isContent((y * w + x) * 4)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  // One scaled pixel of slack, so soft edges and shadows aren't clipped.
  return {
    x0: Math.max(0, Math.floor((x0 - 1) / scale)),
    y0: Math.max(0, Math.floor((y0 - 1) / scale)),
    x1: Math.min(p.width, Math.ceil((x1 + 2) / scale)),
    y1: Math.min(p.height, Math.ceil((y1 + 2) / scale)),
  };
}

function loadPicture(file: File): Promise<Picked> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const vector = file.type === "image/svg+xml";
      // A vector picture with no size of its own still needs one to be drawn.
      const width = img.naturalWidth || 1200;
      const height = img.naturalHeight || 300;
      resolve({ img, url, width, height, vector });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("unreadable"));
    };
    img.src = url;
  });
}

/**
 * Settings > Branding. Pick an image, drag the edges of the box to trim it,
 * and save: the trimmed part is scaled down here in the browser and sent as a
 * PNG. It sits inside the Settings form, so it calls its server actions
 * directly instead of submitting a form.
 */
export function BrandingLogo({
  guildName,
  current,
  maxWidth,
  maxHeight,
  save,
  remove,
}: {
  guildName: string;
  current: { src: string; width: number; height: number } | null;
  /** The largest logo the server stores; larger trims are scaled down to fit. */
  maxWidth: number;
  maxHeight: number;
  save: (fd: FormData) => Promise<Result>;
  remove: () => Promise<Result>;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [result, setResult] = useState<Result>({});
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ edge: Edge; startX: number; startY: number; from: Box } | null>(null);

  useEffect(() => () => void (picked && URL.revokeObjectURL(picked.url)), [picked]);

  // The preview: the trimmed part exactly as the header will draw it.
  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas || !picked || !box) return;
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    canvas.height = 88;
    canvas.width = Math.max(1, Math.round((88 * w) / h));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(picked.img, box.x0, box.y0, w, h, 0, 0, canvas.width, canvas.height);
  }, [picked, box]);

  async function choose(file: File | undefined) {
    setResult({});
    if (!file) return;
    if (!file.type.startsWith("image/")) return setResult({ error: "Choose an image file (PNG, JPEG, WebP, GIF, or SVG)." });
    if (file.size > MAX_FILE_BYTES) return setResult({ error: "That file is over 20 MB. Choose a smaller image." });
    try {
      const p = await loadPicture(file);
      setPicked(p);
      // Start with the empty edges already trimmed off; the box can be dragged from there.
      setBox(contentBox(p) ?? { x0: 0, y0: 0, x1: p.width, y1: p.height });
    } catch {
      setResult({ error: "That file couldn't be read as an image. Choose a PNG, JPEG, WebP, GIF, or SVG." });
    }
  }

  function cancel() {
    setPicked(null);
    setBox(null);
    setResult({});
    if (fileRef.current) fileRef.current.value = "";
  }

  function down(e: ReactPointerEvent<HTMLElement>, edge: Edge) {
    if (!box || pending) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { edge, startX: e.clientX, startY: e.clientY, from: box };
  }

  function move(e: ReactPointerEvent<HTMLElement>) {
    const d = drag.current;
    const stage = stageRef.current;
    if (!d || !stage || !picked) return;
    const rect = stage.getBoundingClientRect();
    const dx = Math.round(((e.clientX - d.startX) * picked.width) / rect.width);
    const dy = Math.round(((e.clientY - d.startY) * picked.height) / rect.height);
    const b = { ...d.from };
    if (d.edge === "move") {
      const mx = Math.min(Math.max(dx, -b.x0), picked.width - b.x1);
      const my = Math.min(Math.max(dy, -b.y0), picked.height - b.y1);
      setBox({ x0: b.x0 + mx, y0: b.y0 + my, x1: b.x1 + mx, y1: b.y1 + my });
      return;
    }
    if (d.edge.includes("w")) b.x0 = Math.min(Math.max(0, b.x0 + dx), b.x1 - MIN_SIDE);
    if (d.edge.includes("e")) b.x1 = Math.max(Math.min(picked.width, b.x1 + dx), b.x0 + MIN_SIDE);
    if (d.edge.includes("n")) b.y0 = Math.min(Math.max(0, b.y0 + dy), b.y1 - MIN_SIDE);
    if (d.edge.includes("s")) b.y1 = Math.max(Math.min(picked.height, b.y1 + dy), b.y0 + MIN_SIDE);
    setBox(b);
  }

  function up() {
    drag.current = null;
  }

  function submit() {
    if (!picked || !box) return;
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    // Never larger than the server stores; photos are never enlarged, vector pictures are drawn at full size.
    const scale = Math.min(maxWidth / w, maxHeight / h, picked.vector ? Infinity : 1);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return setResult({ error: "This browser couldn't prepare the image. Try another browser." });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(picked.img, box.x0, box.y0, w, h, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return setResult({ error: "This browser couldn't prepare the image. Try another browser." });
      const fd = new FormData();
      fd.set("logo", blob, "logo.png");
      start(async () => {
        const r = await save(fd);
        setResult(r);
        if (r.ok) {
          setPicked(null);
          setBox(null);
          if (fileRef.current) fileRef.current.value = "";
          router.refresh();
        }
      });
    }, "image/png");
  }

  function removeLogo() {
    if (!window.confirm(`Remove the logo and show "${guildName}" as text again?`)) return;
    start(async () => {
      const r = await remove();
      setResult(r);
      if (r.ok) router.refresh();
    });
  }

  const pct = (n: number, of: number) => `${(n / of) * 100}%`;

  return (
    <div>
      <div className="logo-preview" aria-label="How the top of the site looks">
        {picked && box ? (
          <canvas ref={previewRef} />
        ) : current ? (
          <img src={current.src} alt={guildName} width={current.width} height={current.height} />
        ) : (
          <span className="brand-text">{guildName}</span>
        )}
        <span className="muted small">{picked ? "Preview of the top of the site" : current ? "Current logo" : "No logo yet: the guild name is shown"}</span>
      </div>

      <div className="row" style={{ marginTop: "0.75rem", alignItems: "end" }}>
        <label>
          {current ? "Replace with another image" : "Upload an image"}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            disabled={pending}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
        </label>
        {current && !picked ? (
          <button type="button" className="secondary" disabled={pending} onClick={removeLogo}>
            {pending ? "Working…" : "Remove logo"}
          </button>
        ) : null}
      </div>

      {picked && box ? (
        <div style={{ marginTop: "0.75rem" }}>
          <p className="muted small" style={{ margin: "0 0 0.5rem" }}>
            Drag the edges or corners of the box to trim the image. Drag inside the box to move it. Only the part inside the box is kept.
          </p>
          <div ref={stageRef} className="logo-stage">
            <img src={picked.url} alt="" width={picked.width} height={picked.height} style={{ height: "auto" }} draggable={false} />
            <div className="logo-shade" style={{ left: 0, top: 0, right: 0, height: pct(box.y0, picked.height) }} />
            <div className="logo-shade" style={{ left: 0, bottom: 0, right: 0, height: pct(picked.height - box.y1, picked.height) }} />
            <div className="logo-shade" style={{ left: 0, top: pct(box.y0, picked.height), width: pct(box.x0, picked.width), height: pct(box.y1 - box.y0, picked.height) }} />
            <div className="logo-shade" style={{ right: 0, top: pct(box.y0, picked.height), width: pct(picked.width - box.x1, picked.width), height: pct(box.y1 - box.y0, picked.height) }} />
            <div
              className="logo-crop"
              data-testid="logo-crop"
              style={{ left: pct(box.x0, picked.width), top: pct(box.y0, picked.height), width: pct(box.x1 - box.x0, picked.width), height: pct(box.y1 - box.y0, picked.height) }}
              onPointerDown={(e) => down(e, "move")}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
            >
              {HANDLES.map((edge) => (
                <div
                  key={edge}
                  className={`logo-handle ${edge}`}
                  data-edge={edge}
                  onPointerDown={(e) => down(e, edge)}
                  onPointerMove={move}
                  onPointerUp={up}
                  onPointerCancel={up}
                />
              ))}
            </div>
          </div>
          <p className="muted small" style={{ margin: "0.5rem 0" }}>
            Keeping {box.x1 - box.x0} × {box.y1 - box.y0} of {picked.width} × {picked.height} pixels.
          </p>
          <div className="row">
            <button type="button" disabled={pending} onClick={submit}>
              {pending ? "Saving…" : "Save logo"}
            </button>
            <button type="button" className="secondary" disabled={pending} onClick={() => setBox(contentBox(picked) ?? box)}>
              Trim empty edges
            </button>
            <button type="button" className="secondary" disabled={pending} onClick={() => setBox({ x0: 0, y0: 0, x1: picked.width, y1: picked.height })}>
              Whole image
            </button>
            <button type="button" className="secondary" disabled={pending} onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {result.error ? <p className="msg error">{result.error}</p> : null}
      {result.ok ? <p className="msg ok">{result.ok}</p> : null}
    </div>
  );
}
