import { useEffect, useRef, useState, type RefObject } from "react";
import { isDemoMode } from "../data/demo";
import {
  computeFirstRunArrows,
  firstRunSetupPrefix,
  type Box,
  type FirstRunArrows,
} from "../lib/first-run";

interface FirstRunEmptyStateProps {
  importRef: RefObject<HTMLAnchorElement | null>;
  addRef: RefObject<HTMLAnchorElement | null>;
  cardRef: RefObject<HTMLElement | null>;
  demo?: boolean;
}

function toBox(element: Element): Box {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

/** First-run empty state: centred notes plus three measured hand-drawn arrows. */
export function FirstRunEmptyState({
  importRef,
  addRef,
  cardRef,
  demo = isDemoMode(),
}: FirstRunEmptyStateProps) {
  const mainRef = useRef<HTMLParagraphElement>(null);
  const subRef = useRef<HTMLParagraphElement>(null);
  const [arrows, setArrows] = useState<FirstRunArrows | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let frame = 0;

    function measure() {
      frame = 0;
      const importEl = importRef.current;
      const addEl = addRef.current;
      const mainEl = mainRef.current;
      const subEl = subRef.current;
      const cardEl = cardRef.current;
      const hamburger = document.querySelector<HTMLElement>(".topbar .nav-menu-icon");
      if (!importEl || !addEl || !mainEl || !subEl || !cardEl || !hamburger) return;
      setArrows(
        computeFirstRunArrows({
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          importButton: toBox(importEl),
          addButton: toBox(addEl),
          mainNote: toBox(mainEl),
          secondNote: toBox(subEl),
          card: toBox(cardEl),
          hamburger: toBox(hamburger),
        })
      );
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    }

    function schedule() {
      if (frame) return;
      frame = requestAnimationFrame(measure);
    }

    measure();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { passive: true });

    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (observer) {
      const hamburger = document.querySelector(".topbar .nav-menu-icon");
      const topbar = document.querySelector(".topbar");
      for (const element of [
        importRef.current,
        addRef.current,
        mainRef.current,
        subRef.current,
        cardRef.current,
        hamburger,
        topbar,
      ]) {
        if (element) observer.observe(element);
      }
    }

    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (fonts) {
      fonts.ready.then(schedule).catch(() => undefined);
      fonts.addEventListener("loadingdone", schedule);
    }

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule);
      observer?.disconnect();
      if (fonts) {
        fonts.removeEventListener("loadingdone", schedule);
      }
    };
  }, [importRef, addRef, cardRef]);

  return (
    <div className="first-run">
      <p className="first-run-main" ref={mainRef}>
        Import or add your
        <br />
        first recipe here!
      </p>
      <p className="first-run-sub" ref={subRef}>
        {firstRunSetupPrefix(demo)}
        <br />
        the <span className="nav-menu-icon first-run-menu-icon" aria-hidden="true" /> menu
      </p>
      {arrows && viewport && (
        <svg
          className="first-run-arrows"
          width={viewport.width}
          height={viewport.height}
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          aria-hidden="true"
          focusable="false"
        >
          {(["import", "add", "setup"] as const).map((key) => (
            <g key={key} data-first-run-arrow={key}>
              <path d={arrows[key].line} />
              <path d={arrows[key].head} />
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}
