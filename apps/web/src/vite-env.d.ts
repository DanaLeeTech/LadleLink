/// <reference types="vite/client" />

// Injected by vite.config.ts: true in the public demo build (FF_DEMO_BUILD=1).
declare const __DEMO_MODE__: boolean;

// Injected by vite.config.ts: false in the public demo and Android builds.
declare const __THERMOMIX_UI__: boolean;

// Injected by vite.config.ts: last-resort fetch Worker for demo import, empty unless set.
declare const __IMPORT_WORKER_URL__: string;
