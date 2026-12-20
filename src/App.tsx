/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useState } from 'react';
import { MunComputerApp } from '../frontend/App';
import { ScreenBrightnessOverlay } from '../frontend/components/ScreenBrightnessControl';
import { ServicesProvider } from '../frontend/services/servicesStore';
import { IndianOilLpgPreview } from '../frontend/pages/lpg-preview/IndianOilLpgPreview';

function shouldOpenLpgPreview(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('preview') === 'lpg' || window.location.hash === '#lpg-preview';
}

export default function App() {
  const [showLpgPreview, setShowLpgPreview] = useState<boolean>(shouldOpenLpgPreview);

  if (showLpgPreview) {
    return (
      <IndianOilLpgPreview
        onExit={() => {
          setShowLpgPreview(false);
          if (typeof window !== 'undefined' && (window.location.search.includes('preview=lpg') || window.location.hash === '#lpg-preview')) {
            window.history.replaceState({}, '', window.location.pathname);
          }
        }}
      />
    );
  }

  return (
    <ServicesProvider>
      <MunComputerApp />
      <ScreenBrightnessOverlay />
    </ServicesProvider>
  );
}
