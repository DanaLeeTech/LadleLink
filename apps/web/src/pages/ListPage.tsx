import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { resolveStoredPhotos, type Recipe } from "@ladlelink/types";
import { useRepository } from "../data/RepositoryProvider";
import { isDemoMode } from "../data/demo";
import { FirstRunEmptyState } from "../components/FirstRunEmptyState";
import { listEmptyKind } from "../lib/first-run";

function recipeCover(recipe: Recipe): string | null {
  if (isDemoMode()) return null;
  return resolveStoredPhotos(recipe.photos, recipe.photoPath, recipe.imageUrl)[0] ?? null;
}

export function ListPage() {
  const repo = useRepository();
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [hasAnyRecipes, setHasAnyRecipes] = useState(false);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failedThumbs, setFailedThumbs] = useState<Set<string>>(new Set());
  const cardRef = useRef<HTMLElement>(null);
  const importRef = useRef<HTMLAnchorElement>(null);
  const addRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const query = q.trim();
    const handle = setTimeout(() => {
      repo
        .listRecipes(query || undefined)
        .then((data) => {
          if (!cancelled) {
            setRecipes(data);
            // The list is filtered by the search query; only an unfiltered load
            // tells us whether any recipes exist at all.
            if (!query) setHasAnyRecipes(data.length > 0);
            setError(null);
          }
        })
        .catch((err: Error) => {
          if (!cancelled) setError(err.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [q, repo]);

  const trimmedQ = q.trim();
  const emptyKind = listEmptyKind(recipes.length, q, loading, Boolean(error), hasAnyRecipes);
  const importTo =
    trimmedQ.startsWith("http://") || trimmedQ.startsWith("https://")
      ? `/import?url=${encodeURIComponent(trimmedQ)}`
      : "/import";

  return (
    <main className="panel" ref={cardRef}>
      <div className="hero-block">
        <h1 className="page-title">Your recipes</h1>
        {emptyKind === "first-run" && (
          <p className="lede">
            Scale portions, convert units, and import from a URL or pasted text — all on here!
          </p>
        )}
      </div>

      <div className="toolbar toolbar--list">
        <input
          className="search-input"
          placeholder="Search recipes…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search recipes"
        />
        <Link ref={importRef} className="btn" to={importTo}>
          Import
        </Link>
        <Link ref={addRef} className="btn secondary" to="/new">
          Add recipe
        </Link>
      </div>

      {error && <p className="error">{error}</p>}
      {loading && <p className="empty">Loading…</p>}

      {emptyKind === "search-empty" && (
        <div className="empty">
          <p>No recipes match “{trimmedQ}”.</p>
          <button className="btn secondary" type="button" onClick={() => setQ("")}>
            Clear search
          </button>
        </div>
      )}
      {emptyKind === "first-run" && (
        <FirstRunEmptyState importRef={importRef} addRef={addRef} cardRef={cardRef} />
      )}

      <ul className="recipe-list">
        {recipes.map((recipe) => {
          const cover = recipeCover(recipe);
          const showThumb = Boolean(cover && !failedThumbs.has(cover));
          return (
            <li key={recipe.id}>
              <Link to={`/recipes/${recipe.id}`}>
                <span className="recipe-list-main">
                  {showThumb && cover ? (
                    <img
                      className="recipe-list-thumb"
                      src={cover}
                      alt=""
                      loading="lazy"
                      onError={() => setFailedThumbs((prev) => new Set(prev).add(cover))}
                    />
                  ) : (
                    <span
                      className="recipe-list-thumb recipe-list-thumb-placeholder"
                      aria-hidden="true"
                    />
                  )}
                  <span className="recipe-list-title">{recipe.title}</span>
                </span>
                <span className="meta">
                  {recipe.servings} {recipe.servings === 1 ? "serving" : "servings"}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
