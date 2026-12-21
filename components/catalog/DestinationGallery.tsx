"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import type { Photo } from "@/lib/catalog/publishing";

function Photograph({ photo, full, cover }: { photo: Photo; full?: boolean; cover?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <span role="status" className="p-3">Photo unavailable</span>;
  return (
    <Image fill src={photo.src} alt={photo.caption} unoptimized={full}
      priority={cover} sizes={full || cover ? "(max-width: 900px) 100vw, 860px" : "112px"}
      className={full ? "object-contain" : "object-cover"}
      onError={() => setBroken(true)} />
  );
}

export default function DestinationGallery({ photos }: { photos: Photo[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [index, setIndex] = useState<number | null>(null);
  const multiple = photos.length > 1;
  function move(delta: number) {
    setIndex(i => i === null ? null : (i + delta + photos.length) % photos.length);
  }
  if (!photos.length) return null;
  return (
    <div className="flex flex-wrap gap-3">
      {photos.map((photo, i) => (
        <button key={photo.src} type="button" aria-haspopup="dialog"
          aria-label={`Open photo ${i + 1}: ${photo.caption}`}
          className={`relative grid place-items-center overflow-hidden rounded-2xl bg-gray-200 focus-visible:outline-teal-700 ${i === 0 ? "aspect-[2/1] w-full" : "h-20 w-28"}`}
          onClick={event => {
            opener.current = event.currentTarget;
            setIndex(i);
            dialog.current?.showModal();
          }}>
          <Photograph photo={photo} cover={i === 0} />
          {!i && <span className="absolute bottom-3 right-3 rounded-full bg-black/75 px-4 py-2 text-sm text-white">
            {multiple ? `View ${photos.length} photos` : "View photo"}
          </span>}
        </button>
      ))}
      <dialog ref={dialog} aria-label="Destination photos"
        className="m-auto h-[100dvh] max-h-none w-full max-w-none bg-gray-950 text-white backdrop:bg-black"
        onClose={() => { setIndex(null); opener.current?.focus(); }}
        onKeyDown={event => {
          if (event.key === "Tab") {
            const controls = event.currentTarget.querySelectorAll<HTMLElement>("button, [tabindex='0']");
            const first = controls[0], last = controls[controls.length - 1];
            if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus(); }
            if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
          }
          if (event.key === "ArrowRight") move(1);
          if (event.key === "ArrowLeft") move(-1);
        }}>
        <div className="mx-auto grid h-full max-w-screen-xl grid-rows-[auto_minmax(0,1fr)_auto] gap-2 p-3">
          <div className="flex items-center justify-between">
            <span aria-live="polite">{index !== null && `Photo ${index + 1} of ${photos.length}`}</span>
            <button className="rounded-xl border px-5 py-3" onClick={() => dialog.current?.close()}>Close</button>
          </div>
          <div className="relative grid touch-pan-y place-items-center"
            onTouchStart={({ touches }) => {
              start.current = touches.length === 1 ? { x: touches[0].clientX, y: touches[0].clientY } : null;
            }}
            onTouchCancel={() => { start.current = null; }}
            onTouchEnd={({ changedTouches }) => {
              const origin = start.current;
              start.current = null;
              if (!origin || !changedTouches.length) return;
              const dx = changedTouches[0].clientX - origin.x;
              if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(changedTouches[0].clientY - origin.y)) {
                move(dx < 0 ? 1 : -1);
              }
            }}>
            {index !== null && <Photograph key={index} photo={photos[index]} full />}
          </div>
          {index !== null && (
            <div className="space-y-2">
              <p tabIndex={0} aria-live="polite" className="max-h-[18dvh] overflow-auto text-center [overflow-wrap:anywhere]">
                <span key={index}>{photos[index].caption}</span>
              </p>
              <div className="flex items-center justify-between gap-2">
                {multiple && <button className="rounded-xl border p-3" onClick={() => move(-1)}>Previous</button>}
                <p className="mx-auto max-h-[15dvh] overflow-auto text-center text-sm [overflow-wrap:anywhere]">Credit · {photos[index].credit}</p>
                {multiple && <button className="rounded-xl border p-3" onClick={() => move(1)}>Next</button>}
              </div>
            </div>
          )}
        </div>
      </dialog>
    </div>
  );
}
