import React, { useMemo, useState } from 'react';
import SubscriptionPlanSelector, { defaultSubscriptionPlan } from './SubscriptionPlanSelector';
import AccountInspectionPanel from './AccountInspectionPanel';
import { aggregateSupplyConsumption } from '../platformDeveloperLogic';

const DAY_MS = 24 * 60 * 60 * 1000;
const currencyFormatter = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0
});
const dateFormatter = new Intl.DateTimeFormat('es-CO', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

const monthKeyFor = (timestamp) => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

const localDateKey = (date) => (
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
);

const weekRangeFor = (timestamp) => {
  const date = new Date(timestamp);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate() - ((date.getDay() + 6) % 7));
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  return [localDateKey(start), localDateKey(end)];
};

const accountExpiry = (account) => {
  if (account?.isIndefinite) return null;
  if (account?.expiresAt) {
    const expiresAt = new Date(account.expiresAt);
    return Number.isNaN(expiresAt.getTime()) ? null : expiresAt;
  }
  if (!account?.billingCycleStartedAt) return null;
  const startedAt = new Date(account.billingCycleStartedAt).getTime();
  if (!Number.isFinite(startedAt)) return null;
  const days = Number(account.billingCycleDays) || 30;
  return new Date(startedAt + days * DAY_MS);
};

const isEntityActive = (account, now) => {
  const expiry = accountExpiry(account);
  return account?.isIndefinite
    ? account?.active !== false
      && !account?.pausado
      && !(account?.accessBlocked ?? account?.isLocked)
      && !account?.accessDisabled
    : account?.active !== false
    && !account?.pausado
    && !(account?.accessBlocked ?? account?.isLocked)
    && !account?.accessDisabled
    && (!expiry || expiry.getTime() > now);
};
const isTenantActive = (tenant, now) => {
  if (!tenant) return false;
  const expiry = accountExpiry(tenant);
  return tenant.estadoLicencia === 'Activa'
    && !tenant.bloqueadoDesarrollador
    && !tenant.accessDisabled
    && (tenant.isIndefinite || !expiry || expiry.getTime() > now);
};

const summarizeMonth = (appointments, matches) => {
  const rows = appointments.filter(matches);
  const income = rows.reduce((total, appointment) => {
    const status = appointment.estado || appointment.status;
    if (!['completada', 'completed'].includes(status)) return total;
    return total + (Number(appointment.precio ?? appointment.price) || 0);
  }, 0);
  return { appointments: rows.length, income };
};

const formatExpiry = (date, isIndefinite) => (
  isIndefinite ? 'Indefinido' : date ? dateFormatter.format(date) : '—'
);
const isInactive = (account, now) => {
  const lastActiveAt = account?.lastActiveAt || account?.createdAt;
  const timestamp = lastActiveAt ? new Date(lastActiveAt).getTime() : NaN;
  return Number.isFinite(timestamp) && now - timestamp >= 30 * DAY_MS;
};
const withResolvedUserId = (account) => ({
  ...account,
  authUserId: account?.authUserId
    || account?.user_id
    || account?.userId
    || account?.profile_id
    || account?.profileId
    || null
});

export default function DeveloperGlobalAccounts({
  tenants,
  barbers,
  independentProfiles,
  appointments,
  currentTime,
  canDelete,
  onRenewSubscription,
  onToggleStatus,
  onToggleManualLock,
  onToggleAutoExpirationExempt,
  onHardDelete,
  onViewTenant,
  onViewIndependent,
  productionShieldEnabled,
  onToggleProductionShield,
  shieldSaving,
  shieldError,
  saasPlans = []
}) {
  const [filter, setFilter] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [selectedPlans, setSelectedPlans] = useState({});
  const [selectedSaasPlans, setSelectedSaasPlans] = useState({});
  const [membershipOverrides, setMembershipOverrides] = useState({});
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [annualIncreasePercent, setAnnualIncreasePercent] = useState('0');
  const [supplyPeriod, setSupplyPeriod] = useState('current_month');
  const [supplyIntelligenceExpanded, setSupplyIntelligenceExpanded] = useState(false);

  const accounts = useMemo(() => {
    const now = currentTime;
    const monthKey = monthKeyFor(now);
    const [weekStartKey, weekEndKey] = weekRangeFor(now);
    const independentIds = new Set(independentProfiles.map(profile => profile.id));
    const getStats = (matchesAccount) => {
      const month = summarizeMonth(appointments, appointment => (
        matchesAccount(appointment)
        && String(appointment.fecha || '').slice(0, 7) === monthKey
      ));
      const week = summarizeMonth(appointments, appointment => {
        const dateKey = String(appointment.fecha || '').slice(0, 10);
        return matchesAccount(appointment) && dateKey >= weekStartKey && dateKey < weekEndKey;
      });
      return { ...month, weeklyIncome: week.income };
    };
    const monthlySubscriptionFor = (source, targetRole) => {
      const configuredPrice = Number(source.priceCop ?? source.price_cop);
      if (Number.isFinite(configuredPrice) && configuredPrice > 0) return configuredPrice;
      const planId = source.saasPlanId || source.saas_plan_id;
      const plan = saasPlans.find(item => (
        String(item.id) === String(planId)
        && item.target_role === targetRole
      ));
      return Number(plan?.price_cop) || 0;
    };
    const venueRows = tenants
      .filter(tenant => !independentIds.has(tenant.id))
      .map(tenant => {
        const source = withResolvedUserId(tenant);
        const stats = getStats(appointment => appointment.establecimientoId === tenant.id);
        return {
          key: `tenant:${tenant.id}`,
          kind: 'tenant',
          id: tenant.id,
          tenantId: tenant.id,
          userId: source.authUserId,
          name: tenant.nombreBarberia || tenant.id,
          role: 'Administrador de barbería',
          location: tenant.nombreBarberia || tenant.id,
          source,
          manualAccessBlocked: Boolean(source.accessDisabled),
          active: isTenantActive(tenant, now),
          expiry: accountExpiry(tenant),
          isIndefinite: tenant.isIndefinite,
          lastActiveAt: tenant.lastActiveAt,
          createdAt: tenant.createdAt,
          monthlySubscription: monthlySubscriptionFor(tenant, 'barbershop'),
          stats
        };
      });

    const barberRows = barbers.map(barber => {
      const source = withResolvedUserId(barber);
      const location = tenants.find(tenant => tenant.id === barber.sedeId);
      const stats = getStats(appointment => appointment.bookingEntityId === barber.id);
      return {
        key: `barber:${barber.id}`,
        kind: 'barber',
        id: barber.id,
        tenantId: barber.sedeId,
        userId: source.authUserId,
        name: barber.nombre || barber.propietario || barber.username || barber.id,
        role: 'Barbero',
        location: location?.nombreBarberia || barber.sedeId || 'Sin sede',
        source,
        tenant: location,
        manualAccessBlocked: Boolean(source.accessBlocked || source.accessDisabled),
        active: isTenantActive(location ? { ...location, accessDisabled: false } : location, now)
          && isEntityActive(barber, now),
        expiry: accountExpiry(barber),
        isIndefinite: barber.isIndefinite,
        lastActiveAt: barber.lastActiveAt,
        createdAt: barber.createdAt,
        stats
      };
    });

    const independentRows = independentProfiles.map(profile => {
      const source = withResolvedUserId(profile);
      const location = tenants.find(tenant => tenant.id === (profile.sedeId || profile.id));
      const stats = getStats(appointment => appointment.bookingEntityId === profile.id);
      const expiry = accountExpiry(profile);
      return {
        key: `independent:${profile.id}`,
        kind: 'independent',
        id: profile.id,
        tenantId: profile.sedeId || profile.id,
        userId: source.authUserId,
        name: profile.nombreBarberia || profile.nombre || profile.id,
        role: 'Barbero independiente',
        location: profile.nombreBarberia || location?.nombreBarberia || profile.id,
        source,
        manualAccessBlocked: Boolean(source.accessBlocked || source.accessDisabled),
        active: isTenantActive(location ? { ...location, accessDisabled: false } : profile, now)
          && isEntityActive(profile, now),
        expiry,
        isIndefinite: profile.isIndefinite,
        lastActiveAt: profile.lastActiveAt,
        createdAt: profile.createdAt,
        monthlySubscription: monthlySubscriptionFor(profile, 'independent'),
        stats
      };
    });

    return [...venueRows, ...barberRows, ...independentRows];
  }, [tenants, barbers, independentProfiles, appointments, currentTime, saasPlans]);

  const normalizedFilter = filter.trim().toLocaleLowerCase('es');
  const visibleAccounts = accounts.filter(account => (
    !normalizedFilter
    || [account.name, account.role, account.location, account.id]
      .some(value => String(value || '').toLocaleLowerCase('es').includes(normalizedFilter))
  ));
  const inactiveAccounts = accounts.filter(account => isInactive(account.source, currentTime));
  const analysisAccounts = accounts.filter(account => ['tenant', 'independent'].includes(account.kind));
  const activePayingAccounts = analysisAccounts.filter(account => account.active && account.monthlySubscription > 0);
  const currentMonthlySubscriptionRevenue = activePayingAccounts.reduce(
    (total, account) => total + account.monthlySubscription,
    0
  );
  const annualIncrease = Number(annualIncreasePercent);
  const safeAnnualIncrease = Number.isFinite(annualIncrease) && annualIncrease >= 0 ? annualIncrease : 0;
  const projectedMonthlySubscriptionRevenue = currentMonthlySubscriptionRevenue * (1 + safeAnnualIncrease / 100);
  const projectedAnnualSubscriptionRevenue = projectedMonthlySubscriptionRevenue * 12;
  const activeSupplyProfiles = useMemo(() => accounts
    .filter(account => ['barber', 'independent'].includes(account.kind) && account.active)
    .map(account => ({ ...account.source, id: account.id })), [accounts]);
  const supplyIntelligence = useMemo(() => aggregateSupplyConsumption(activeSupplyProfiles, {
    period: supplyPeriod,
    now: currentTime
  }), [activeSupplyProfiles, supplyPeriod, currentTime]);

  const confirmDelete = async (account) => {
    const scope = account.kind === 'barber'
      ? 'Se eliminarán su perfil y sus citas asociadas.'
      : 'Se eliminarán la sede, sus cuentas asociadas y sus citas.';
    if (!window.confirm(`¿Eliminar definitivamente "${account.name}"? ${scope}`)) return;
    if (window.prompt('Para confirmar, escribe ELIMINAR:') !== 'ELIMINAR') return;

    setBusyKey(account.key);
    try {
      await onHardDelete(account);
    } catch (error) {
      window.alert(error.message || 'No se pudo eliminar la cuenta.');
    } finally {
      setBusyKey('');
    }
  };

  const toggleStatus = async (account) => {
    setBusyKey(account.key);
    try {
      await onToggleStatus(account);
    } catch (error) {
      window.alert(error.message || 'No se pudo cambiar el estado de la cuenta.');
    } finally {
      setBusyKey('');
    }
  };

  const toggleManualLock = async (account) => {
    setBusyKey(account.key);
    try {
      await onToggleManualLock(account, !account.manualAccessBlocked);
    } catch (error) {
      window.alert(error.message || 'No se pudo actualizar el bloqueo manual de la cuenta.');
    } finally {
      setBusyKey('');
    }
  };

  const toggleAutoExpirationExemption = async (account, exempt) => {
    setBusyKey(account.key);
    try {
      await onToggleAutoExpirationExempt(account, exempt);
    } catch (error) {
      window.alert(error.message || 'No se pudo actualizar la exención de corte automático.');
    } finally {
      setBusyKey('');
    }
  };

  const renewSubscription = async (account) => {
    const plan = selectedPlans[account.key] || defaultSubscriptionPlan();
    const days = Number(plan.days);
    const selectedSaasPlanId = Object.prototype.hasOwnProperty.call(selectedSaasPlans, account.key)
      ? selectedSaasPlans[account.key]
      : account.source.saasPlanId || '';
    const selectedSaasPlan = saasPlans.find(item => String(item.id) === String(selectedSaasPlanId));
    if (plan.kind !== 'indefinite' && (!Number.isInteger(days) || days < 1 || days > 3650)) {
      window.alert('Ingresa una cantidad válida de días (1–3650).');
      return;
    }
    if (account.kind !== 'barber') {
      const membership = membershipOverrides[account.key] || {};
      const maxBarbers = Number(membership.maxBarbers ?? account.source.maxBarbers ?? (account.kind === 'tenant' ? 4 : 1));
      const priceValue = membership.priceCop ?? account.source.priceCop ?? 0;
      const priceCop = Number(priceValue);
      if (!Number.isInteger(maxBarbers) || maxBarbers < 1
        || String(priceValue).trim() === ''
        || !Number.isFinite(priceCop) || priceCop < 0
      ) {
        window.alert('El cupo debe ser un entero positivo y el precio no puede ser negativo.');
        return;
      }
    }
    setBusyKey(account.key);
    try {
      await onRenewSubscription(account, {
        subscriptionDays: plan.kind === 'indefinite' ? null : days,
        isIndefinite: plan.kind === 'indefinite',
        ...(account.kind !== 'barber' ? {
          saasPlanId: selectedSaasPlanId,
          saasPlanName: selectedSaasPlan?.name || account.source.membershipPlanName || '',
          maxBarbers: Number(membershipOverrides[account.key]?.maxBarbers ?? account.source.maxBarbers) || (account.kind === 'tenant' ? 4 : 1),
          priceCop: Number(membershipOverrides[account.key]?.priceCop ?? account.source.priceCop) || 0
        } : {})
      });
    } catch (error) {
      window.alert(error.message || 'No se pudo renovar la suscripción.');
    } finally {
      setBusyKey('');
    }
  };

  return (
    <>
    <section style={{ backgroundColor: '#0f172a', border: '1px solid #475569', padding: '16px', borderRadius: '12px' }}>
      <h3 style={{ margin: '0 0 8px', color: '#e2e8f0', fontSize: '14px' }}>
        Control Global de Cuentas y Barberos
      </h3>
      <p style={{ margin: '0 0 12px', color: '#94a3b8', fontSize: '11px' }}>
        Busca por sede, barbero o perfil independiente. Los ingresos corresponden a citas completadas del mes actual.
      </p>
      {inactiveAccounts.length > 0 && (
        <div role="status" style={{ marginBottom: '12px', padding: '9px', border: '1px solid #f59e0b', borderRadius: '6px', backgroundColor: '#451a03', color: '#fde68a', fontSize: '11px' }}>
          Cuentas sin actividad por 30 días o más: {inactiveAccounts.map(account => account.name).join(', ')}.
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '12px', padding: '10px', border: '1px solid #334155', borderRadius: '7px', backgroundColor: '#020617' }}>
          <div>
            <strong style={{ color: '#e2e8f0', fontSize: '12px' }}>Escudo de Producción Real</strong>
            <p style={{ margin: '4px 0 0', color: '#94a3b8', fontSize: '10px' }}>
              Reduce intentos de reserva pública, oculta campos internos en búsquedas por código y exige origen permitido para crear sedes.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Escudo de Producción Real"
            aria-checked={Boolean(productionShieldEnabled)}
            disabled={!onToggleProductionShield || shieldSaving}
            onClick={onToggleProductionShield}
            style={{ width: '48px', height: '26px', padding: '3px', border: 0, borderRadius: '999px', backgroundColor: productionShieldEnabled ? '#059669' : '#475569', cursor: !onToggleProductionShield || shieldSaving ? 'not-allowed' : 'pointer', opacity: shieldSaving ? 0.6 : 1 }}
          >
            <span aria-hidden="true" style={{ display: 'block', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: '#fff', transform: productionShieldEnabled ? 'translateX(22px)' : 'translateX(0)', transition: 'transform 150ms ease' }} />
          </button>
      </div>
      {shieldError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px', margin: '-4px 0 12px' }}>{shieldError}</p>}
      <input
        type="search"
        value={filter}
        onChange={event => setFilter(event.target.value)}
        placeholder="Filtrar por sede o barbero independiente"
        aria-label="Filtrar cuentas por sede o barbero independiente"
        style={{ width: '100%', maxWidth: '420px', boxSizing: 'border-box', marginBottom: '12px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '12px' }}
      />
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: '980px', borderCollapse: 'collapse', fontSize: '11px', textAlign: 'left' }}>
          <thead>
            <tr style={{ color: '#cbd5e1', borderBottom: '1px solid #475569' }}>
              {['Nombre', 'Rol', 'Sede vinculada', 'Estado', 'Vigencia / vencimiento', 'Actividad', 'Citas del mes', 'Ingresos del mes', 'Renovar / acciones'].map(label => (
                <th key={label} scope="col" style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleAccounts.map(account => (
              <tr key={account.key} style={{ color: '#e2e8f0', borderBottom: '1px solid #1e293b' }}>
                <td style={{ padding: '9px 8px' }}>{account.name}</td>
                <td style={{ padding: '9px 8px' }}>{account.role}</td>
                <td style={{ padding: '9px 8px' }}>{account.location}</td>
                <td style={{ padding: '9px 8px', color: account.active ? '#34d399' : '#fca5a5', fontWeight: 'bold' }}>
                  {account.manualAccessBlocked
                    ? 'Bloqueada manualmente'
                    : account.source.autoSubscriptionLocked
                      ? 'Bloqueo automático'
                      : account.active
                        ? 'Activo'
                        : !account.isIndefinite && account.expiry && account.expiry.getTime() <= currentTime
                          ? 'Suscripción vencida'
                          : 'Anulado'}
                </td>
                <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>{formatExpiry(account.expiry, account.isIndefinite)}</td>
                <td style={{ padding: '9px 8px', color: isInactive(account.source, currentTime) ? '#fca5a5' : '#94a3b8' }}>
                  {isInactive(account.source, currentTime) ? 'Inactivo ≥30 días' : 'Actividad reciente'}
                </td>
                <td style={{ padding: '9px 8px' }}>{account.stats.appointments}</td>
                <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>{currencyFormatter.format(account.stats.income)}</td>
                <td style={{ padding: '9px 8px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                    {onToggleAutoExpirationExempt && ['tenant', 'independent'].includes(account.kind) && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: '5px', color: '#fbbf24', fontSize: '10px', width: '100%' }}>
                        <input
                          type="checkbox"
                          aria-label={`Exento de corte automático para ${account.name}`}
                          checked={account.source.auto_expiration_exempt === true}
                          disabled={busyKey === account.key}
                          onChange={event => toggleAutoExpirationExemption(account, event.target.checked)}
                        />
                        Exento de corte automático
                      </label>
                    )}
                    <div style={{ minWidth: '170px' }}>
                      <SubscriptionPlanSelector
                        label={`Plan para ${account.name}`}
                        value={selectedPlans[account.key] || defaultSubscriptionPlan()}
                        onChange={plan => setSelectedPlans(current => ({ ...current, [account.key]: plan }))}
                      />
                      {account.kind !== 'barber' && (
                        <>
                          <select
                            aria-label={`Plan SaaS para ${account.name}`}
                            value={Object.prototype.hasOwnProperty.call(selectedSaasPlans, account.key)
                              ? selectedSaasPlans[account.key]
                              : account.source.saasPlanId || ''}
                            onChange={event => {
                              const selected = saasPlans.find(item => String(item.id) === event.target.value);
                              setSelectedSaasPlans(current => ({ ...current, [account.key]: event.target.value }));
                              if (selected) {
                                setSelectedPlans(current => ({ ...current, [account.key]: { kind: 'preset', days: Number(selected.duration_days) } }));
                                setMembershipOverrides(current => ({
                                  ...current,
                                  [account.key]: { maxBarbers: Number(selected.max_barbers), priceCop: Number(selected.price_cop) }
                                }));
                              }
                            }}
                            style={{ width: '100%', marginTop: '5px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '5px', fontSize: '10px' }}
                          >
                            <option value="">Plan personalizado</option>
                            {saasPlans.filter(item => item.target_role === (account.kind === 'tenant' ? 'barbershop' : 'independent')).map(item => (
                              <option key={item.id} value={item.id}>{item.name}</option>
                            ))}
                          </select>
                          <input
                            aria-label={`Cupo de barberos para ${account.name}`}
                            type="number"
                            min="1"
                            value={membershipOverrides[account.key]?.maxBarbers ?? account.source.maxBarbers ?? (account.kind === 'tenant' ? 4 : 1)}
                            onChange={event => setMembershipOverrides(current => ({ ...current, [account.key]: { ...current[account.key], maxBarbers: event.target.value } }))}
                            style={{ width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '5px', fontSize: '10px' }}
                          />
                          <input
                            aria-label={`Precio de membresía para ${account.name}`}
                            type="number"
                            min="0"
                            value={membershipOverrides[account.key]?.priceCop ?? account.source.priceCop ?? 0}
                            onChange={event => setMembershipOverrides(current => ({ ...current, [account.key]: { ...current[account.key], priceCop: event.target.value } }))}
                            style={{ width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '5px', fontSize: '10px' }}
                          />
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => renewSubscription(account)}
                        disabled={busyKey === account.key}
                        style={{ width: '100%', marginTop: '5px', backgroundColor: '#059669', color: '#fff', border: 0, padding: '5px 7px', borderRadius: '5px', cursor: 'pointer' }}
                      >
                        Aplicar / renovar
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedAccount(account)}
                      style={{ backgroundColor: '#2563eb', color: '#fff', border: 0, padding: '5px 7px', borderRadius: '5px', cursor: 'pointer' }}
                    >
                      Ver
                    </button>
                    <button
                      type="button"
                      onClick={() => account.kind === 'independent'
                        ? onViewIndependent(account.source)
                        : onViewTenant(account.kind === 'barber' ? account.tenant : account.source)}
                      disabled={account.kind === 'barber' && !account.tenant}
                      style={{ backgroundColor: '#334155', color: '#fff', border: 0, padding: '5px 7px', borderRadius: '5px', cursor: 'pointer' }}
                    >
                      Entrar
                    </button>
                    {account.kind === 'barber' && (
                      <button
                        type="button"
                        onClick={() => toggleStatus(account)}
                        disabled={busyKey === account.key}
                        style={{ backgroundColor: account.active ? '#92400e' : '#047857', color: '#fff', border: 0, padding: '5px 7px', borderRadius: '5px', cursor: 'pointer' }}
                      >
                        {account.active ? 'Anular' : 'Activar'}
                      </button>
                    )}
                    {onToggleManualLock && ['tenant', 'independent'].includes(account.kind) && (
                      <button
                        type="button"
                        aria-label={`${account.manualAccessBlocked ? 'Desbloquear' : 'Bloquear'} cuenta ${account.name}`}
                        onClick={() => toggleManualLock(account)}
                        disabled={busyKey === account.key}
                        style={{ backgroundColor: account.manualAccessBlocked ? '#047857' : '#7f1d1d', color: '#fff', border: 0, padding: '5px 7px', borderRadius: '5px', cursor: busyKey === account.key ? 'wait' : 'pointer', fontWeight: 'bold' }}
                      >
                        {account.manualAccessBlocked ? 'Desbloquear cuenta' : 'Bloquear cuenta'}
                      </button>
                    )}
                    {canDelete && account.id && (
                      <button
                        type="button"
                        onClick={() => confirmDelete(account)}
                        disabled={busyKey === account.key}
                        style={{ backgroundColor: '#b91c1c', color: '#fff', border: 0, padding: '5px 7px', borderRadius: '5px', cursor: 'pointer', fontWeight: 'bold' }}
                      >
                        Eliminar definitivamente
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {!visibleAccounts.length && (
              <tr>
                <td colSpan="9" style={{ padding: '14px 8px', color: '#94a3b8', textAlign: 'center' }}>
                  No hay cuentas que coincidan con el filtro.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
    <section aria-label="Inteligencia Agregada de Insumos (Consumo de Red)" style={{ backgroundColor: '#0f172a', border: '1px solid #475569', borderRadius: '10px', marginTop: '12px', padding: '12px' }}>
      <button
        type="button"
        aria-expanded={supplyIntelligenceExpanded}
        onClick={() => setSupplyIntelligenceExpanded(current => !current)}
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', background: 'none', border: 0, padding: 0, color: '#fbbf24', fontSize: '13px', fontWeight: 'bold', textAlign: 'left', cursor: 'pointer' }}
      >
        Inteligencia Agregada de Insumos (Consumo de Red)
        <span aria-hidden="true">{supplyIntelligenceExpanded ? '−' : '+'}</span>
      </button>
      {supplyIntelligenceExpanded && (
        <div style={{ marginTop: '10px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'end', gap: '10px', marginBottom: '10px' }}>
            <p style={{ margin: 0, color: '#94a3b8', fontSize: '10px' }}>
              Resumen anónimo de compras reportadas por cuentas activas; no incluye nombres de usuarios ni datos de caja.
            </p>
            <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
              Periodo
              <select
                aria-label="Periodo de inteligencia de insumos"
                value={supplyPeriod}
                onChange={event => setSupplyPeriod(event.target.value)}
                style={{ display: 'block', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', borderRadius: '5px', padding: '6px' }}
              >
                <option value="current_month">Mes actual</option>
                <option value="previous_month">Mes anterior</option>
                <option value="all_time">Acumulado</option>
              </select>
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px', marginBottom: '10px' }}>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Total gastado en la red</span>
              <strong style={{ color: '#fbbf24', fontSize: '13px' }}>{currencyFormatter.format(supplyIntelligence.totalSpent)}</strong>
            </div>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Ticket promedio por barbero/sede con reporte</span>
              <strong style={{ color: '#e2e8f0', fontSize: '13px' }}>{currencyFormatter.format(supplyIntelligence.averageTicket)}</strong>
              <span style={{ display: 'block', color: '#64748b', fontSize: '9px' }}>{supplyIntelligence.reportingAccounts} cuentas reportantes</span>
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '640px', borderCollapse: 'collapse', fontSize: '10px', textAlign: 'left' }}>
              <thead>
                <tr style={{ color: '#cbd5e1', borderBottom: '1px solid #475569' }}>
                  {['Insumo normalizado', 'Categoría', 'Cantidad reportada', 'Precio promedio pagado', 'Gasto acumulado'].map(label => (
                    <th key={label} scope="col" style={{ padding: '7px 6px' }}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {supplyIntelligence.itemRanking.map(item => (
                  <tr key={`${item.category}:${item.name}`} style={{ color: '#e2e8f0', borderBottom: '1px solid #1e293b' }}>
                    <td style={{ padding: '7px 6px' }}>{item.name}</td>
                    <td style={{ padding: '7px 6px', color: '#94a3b8' }}>{item.category}</td>
                    <td style={{ padding: '7px 6px' }}>{item.quantity.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</td>
                    <td style={{ padding: '7px 6px' }}>{currencyFormatter.format(item.averagePriceCop)}</td>
                    <td style={{ padding: '7px 6px', color: '#fbbf24' }}>{currencyFormatter.format(item.totalSpent)}</td>
                  </tr>
                ))}
                {!supplyIntelligence.itemRanking.length && (
                  <tr>
                    <td colSpan="5" style={{ padding: '10px 6px', color: '#94a3b8', textAlign: 'center' }}>No hay compras reportadas para este periodo.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
    <section aria-label="Análisis por sede y sugerencia de tarifa" style={{ backgroundColor: '#0f172a', border: '1px solid #a16207', padding: '16px', borderRadius: '12px', marginTop: '12px' }}>
      <h3 style={{ margin: '0 0 5px', color: '#fbbf24', fontSize: '14px' }}>Análisis por sede y sugerencia de tarifa</h3>
      <p style={{ margin: '0 0 10px', color: '#94a3b8', fontSize: '10px' }}>
        Ingresos operativos calculados con citas completadas. La sugerencia considera alta facturación si el mes supera 20× la tarifa o la semana supera 5×.
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: '850px', borderCollapse: 'collapse', fontSize: '10px', textAlign: 'left' }}>
          <thead>
            <tr style={{ color: '#cbd5e1', borderBottom: '1px solid #475569' }}>
              {['Sede / perfil independiente', 'Facturación semanal', 'Facturación mensual', 'Suscripción mensual', 'Sobre facturación mensual', 'Sugerencia'].map(label => (
                <th key={label} scope="col" style={{ padding: '8px 7px' }}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {analysisAccounts.map(account => {
              const weeklyIncome = account.stats.weeklyIncome || 0;
              const monthlyIncome = account.stats.income || 0;
              const monthlySubscription = account.monthlySubscription || 0;
              const subscriptionShare = monthlyIncome > 0
                ? (monthlySubscription / monthlyIncome) * 100
                : null;
              const considerAdjustment = monthlySubscription > 0
                && (monthlyIncome >= monthlySubscription * 20 || weeklyIncome >= monthlySubscription * 5);
              return (
                <tr key={account.key} style={{ color: '#e2e8f0', borderBottom: '1px solid #1e293b' }}>
                  <td style={{ padding: '8px 7px' }}>
                    <strong>{account.name}</strong>
                    <span style={{ display: 'block', marginTop: '2px', color: '#94a3b8' }}>
                      {account.kind === 'tenant' ? 'Barbería administrada' : 'Barbero independiente'}
                    </span>
                  </td>
                  <td style={{ padding: '8px 7px', whiteSpace: 'nowrap' }}>{currencyFormatter.format(weeklyIncome)}</td>
                  <td style={{ padding: '8px 7px', whiteSpace: 'nowrap' }}>{currencyFormatter.format(monthlyIncome)}</td>
                  <td style={{ padding: '8px 7px', whiteSpace: 'nowrap' }}>{currencyFormatter.format(monthlySubscription)}</td>
                  <td style={{ padding: '8px 7px' }}>{subscriptionShare === null ? '—' : `${subscriptionShare.toFixed(1)} %`}</td>
                  <td style={{ padding: '8px 7px', color: considerAdjustment ? '#fbbf24' : '#86efac', fontWeight: 'bold' }}>
                    {considerAdjustment ? 'Considerar ajuste / subir plan' : 'Mantener tarifa'}
                  </td>
                </tr>
              );
            })}
            {!analysisAccounts.length && (
              <tr>
                <td colSpan="6" style={{ padding: '12px 7px', color: '#94a3b8', textAlign: 'center' }}>
                  No hay sedes o perfiles independientes para analizar.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: '10px', marginTop: '12px', padding: '10px', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '7px' }}>
        <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
          Incremento anual simulado (%)
          <input
            type="number"
            min="0"
            step="0.1"
            value={annualIncreasePercent}
            onChange={event => setAnnualIncreasePercent(event.target.value)}
            aria-label="Incremento anual simulado en porcentaje"
            style={{ display: 'block', width: '130px', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#0f172a', color: '#fff', border: '1px solid #475569', padding: '7px', borderRadius: '5px' }}
          />
        </label>
        <span style={{ color: '#94a3b8', fontSize: '10px' }}>
          Base actual (cuentas activas): <strong style={{ color: '#e2e8f0' }}>{currencyFormatter.format(currentMonthlySubscriptionRevenue)} / mes</strong>
        </span>
        <span style={{ color: '#fbbf24', fontSize: '10px' }}>
          Proyección próximo año: <strong>{currencyFormatter.format(projectedMonthlySubscriptionRevenue)} / mes</strong>
          {' · '}
          <strong>{currencyFormatter.format(projectedAnnualSubscriptionRevenue)} / año</strong>
        </span>
      </div>
    </section>
    {selectedAccount && (
      <AccountInspectionPanel
        account={selectedAccount}
        onClose={() => setSelectedAccount(null)}
      />
    )}
    </>
  );
}
