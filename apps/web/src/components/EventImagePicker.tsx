"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { EVENT_THUMB_HEIGHT, EVENT_THUMB_WIDTH } from "@tn/core/event-image-sizes";
import { removeEventImageAction } from "@/app/schedule/actions";

export interface PickerImage {
  id: number;
  name: string;
  /** Whether this person may remove it from the library (officers, or its uploader). */
  canRemove: boolean;
}

/** A small JPEG of the picked file for the library grid, cropped to the Discord cover's shape. */
async function makeThumb(file: File): Promise<string> {
  try {
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = EVENT_THUMB_WIDTH;
    canvas.height = EVENT_THUMB_HEIGHT;
    const scale = Math.max(canvas.width / bmp.width, canvas.height / bmp.height);
    const w = bmp.width * scale;
    const h = bmp.height * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#14181f";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    return canvas.toDataURL("image/jpeg", 0.8);
  } catch {
    return ""; // The library then shows the image itself.
  }
}

/**
 * The event form's image field: upload a new image (it joins the guild's image
 * library) or pick one uploaded before. Sends "image" + "imageThumb" for an
 * upload, else "imageId" (blank = no image).
 */
export function EventImagePicker({ imageId, library }: { imageId: number | null; library: PickerImage[] }) {
  const [images, setImages] = useState(library);
  const [picked, setPicked] = useState<number | null>(imageId);
  const [upload, setUpload] = useState<{ url: string; name: string } | null>(null);
  const [thumb, setThumb] = useState("");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, startRemove] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => setImages(library), [library]);
  useEffect(() => () => void (upload && URL.revokeObjectURL(upload.url)), [upload]);

  const clearUpload = () => {
    if (fileRef.current) fileRef.current.value = "";
    setUpload(null);
    setThumb("");
  };
  const pick = (id: number | null) => {
    clearUpload();
    setPicked(id);
  };
  const onFile = async (file: File | undefined) => {
    setError(null);
    if (!file) return clearUpload();
    setUpload({ url: URL.createObjectURL(file), name: file.name });
    setThumb(await makeThumb(file));
  };
  const remove = (img: PickerImage) => {
    if (!window.confirm(`Remove "${img.name}" from the image library? Events that already use it keep it.`)) return;
    setError(null);
    startRemove(async () => {
      const r = await removeEventImageAction(img.id);
      if (r.error) setError(r.error);
      else setImages((list) => list.filter((i) => i.id !== img.id));
    });
  };

  const pickedName = picked ? (images.find((i) => i.id === picked)?.name ?? "Current image") : null;
  return (
    <div className="image-picker">
      <input type="hidden" name="imageId" value={upload ? "" : (picked ?? "")} />
      <input type="hidden" name="imageThumb" value={thumb} />
      <div className="row">
        {upload || picked ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={upload ? upload.url : `/api/event-image/${picked}`} alt="Event image" className="event-image" />
        ) : null}
        <div>
          <div className="image-picker-title">
            Image (optional)
            <span className="muted small">{upload ? ` New upload: ${upload.name}` : pickedName ? ` ${pickedName}` : " None"}</span>
          </div>
          <div className="row image-picker-buttons">
            <label className="button secondary">
              Upload new
              <input ref={fileRef} type="file" name="image" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
            <button type="button" className="secondary" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Hide image library" : `Choose from library (${images.length})`}
            </button>
            {upload || picked ? (
              <button type="button" className="secondary" onClick={() => pick(null)}>
                Remove image
              </button>
            ) : null}
          </div>
        </div>
      </div>
      {open ? (
        images.length ? (
          <div className="image-library" role="listbox" aria-label="Image library">
            {images.map((img) => (
              <div key={img.id} className={`image-tile${!upload && picked === img.id ? " picked" : ""}`}>
                <button type="button" role="option" aria-selected={!upload && picked === img.id} title={img.name} onClick={() => pick(img.id)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/event-image/${img.id}?thumb=1`} alt={img.name} loading="lazy" width={EVENT_THUMB_WIDTH / 2} height={EVENT_THUMB_HEIGHT / 2} />
                  <span>{img.name}</span>
                </button>
                {img.canRemove ? (
                  <button type="button" className="image-tile-remove" title="Remove from the library" aria-label={`Remove ${img.name} from the library`} disabled={removing} onClick={() => remove(img)}>
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <p className="muted small">The image library is empty. Upload an image and it will be here for the next event.</p>
        )
      ) : null}
      {error ? <p className="msg error">{error}</p> : null}
    </div>
  );
}
