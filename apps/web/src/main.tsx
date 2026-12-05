import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { WORLD_PROTOCOL_VERSION } from '@world/shared';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <main>World {WORLD_PROTOCOL_VERSION}</main>
    </StrictMode>,
  );
}
