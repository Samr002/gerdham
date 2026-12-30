import type { Participant } from "livekit-client";

/** Round profile picture: the uploaded image (served by our own server) or the first letter of the name. */
export function Av({ id, name, v, className = "avatar", style }: { id: number; name: string; v?: number; className?: string; style?: React.CSSProperties }) {
  const ch = (name || "?").trim().slice(0, 1).toUpperCase() || "?";
  return (
    <div className={className} data-ch={ch} style={style}>
      {v ? <img src={`/api/avatars/${id}?v=${v}`} alt="" draggable={false} /> : ch}
    </div>
  );
}

export const uidOf = (identity: string) => Number(identity.replace(/^u/, "")) || 0;
export function avOf(p: { metadata?: string }): number {
  try { return Number(JSON.parse(p.metadata || "{}").av) || 0; } catch { return 0; }
}
export function PAv({ p, className, style }: { p: Participant; className?: string; style?: React.CSSProperties }) {
  return <Av id={uidOf(p.identity)} name={p.name || p.identity} v={avOf(p)} className={className} style={style} />;
}

/** Shrinks any picture to a 256x256 centred square so uploads stay small (a few KB to ~40 KB). */
export async function squareAvatar(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const n = Math.min(bmp.width, bmp.height), size = 256;
  const c = document.createElement("canvas"); c.width = size; c.height = size;
  const g = c.getContext("2d")!; g.imageSmoothingQuality = "high";
  g.drawImage(bmp, (bmp.width - n) / 2, (bmp.height - n) / 2, n, n, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/webp", 0.86));
  if (blob && blob.type === "image/webp") return blob;
  const jpg = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.88));
  if (!jpg) throw new Error("encode");
  return jpg;
}
