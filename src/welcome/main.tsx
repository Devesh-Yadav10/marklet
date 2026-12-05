import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useSettings } from '../ui/common';
import { seedDemoCards } from '../lib/demo';

function Welcome() {
  const [, t] = useSettings();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const openLibrary = () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
  };

  const loadDemo = async () => {
    if (busy || loaded) return;
    setBusy(true);
    try {
      await seedDemoCards(t);
      setLoaded(true);
    } finally {
      setBusy(false);
    }
  };

  const steps = [
    ['01', t.welcomeStep1Title, t.welcomeStep1Desc],
    ['02', t.welcomeStep2Title, t.welcomeStep2Desc],
    ['03', t.welcomeStep3Title, t.welcomeStep3Desc],
  ];

  return (
    <div className="welcome">
      <header className="welcome-hero">
        <img src={chrome.runtime.getURL('icons/icon128.png')} alt="" width={56} height={56} />
        <div>
          <h1>Marklet</h1>
          <p className="welcome-tagline">{t.welcomeTagline}</p>
        </div>
      </header>

      <p className="welcome-lead">{t.welcomeLead}</p>

      <ol className="welcome-steps">
        {steps.map(([num, title, desc]) => (
          <li key={num}>
            <span className="welcome-num">{num}</span>
            <div>
              <h3>{title}</h3>
              <p>{desc}</p>
            </div>
          </li>
        ))}
      </ol>

      <div className="welcome-actions">
        <button className="btn btn-primary" onClick={openLibrary}>{t.welcomeOpenLibrary}</button>
        <button className="btn" onClick={loadDemo} disabled={busy || loaded}>
          {loaded ? t.welcomeDemoLoaded : t.welcomeLoadDemo}
        </button>
      </div>

      <p className="welcome-shortcut">{t.welcomeShortcuts}</p>

      <div className="welcome-notes">
        <p>{t.welcomePrivacy}</p>
        <p>{t.welcomeSyncNote}</p>
      </div>

      <p className="welcome-pin">{t.welcomePin}</p>

      <footer className="welcome-footer">Marklet v{chrome.runtime.getManifest().version}</footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Welcome />);