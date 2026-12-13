import React, { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';

const isRunningAsInstalledApp = () => (
  (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
  || navigator.standalone === true
);

export default function InstallApp() {
  const [installPrompt, setInstallPrompt] = useState(null);
  const [isInstalled, setIsInstalled] = useState(isRunningAsInstalledApp);
  const [guideOpen, setGuideOpen] = useState(false);
  const [installError, setInstallError] = useState('');
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isInAppBrowser = /whatsapp|instagram|fban|fbav|messenger/i.test(navigator.userAgent);

  useEffect(() => {
    const handleBeforeInstallPrompt = event => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const handleAppInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
      setGuideOpen(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleInstall = async () => {
    if (!installPrompt) {
      setGuideOpen(true);
      return;
    }

    const prompt = installPrompt;
    setInstallPrompt(null);
    setInstallError('');
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') setIsInstalled(true);
    } catch (error) {
      console.error('PWA install prompt failed:', error);
      setInstallError('No se pudo abrir la instalación. Sigue los pasos de la guía manual.');
      setGuideOpen(true);
    }
  };

  return (
    <section
      aria-label="Instalación de la aplicación"
      style={{ maxWidth: '1248px', width: 'calc(100% - 32px)', margin: '8px auto 0', padding: '10px 12px', boxSizing: 'border-box', backgroundColor: '#0f172a', border: '1px solid #f59e0b', borderRadius: '8px' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', color: '#fde68a', fontSize: '12px' }}>
          <Smartphone aria-hidden="true" size={17} />
          <span>Accede más rápido desde la pantalla de inicio.</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '7px' }}>
          {isInstalled ? (
            <span role="status" style={{ color: '#86efac', fontSize: '12px', fontWeight: 'bold' }}>Aplicación instalada</span>
          ) : (
            <button
              type="button"
              onClick={handleInstall}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#f59e0b', color: '#020617', border: '1px solid #fcd34d', borderRadius: '6px', padding: '8px 11px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
            >
              Instalar / agregar a inicio
            </button>
          )}
          {!isInstalled && (
            <button
              type="button"
              aria-expanded={guideOpen}
              aria-controls="pwa-install-guide"
              onClick={() => setGuideOpen(open => !open)}
              style={{ backgroundColor: 'transparent', color: '#fde68a', border: '1px solid #64748b', borderRadius: '6px', padding: '8px 10px', fontSize: '11px', cursor: 'pointer' }}
            >
              {guideOpen ? 'Ocultar guía' : '¿Cómo se instala?'}
            </button>
          )}
        </div>
      </div>
      {installError && <p role="alert" style={{ margin: '8px 0 0', color: '#fecaca', fontSize: '12px' }}>{installError}</p>}
      {guideOpen && !isInstalled && (
        <div id="pwa-install-guide" style={{ marginTop: '10px', paddingTop: '9px', borderTop: '1px solid #334155', color: '#cbd5e1', fontSize: '12px', lineHeight: 1.6 }}>
          {isInAppBrowser && (
            <p style={{ margin: '0 0 7px', color: '#fde68a' }}>
              Abriste la app desde otra aplicación. Abre el menú y selecciona “Abrir en Chrome” o “Abrir en Safari”; normalmente no se puede instalar desde la vista interna de WhatsApp, Instagram o Facebook.
            </p>
          )}
          {isIOS ? (
            <ol style={{ margin: 0, paddingLeft: '20px' }}>
              <li>Abre esta página en Safari.</li>
              <li>Toca Compartir (el cuadro con una flecha hacia arriba).</li>
              <li>Elige “Agregar a pantalla de inicio” y confirma con “Agregar”.</li>
            </ol>
          ) : (
            <ol style={{ margin: 0, paddingLeft: '20px' }}>
              <li>Abre esta página en Chrome, Edge o el navegador del teléfono.</li>
              <li>Toca el menú ⋮ y elige “Instalar aplicación” o “Agregar a pantalla de inicio”.</li>
              <li>Confirma “Instalar” o “Agregar”.</li>
            </ol>
          )}
          <p style={{ margin: '7px 0 0' }}>Si no aparece esa opción, abre el sitio directamente en el navegador y vuelve a intentarlo.</p>
        </div>
      )}
    </section>
  );
}
