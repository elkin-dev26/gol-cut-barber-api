import React, { useEffect, useState } from 'react';

const DAY_MS = 24 * 60 * 60 * 1000;

const fieldStyle = {
  backgroundColor: '#020617',
  color: '#e2e8f0',
  border: '1px solid #475569',
  borderRadius: '5px',
  padding: '7px',
  fontSize: '11px',
  minWidth: 0
};

export default function SubscriptionRenewalPanel({
  targetId,
  targetKind,
  developerConfig,
  onRedeem,
  visible = false,
  showDeveloperAccount = true,
  subscriptionExpiresAt,
  currentTime = Date.now()
}) {
  const expiryTimestamp = subscriptionExpiresAt ? new Date(subscriptionExpiresAt).getTime() : NaN;
  const nowTimestamp = currentTime instanceof Date
    ? currentTime.getTime()
    : typeof currentTime === 'number'
      ? currentTime
      : new Date(currentTime).getTime();
  const configuredGraceDays = developerConfig?.grace_days === null || developerConfig?.grace_days === undefined
    ? 3
    : Number(developerConfig.grace_days);
  const graceDays = Number.isFinite(configuredGraceDays) && configuredGraceDays >= 0
    ? configuredGraceDays
    : 3;
  const nearExpiry = Number.isFinite(expiryTimestamp)
    && expiryTimestamp >= nowTimestamp
    && expiryTimestamp - nowTimestamp <= 3 * DAY_MS;
  const inGracePeriod = Number.isFinite(expiryTimestamp)
    && nowTimestamp > expiryTimestamp
    && nowTimestamp <= expiryTimestamp + graceDays * DAY_MS;
  const expired = Number.isFinite(expiryTimestamp) && nowTimestamp > expiryTimestamp;
  const shouldAutoExpand = nearExpiry || inGracePeriod || expired;
  const [expanded, setExpanded] = useState(shouldAutoExpand);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    setExpanded(shouldAutoExpand);
  }, [targetId, expiryTimestamp, shouldAutoExpand]);

  if (!targetId || !visible) return null;

  const safeMode = developerConfig?.dev_safe_mode_triggered === true;
  const paymentFields = [
    { label: 'Llave Bre-B', value: developerConfig?.payment_breb_key },
    { label: 'Cuenta Nequi / Bancolombia', value: developerConfig?.payment_account_number },
    { label: 'Titular', value: developerConfig?.payment_account_holder }
  ];

  const copyValue = async (label, value) => {
    try {
      if (!value) throw new Error(`No hay ${label.toLocaleLowerCase('es')} configurado.`);
      if (!navigator.clipboard?.writeText) throw new Error('El navegador no permite copiar al portapapeles.');
      await navigator.clipboard.writeText(value);
      setMessage(`${label} copiado.`);
      setError('');
    } catch (copyError) {
      setError(copyError.message || `No se pudo copiar ${label.toLocaleLowerCase('es')}.`);
    }
  };

  const redeem = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (safeMode) throw new Error('El modo seguro está activo. Solicita asistencia al desarrollador.');
      if (!onRedeem) throw new Error('El canje de PIN no está disponible en este momento.');
      const result = await onRedeem(code, { targetId, targetKind });
      setCode('');
      setMessage(`PIN aplicado: ${result.days} días. Vence el ${new Date(result.subscriptionExpiresAt).toLocaleDateString('es-CO')}.`);
    } catch (redeemError) {
      setError(redeemError.message || 'No se pudo canjear el PIN.');
    } finally {
      setBusy(false);
    }
  };

  const toggleExpanded = () => {
    if (!expanded && !shouldAutoExpand) {
      if (!window.confirm('¿Deseas renovar por adelantado? Se mostrarán los datos de pago y el campo para canjear PIN.')) return;
    }
    setExpanded(current => !current);
  };

  const expiryNotice = expired
    ? inGracePeriod
      ? 'Dentro del periodo de gracia'
      : 'Suscripción vencida'
    : nearExpiry
      ? 'Vencimiento próximo'
      : '';

  return (
    <section aria-label="Renovar o activar suscripción" style={{ backgroundColor: '#0f172a', border: `1px solid ${expanded ? '#f59e0b' : '#334155'}`, borderRadius: '10px', padding: expanded ? '12px' : '8px 10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <div>
          <h3 style={{ margin: 0, color: expanded ? '#fbbf24' : '#cbd5e1', fontSize: '12px' }}>Renovar / Activar Suscripción</h3>
          {expiryNotice && <span style={{ display: 'block', marginTop: '3px', color: '#fbbf24', fontSize: '10px' }}>{expiryNotice}</span>}
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="subscription-renewal-details"
          onClick={toggleExpanded}
          style={{ flexShrink: 0, backgroundColor: expanded ? '#334155' : 'transparent', color: '#fbbf24', border: '1px solid #475569', borderRadius: '5px', padding: '5px 8px', cursor: 'pointer', fontSize: '10px' }}
        >
          {expanded ? 'Ocultar' : shouldAutoExpand ? 'Ver opciones' : 'Renovar por adelantado'}
        </button>
      </div>
      <div id="subscription-renewal-details" hidden={!expanded}>
        {expanded && (
          <>
            {showDeveloperAccount && (
              <>
                {developerConfig?.payment_method_label && <p style={{ margin: '10px 0 8px', color: '#cbd5e1', fontSize: '11px' }}>Medio de pago: <strong>{developerConfig.payment_method_label}</strong></p>}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '6px' }}>
                  {paymentFields.map(field => (
                    <div key={field.label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', border: '1px solid #334155', borderRadius: '5px', padding: '6px 8px', backgroundColor: '#020617' }}>
                      <span style={{ color: '#cbd5e1', fontSize: '10px', overflowWrap: 'anywhere' }}>
                        {field.label}: <strong style={{ color: '#f8fafc' }}>{field.value || 'No configurado'}</strong>
                      </span>
                      <button type="button" onClick={() => copyValue(field.label, field.value)} disabled={!field.value} style={{ backgroundColor: '#334155', color: '#fbbf24', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: field.value ? 'pointer' : 'not-allowed', fontSize: '10px' }}>Copiar</button>
                    </div>
                  ))}
                </div>
                {developerConfig?.payment_link_url && (
                  <a href={developerConfig.payment_link_url} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', marginTop: '7px', color: '#fbbf24', fontSize: '11px' }}>Abrir enlace de pago</a>
                )}
              </>
            )}
            <form onSubmit={redeem} style={{ display: 'flex', gap: '7px', flexWrap: 'wrap', marginTop: '9px' }}>
              <input
                aria-label="PIN de activación de suscripción"
                value={code}
                onChange={event => setCode(event.target.value)}
                placeholder="PIN de activación"
                required
                disabled={busy || safeMode || !onRedeem}
                style={{ ...fieldStyle, flex: '1 1 180px' }}
              />
              <button type="submit" disabled={busy || safeMode || !onRedeem} style={{ backgroundColor: '#b45309', color: '#fff', border: 0, borderRadius: '5px', padding: '7px 12px', fontWeight: 'bold', cursor: busy ? 'wait' : 'pointer' }}>
                {busy ? 'Validando…' : 'Canjear PIN'}
              </button>
            </form>
            {safeMode && <p role="alert" style={{ margin: '8px 0 0', color: '#fde68a', fontSize: '11px' }}>Aviso institucional: el modo seguro está activo. Los canjes de PIN están temporalmente bloqueados.</p>}
            {error && <p role="alert" style={{ margin: '8px 0 0', color: '#fca5a5', fontSize: '11px' }}>{error}</p>}
            {message && <p role="status" style={{ margin: '8px 0 0', color: '#86efac', fontSize: '11px' }}>{message}</p>}
          </>
        )}
      </div>
    </section>
  );
}
