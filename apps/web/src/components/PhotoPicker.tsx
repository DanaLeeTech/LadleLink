import { useState } from "react";
import { addPickedPhoto } from "../lib/photo-upload";
import { normaliseRemotePhotoUrl } from "../lib/photo-set";

interface PhotoPickerProps {
  /** Ordered photos; the first is the cover. */
  photos: string[];
  /** Every photo the source page offered (import review only). */
  candidates?: string[];
  /** Photos added on reimport, badged "New". */
  newPhotos?: string[];
  /** The Android app has no upload server; web and Docker do. */
  canUpload?: boolean;
  onChange: (photos: string[]) => void;
}

function movePhoto(photos: string[], from: number, to: number): string[] {
  if (to < 0 || to >= photos.length || from === to) return photos;
  const next = [...photos];
  const [item] = next.splice(from, 1);
  if (item) next.splice(to, 0, item);
  return next;
}

function setCover(photos: string[], index: number): string[] {
  if (index <= 0 || index >= photos.length) return photos;
  return [photos[index]!, ...photos.slice(0, index), ...photos.slice(index + 1)];
}

/** Pick, upload, reorder or remove a recipe's photos. Full app only. */
export function PhotoPicker({
  photos,
  candidates,
  newPhotos,
  canUpload = true,
  onChange,
}: PhotoPickerProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const newSet = new Set(newPhotos ?? []);

  const moreChoices: string[] = [];
  const seenChoices = new Set(photos.map((url) => normaliseRemotePhotoUrl(url) ?? url.trim()));
  for (const raw of candidates ?? []) {
    const url = raw.trim();
    if (!url) continue;
    const key = normaliseRemotePhotoUrl(url) ?? url;
    if (seenChoices.has(key)) continue;
    seenChoices.add(key);
    moreChoices.push(url);
  }

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const picked = await addPickedPhoto(photos, file);
      if (!picked.added) {
        setError("That photo is already in this recipe.");
        return;
      }
      onChange(picked.photos);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  function markFailed(url: string) {
    setFailed((prev) => new Set(prev).add(url));
  }

  return (
    <div className="field photo-picker">
      {photos.length > 0 && (
        <ul className="photo-list" aria-label="Recipe photos">
          {photos.map((url, index) => (
            <li key={`${url}-${index}`} className="photo-item">
              <div className="photo-item-image">
                {!failed.has(url) ? (
                  <img src={url} alt="" loading="lazy" onError={() => markFailed(url)} />
                ) : (
                  <span className="photo-unavailable">Photo unavailable</span>
                )}
                <div className="photo-badges">
                  {index === 0 && photos.length > 1 && <span className="photo-badge">Cover</span>}
                  {newSet.has(url) && <span className="photo-badge photo-badge--new">New</span>}
                </div>
              </div>
              <div className="photo-item-controls">
                {index > 0 && (
                  <button
                    type="button"
                    className="btn secondary btn-compact"
                    onClick={() => onChange(setCover(photos, index))}
                    aria-label={`Set photo ${index + 1} as cover`}
                    title="Set as cover"
                  >
                    Set as cover
                  </button>
                )}
                {photos.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="btn secondary btn-compact icon-btn"
                      disabled={index === 0}
                      onClick={() => onChange(movePhoto(photos, index, index - 1))}
                      aria-label={`Move photo ${index + 1} left`}
                      title="Move left"
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      className="btn secondary btn-compact icon-btn"
                      disabled={index === photos.length - 1}
                      onClick={() => onChange(movePhoto(photos, index, index + 1))}
                      aria-label={`Move photo ${index + 1} right`}
                      title="Move right"
                    >
                      →
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn secondary btn-compact"
                  onClick={() => onChange(photos.filter((_, i) => i !== index))}
                  aria-label={`Remove photo ${index + 1}`}
                  title="Remove photo"
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {moreChoices.length > 0 && (
        <div className="photo-choices" role="group" aria-label="More photos from the page">
          {moreChoices.map((url) => (
            <button
              key={url}
              type="button"
              className="photo-choice"
              aria-label="Add this photo"
              title="Add this photo"
              onClick={() => onChange([...photos, url])}
            >
              <img src={url} alt="" loading="lazy" onError={() => markFailed(url)} />
            </button>
          ))}
        </div>
      )}
      {(canUpload || photos.length > 0 || moreChoices.length > 0) && (
        <div className="toolbar photo-toolbar">
          {canUpload && (
            <label className="btn secondary" aria-disabled={busy}>
              {busy ? "Uploading…" : photos.length ? "Add photo" : "Upload photo"}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                hidden
                onChange={onPick}
                disabled={busy}
              />
            </label>
          )}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
