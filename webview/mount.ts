import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { GLASS_CSS } from './glass';

/** Render a page: shared glass styles + the page's own, into #root. `fill` = the page owns the full height. */
export function mount(node: ReactNode, css: string, fill = false): void {
  const style = document.createElement('style');
  style.textContent = GLASS_CSS + css + (fill ? 'html, body, #root { height: 100%; } body { overflow: hidden; min-height: 0; }' : '');
  document.head.appendChild(style);
  createRoot(document.getElementById('root')!).render(node);
}
