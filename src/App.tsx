/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useState } from 'react';
import { MunComputerApp } from '../frontend/App';
import { ScreenBrightnessOverlay } from '../frontend/components/ScreenBrightnessControl';
import { ServicesProvider } from '../frontend/services/servicesStore';
import { IndianOilLpgPreview } from '../frontend/pages/lpg-preview/IndianOilLpgPreview';
import {
  PublicFeedbackTokenPage,
  parseFeedbackTokenFromLocation,
} from '../frontend/pages/PublicFeedbackTokenPage';

function shouldOpenLpgPreview(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('preview') === 'lpg' || window.location.hash === '#lpg-preview';
}

export default function App() {
  const [showLpgPreview, setShowLpgPreview] = useState<boolean>(shouldOpenLpgPreview);
  const [feedbackToken, setFeedbackToken] = useState<string | null>(() =>
    parseFeedbackTokenFromLocation()
  );

  useEffect(() => {
    const syncToken = () => setFeedbackToken(parseFeedbackTokenFromLocation());
    window.addEventListener('hashchange', syncToken);
    window.addEventListener('popstate', syncToken);
    return () => {
      window.removeEventListener('hashchange', syncToken);
      window.removeEventListener('popstate', syncToken);
    };
  }, []);

  if (feedbackToken) {
    return <PublicFeedbackTokenPage token={feedbackToken} />;
  }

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
